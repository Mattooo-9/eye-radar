import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import telegramWebhookHandler from "../../api/telegram/webhook.js";
import {
  checkChatInboundRateLimit,
  cleanupChatInboundRateLimits,
  getTelegramWebhookSecretToken,
  INBOUND_MAX_UPDATES,
  INBOUND_MUTE_MS,
  resetChatInboundRateLimits,
  verifyTelegramWebAppInitData,
  verifyTelegramWebhookSecretHeader
} from "../server/bot/botAccessGuard.js";
import {
  isPermanentChatBlockedError,
  messageDeletionService,
  sendBotMessage
} from "../server/bot/messageDeletionService.js";
import { getDbPoolDiagnostics, isTransientDbError } from "../server/db/pool.js";
import { isSafeExternalUrl } from "../server/sources/privateIntelConnector.js";

function buildSignedInitData(params: {
  botToken: string;
  userId: number;
  authDate: number;
}): string {
  const userJson = JSON.stringify({ id: params.userId, first_name: "Test", language_code: "uk" });
  const entries: Array<[string, string]> = [
    ["auth_date", String(params.authDate)],
    ["query_id", "AAHdF6IQAAAAAN0XohDhrOrc"],
    ["user", userJson]
  ];
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(params.botToken).digest();
  const hash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");

  const qs = new URLSearchParams();
  for (const [k, v] of entries) {
    qs.set(k, v);
  }
  qs.set("hash", hash);
  return qs.toString();
}

async function invokeWebhookHandler(opts: {
  method?: string;
  headers?: Record<string, string>;
  bodyChunks: string[];
}): Promise<{ statusCode: number; headers: Record<string, string>; body: any }> {
  const req = new EventEmitter() as any;
  req.method = opts.method ?? "POST";
  req.headers = opts.headers ?? {};
  req.setEncoding = () => {};
  req.destroy = () => {};

  let statusCode = 200;
  let responseHeaders: Record<string, string> = {};
  let rawBody = "";

  const res: any = {
    headersSent: false,
    writableEnded: false,
    writeHead(code: number, hdrs: Record<string, string> = {}) {
      statusCode = code;
      responseHeaders = hdrs;
      res.headersSent = true;
    },
    end(chunk?: string) {
      if (chunk) rawBody += chunk;
      res.writableEnded = true;
    }
  };

  await telegramWebhookHandler(req, res);
  if ((opts.method ?? "POST") === "POST") {
    for (const chunk of opts.bodyChunks) {
      req.emit("data", chunk);
    }
    req.emit("end");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  let parsedBody: any = rawBody;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {}
  return { statusCode, headers: responseHeaders, body: parsedBody };
}

describe("Security, Anti-Ban, Privacy & Self-Healing Hardening", () => {
  const testToken = "9999999:TEST_BOT_TOKEN_FOR_SECURITY_UNIT_TESTS";
  const originalBotToken = process.env.BOT_TOKEN;
  const originalWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetChatInboundRateLimits();
  });

  afterEach(() => {
    if (originalBotToken === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = originalBotToken;

    if (originalWebhookSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = originalWebhookSecret;

    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("derives valid [A-Za-z0-9_-] webhook secret token and verifies header in constant time", () => {
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    const secret = getTelegramWebhookSecretToken(testToken);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{32,64}$/);
    expect(verifyTelegramWebhookSecretHeader(secret, testToken)).toBe(true);
    expect(verifyTelegramWebhookSecretHeader(undefined, testToken)).toBe(false);
    expect(verifyTelegramWebhookSecretHeader("wrong-secret-token", testToken)).toBe(false);
    expect(verifyTelegramWebhookSecretHeader(secret, "other-bot-token")).toBe(false);
  });

  it("rejects unsigned/forged Telegram webhook POSTs (403), oversized bodies (413), and accepts valid secret", async () => {
    process.env.BOT_TOKEN = testToken;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    const validSecret = getTelegramWebhookSecretToken(testToken);

    const forged = await invokeWebhookHandler({
      bodyChunks: [JSON.stringify({ update_id: 910001 })]
    });
    expect(forged.statusCode).toBe(403);
    expect(forged.body.ok).toBe(false);

    const wrongSecret = await invokeWebhookHandler({
      headers: { "x-telegram-bot-api-secret-token": "tampered_token_123" },
      bodyChunks: [JSON.stringify({ update_id: 910002 })]
    });
    expect(wrongSecret.statusCode).toBe(403);

    const oversized = await invokeWebhookHandler({
      headers: { "x-telegram-bot-api-secret-token": validSecret },
      bodyChunks: ["x".repeat(270 * 1024)]
    });
    expect(oversized.statusCode).toBe(413);

    const signedValid = await invokeWebhookHandler({
      headers: { "x-telegram-bot-api-secret-token": validSecret },
      bodyChunks: [JSON.stringify({ update_id: 910003 })]
    });
    expect(signedValid.statusCode).toBe(200);
    expect(signedValid.body.ok).toBe(true);
  });

  it("verifies Telegram Mini App initData HMAC-SHA256 signature and rejects tampered or expired payloads", () => {
    const nowSec = 1_760_000_000;
    const validInitData = buildSignedInitData({
      botToken: testToken,
      userId: 55443322,
      authDate: nowSec - 120
    });

    const okRes = verifyTelegramWebAppInitData(validInitData, testToken, 86_400, nowSec);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.userId).toBe(55443322);
    }

    // Tamper user ID inside payload
    const tampered = validInitData.replace("55443322", "99999999");
    const tamperedRes = verifyTelegramWebAppInitData(tampered, testToken, 86_400, nowSec);
    expect(tamperedRes.ok).toBe(false);

    // Wrong bot token
    const wrongBotRes = verifyTelegramWebAppInitData(validInitData, "111:OTHER", 86_400, nowSec);
    expect(wrongBotRes.ok).toBe(false);

    // Expired initData (>24h old)
    const expiredRes = verifyTelegramWebAppInitData(validInitData, testToken, 86_400, nowSec + 90_000);
    expect(expiredRes.ok).toBe(false);
  });

  it("enforces per-chat inbound anti-flood throttling and cleans up expired state", () => {
    const t0 = 1_760_000_000_000;
    for (let i = 0; i < INBOUND_MAX_UPDATES; i++) {
      expect(checkChatInboundRateLimit(777001, t0 + i * 50).allowed).toBe(true);
    }
    const burst = checkChatInboundRateLimit(777001, t0 + 900);
    expect(burst.allowed).toBe(false);

    // Still muted 5s later
    expect(checkChatInboundRateLimit(777001, t0 + 5_000).allowed).toBe(false);

    // Unmuted cleanly after 30s cooldown + window expiration
    expect(checkChatInboundRateLimit(777001, t0 + INBOUND_MUTE_MS + 11_000).allowed).toBe(true);
    expect(cleanupChatInboundRateLimits(t0 + INBOUND_MUTE_MS + 30_000)).toBeGreaterThanOrEqual(1);
  });

  it("retries once on Telegram 429 retry_after and auto-disables chats returning 403 blocked", async () => {
    process.env.BOT_TOKEN = testToken;

    let attempts429 = 0;
    global.fetch = vi.fn(async () => {
      attempts429 += 1;
      if (attempts429 === 1) {
        return new Response(
          JSON.stringify({ ok: false, description: "Too Many Requests", parameters: { retry_after: 0.1 } }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ ok: true, result: { message_id: 4242 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }) as any;

    const retryRes = await sendBotMessage(888001, "Test 429 recovery");
    expect(retryRes.ok).toBe(true);
    expect(retryRes.messageId).toBe(4242);
    expect(attempts429).toBe(2);

    // Now verify 403 blocked auto-deactivates pending jobs for that chat
    global.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ ok: false, description: "Forbidden: bot was blocked by the user" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }) as any;

    await messageDeletionService.scheduleDeletion(888002, 1111, 60_000);
    expect(messageDeletionService.getJob(888002, 1111)?.status).toBe("pending");

    const blockedRes = await sendBotMessage(888002, "Should trigger auto-disable");
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.blocked).toBe(true);
    expect(isPermanentChatBlockedError("Forbidden: bot was blocked by the user")).toBe(true);
    expect(messageDeletionService.getJob(888002, 1111)?.status).toBe("failed");
  });

  it("identifies transient Neon/Postgres disconnects for automatic pool self-healing", () => {
    expect(isTransientDbError({ code: "57P01", message: "terminating connection" })).toBe(true);
    expect(isTransientDbError({ code: "08006", message: "connection failure" })).toBe(true);
    expect(isTransientDbError(new Error("Connection terminated unexpectedly"))).toBe(true);
    expect(isTransientDbError({ code: "23505", message: "duplicate key value violates unique constraint" })).toBe(false);

    const diag = getDbPoolDiagnostics();
    expect(typeof diag.selfHealCount).toBe("number");
    expect(typeof diag.configured).toBe("boolean");
  });

  it("blocks SSRF hosts and Telegram URLs via isSafeExternalUrl and returns 400 on malformed webhook JSON", async () => {
    expect(isSafeExternalUrl("https://alerts.in.ua/llm")).toBe(true);
    expect(isSafeExternalUrl("http://localhost:8080/feed")).toBe(false);
    expect(isSafeExternalUrl("http://127.0.0.1/admin")).toBe(false);
    expect(isSafeExternalUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isSafeExternalUrl("http://10.0.0.5/internal")).toBe(false);
    expect(isSafeExternalUrl("http://172.16.0.10/feed")).toBe(false);
    expect(isSafeExternalUrl("http://192.168.1.1/feed")).toBe(false);
    expect(isSafeExternalUrl("http://[::1]/feed")).toBe(false);
    expect(isSafeExternalUrl("https://service.internal/feed")).toBe(false);
    expect(isSafeExternalUrl("https://t.me/s/somechannel")).toBe(false);
    expect(isSafeExternalUrl("ftp://example.com/feed")).toBe(false);

    process.env.BOT_TOKEN = testToken;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    const validSecret = getTelegramWebhookSecretToken(testToken);
    const badJson = await invokeWebhookHandler({
      headers: { "x-telegram-bot-api-secret-token": validSecret },
      bodyChunks: ["{not-valid-json"]
    });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.body.ok).toBe(false);
  });
});
