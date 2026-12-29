import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSignedStarsPayload,
  formatStarsTreasuryMessageUk,
  getStarsTreasuryReport,
  getTelegramBotStarTransactions,
  handlePreCheckoutQuery,
  handleSuccessfulPayment,
  resetStarsMemoryCacheForTests,
  sendStarsInvoiceToChat,
  STARS_HOLD_PERIOD_MS,
  STARS_PRESET_AMOUNTS,
  verifySignedStarsPayload
} from "../server/bot/starsPaymentService.js";

describe("Telegram Stars Payment Service (XTR)", () => {
  beforeEach(() => {
    resetStarsMemoryCacheForTests();
  });

  it("signs and verifies Stars invoice payloads with constant-time HMAC and rejects tampering", () => {
    expect(STARS_PRESET_AMOUNTS).toEqual([25, 50, 100, 250, 500]);
    const customPayload = buildSignedStarsPayload(15, 777111);
    expect(verifySignedStarsPayload(customPayload, 15).amountStars).toBe(15);
    const payload = buildSignedStarsPayload(100, 555777);
    expect(Buffer.byteLength(payload, "utf8")).toBeLessThanOrEqual(128);

    const verified = verifySignedStarsPayload(payload, 100);
    expect(verified.valid).toBe(true);
    expect(verified.amountStars).toBe(100);
    expect(verified.chatId).toBe(555777);

    // Reject amount mismatch
    const wrongAmount = verifySignedStarsPayload(payload, 250);
    expect(wrongAmount.valid).toBe(false);

    // Reject tampered signature
    const tampered = `${payload.slice(0, -4)}ffff`;
    expect(verifySignedStarsPayload(tampered, 100).valid).toBe(false);
  });

  it("approves valid XTR pre_checkout_query and rejects invalid currency or tampered payload with Ukrainian error", async () => {
    const origFetch = globalThis.fetch;
    const origToken = process.env.BOT_TOKEN;
    process.env.BOT_TOKEN = "123456:TEST_BOT_TOKEN";

    const answers: Array<{ ok: boolean; error_message?: string }> = [];
    globalThis.fetch = vi.fn(async (_url: any, init: any) => {
      if (init?.body) answers.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }) as any;

    try {
      const payload = buildSignedStarsPayload(50, 998877);
      const okRes = await handlePreCheckoutQuery({
        id: "pcq_valid_1",
        from: { id: 998877 },
        currency: "XTR",
        total_amount: 50,
        invoice_payload: payload
      });
      expect(okRes.ok).toBe(true);
      expect(answers[0].ok).toBe(true);

      const badCurrency = await handlePreCheckoutQuery({
        id: "pcq_bad_cur",
        currency: "USD",
        total_amount: 50,
        invoice_payload: payload
      });
      expect(badCurrency.ok).toBe(false);
      expect(badCurrency.errorMessage).toContain("Telegram Stars");
      expect(answers[1].ok).toBe(false);

      const badAmount = await handlePreCheckoutQuery({
        id: "pcq_bad_amt",
        currency: "XTR",
        total_amount: 100,
        invoice_payload: payload
      });
      expect(badAmount.ok).toBe(false);
      expect(answers[2].ok).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
      if (origToken === undefined) delete process.env.BOT_TOKEN;
      else process.env.BOT_TOKEN = origToken;
    }
  });

  it("credits successful payment once and prevents duplicate credits by chargeId or invoicePayload", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), { status: 200 });
    }) as any;

    try {
      const payload = buildSignedStarsPayload(25, 112233);

      const first = await handleSuccessfulPayment(112233, {
        currency: "XTR",
        total_amount: 25,
        invoice_payload: payload,
        telegram_payment_charge_id: "tg_charge_001"
      });
      expect(first.ok).toBe(true);
      expect(first.credited).toBe(true);
      expect(first.duplicate).toBe(false);
      expect(first.amountStars).toBe(25);

      // Exact replay with same chargeId & payload must NOT credit again
      const replay = await handleSuccessfulPayment(112233, {
        currency: "XTR",
        total_amount: 25,
        invoice_payload: payload,
        telegram_payment_charge_id: "tg_charge_001"
      });
      expect(replay.ok).toBe(true);
      expect(replay.credited).toBe(false);
      expect(replay.duplicate).toBe(true);

      // Same payload with a different chargeId must also be rejected as duplicate
      const duplicatePayload = await handleSuccessfulPayment(112233, {
        currency: "XTR",
        total_amount: 25,
        invoice_payload: payload,
        telegram_payment_charge_id: "tg_charge_002"
      });
      expect(duplicatePayload.ok).toBe(true);
      expect(duplicatePayload.credited).toBe(false);
      expect(duplicatePayload.duplicate).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("sends native Telegram Stars sendInvoice directly to chat with XTR currency and signed payload", async () => {
    const origFetch = globalThis.fetch;
    const origToken = process.env.BOT_TOKEN;
    process.env.BOT_TOKEN = "123456:TEST_BOT_TOKEN";

    const calls: Array<{ url: string; body: any }> = [];
    globalThis.fetch = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : {} });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 4321 } }), { status: 200 });
    }) as any;

    try {
      const res = await sendStarsInvoiceToChat(778899, 100);
      expect(res.ok).toBe(true);
      expect(res.messageId).toBe(4321);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain("/sendInvoice");
      expect(calls[0].body.chat_id).toBe(778899);
      expect(calls[0].body.currency).toBe("XTR");
      expect(calls[0].body.provider_token).toBe("");
      expect(calls[0].body.prices).toEqual([{ label: "Добровільна підтримка розробників", amount: 100 }]);
      expect(verifySignedStarsPayload(calls[0].body.payload, 100).valid).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      if (origToken === undefined) delete process.env.BOT_TOKEN;
      else process.env.BOT_TOKEN = origToken;
    }
  });

  it("queries getTelegramBotStarTransactions safely for admin Stars audit", async () => {
    const origFetch = globalThis.fetch;
    const origToken = process.env.BOT_TOKEN;
    process.env.BOT_TOKEN = "123456:TEST_BOT_TOKEN";

    globalThis.fetch = vi.fn(async (url: any) => {
      expect(String(url)).toContain("/getStarTransactions");
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            transactions: [{ amount: 50 }, { amount: 100 }, { amount: -25 }]
          }
        }),
        { status: 200 }
      );
    }) as any;

    try {
      const txSummary = await getTelegramBotStarTransactions(20);
      expect(txSummary.ok).toBe(true);
      expect(txSummary.transactionsCount).toBe(3);
      expect(txSummary.netStars).toBe(125);
    } finally {
      globalThis.fetch = origFetch;
      if (origToken === undefined) delete process.env.BOT_TOKEN;
      else process.env.BOT_TOKEN = origToken;
    }
  });

  it("computes honest 21-day Fragment maturity and 1000-star threshold in getStarsTreasuryReport", async () => {
    const origFetch = globalThis.fetch;
    const origToken = process.env.BOT_TOKEN;
    process.env.BOT_TOKEN = "123456:TEST_BOT_TOKEN";
    const now = 1_798_500_000_000;
    const maturedSec = Math.floor((now - STARS_HOLD_PERIOD_MS - 3600_000) / 1000);
    const heldSec = Math.floor((now - 5 * 24 * 60 * 60 * 1000) / 1000);

    globalThis.fetch = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("/getMyStarBalance")) {
        return new Response(JSON.stringify({ ok: true, result: { amount: 1350, nanostar_amount: 0 } }), { status: 200 });
      }
      if (u.includes("/getStarTransactions")) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              transactions: [
                { amount: 1100, date: maturedSec, source: { type: "user" } },
                { amount: 300, date: heldSec, source: { type: "user" } },
                { amount: 50, date: maturedSec, receiver: { type: "fragment" } }
              ]
            }
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as any;

    try {
      const report = await getStarsTreasuryReport(now);
      expect(report.ok).toBe(true);
      expect(report.manualWithdrawalOnly).toBe(true);
      expect(report.currentBalanceStars).toBe(1350);
      expect(report.maturedEstimateStars).toBe(1050);
      expect(report.pendingHoldStars).toBe(300);
      expect(report.readyForFragmentWithdraw).toBe(true);
      expect(report.starsNeededForWithdraw).toBe(0);
      expect(report.nextUnlockAt).toBe(heldSec * 1000 + STARS_HOLD_PERIOD_MS);
      expect(report.estimatedUsdAvailable).toBe(13.65);

      const text = formatStarsTreasuryMessageUk(report);
      expect(text).toContain("1350");
      expect(text).toContain("1050");
      expect(text).toContain("Fragment");
      expect(text).toContain("лише вручну");
    } finally {
      globalThis.fetch = origFetch;
      if (origToken === undefined) delete process.env.BOT_TOKEN;
      else process.env.BOT_TOKEN = origToken;
    }
  });
});
