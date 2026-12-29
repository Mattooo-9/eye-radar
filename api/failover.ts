// api/failover.ts — Consolidated Render-first failover router (keeps Vercel Hobby function count at 8/12).
import crypto from "node:crypto";
import {
  computeFailoverImpacts,
  computeFailoverOsintFeed,
  computeFailoverTrackDiagnostic,
  sendJson,
  tryRenderJson
} from "../src/server/failover/liveFailover.js";
import { FirmsThermalSource } from "../src/server/sources/firmsThermal.js";
import { DeepStateFrontlineSource } from "../src/server/sources/deepstateFrontline.js";
import { UncertaintyEventManager } from "../src/server/core/uncertaintyEventManager.js";
import {
  createStarsInvoiceLink,
  getDonationsSummary,
  getStarsTreasuryReport
} from "../src/server/bot/starsPaymentService.js";
import { verifyTelegramWebAppInitData } from "../src/server/bot/botAccessGuard.js";
import { StarsInvoiceRequestSchema } from "../src/server/validation/schemas.js";

function isAuthorizedAdminFailover(req: any): boolean {
  const secret = (process.env.CRON_SECRET || process.env.ADMIN_API_KEY || "").trim();
  if (!secret) return process.env.NODE_ENV !== "production";
  const auth = String(req?.headers?.authorization || "").replace(/^Bearer\s+/i, "").trim();
  const apiKey = String(req?.headers?.["x-api-key"] || "").trim();
  const provided = auth || apiKey;
  if (!provided) return false;
  const hA = crypto.createHash("sha256").update(provided).digest();
  const hB = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(hA, hB);
}

const firmsFailoverSource = new FirmsThermalSource(process.env.NASA_FIRMS_MAP_KEY);
const frontlineFailoverSource = new DeepStateFrontlineSource();
const uncertaintyFailoverCache: { ts: number; events: any[] } = { ts: 0, events: [] };

export default async function handler(req: any, res: any) {
  const route = String(req?.query?.route || "").trim().toLowerCase();

  if (route === "osint-feed") {
    const rawLimit = Number(req?.query?.limit ?? 25);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.round(rawLimit)) : 25;
    const render = await tryRenderJson(`/api/osint/feed?limit=${limit}`, 2_200);
    if (render.ok && Array.isArray(render.data?.items)) {
      return sendJson(res, 200, render.data, "public, s-maxage=2, stale-while-revalidate=6");
    }
    try {
      const payload = await computeFailoverOsintFeed(limit, Date.now());
      return sendJson(res, 200, payload, "public, s-maxage=2, stale-while-revalidate=6");
    } catch {
      return sendJson(res, 200, { count: 0, failoverActive: true, channels: [], items: [] }, "no-store");
    }
  }

  if (route === "impacts") {
    const render = await tryRenderJson("/api/impacts", 2_200);
    if (render.ok && Array.isArray(render.data?.events)) {
      return sendJson(res, 200, render.data, "public, s-maxage=5, stale-while-revalidate=15");
    }
    const payload = await computeFailoverImpacts(Date.now());
    return sendJson(res, 200, payload, "public, s-maxage=5, stale-while-revalidate=15");
  }

  if (route === "uncertainty-events") {
    const render = await tryRenderJson("/api/uncertainty-events", 2_000);
    if (render.ok && Array.isArray(render.data?.events)) {
      return sendJson(res, 200, render.data, "public, s-maxage=12, stale-while-revalidate=30");
    }
    const now = Date.now();
    if (uncertaintyFailoverCache.events.length > 0 && now - uncertaintyFailoverCache.ts < 60_000) {
      return sendJson(
        res,
        200,
        { count: uncertaintyFailoverCache.events.length, events: uncertaintyFailoverCache.events, failoverActive: true, source: "nasa_firms_viirs" },
        "public, s-maxage=60, stale-while-revalidate=180"
      );
    }
    try {
      const obsList = await firmsFailoverSource.fetchThermalObservations();
      const mgr = new UncertaintyEventManager();
      for (const obs of obsList) mgr.ingestObservation(obs, now);
      const events = mgr.getActiveEvents(now);
      uncertaintyFailoverCache.ts = now;
      uncertaintyFailoverCache.events = events;
      return sendJson(
        res,
        200,
        { count: events.length, events, failoverActive: true, source: "nasa_firms_viirs" },
        "public, s-maxage=60, stale-while-revalidate=180"
      );
    } catch {
      return sendJson(
        res,
        200,
        { count: uncertaintyFailoverCache.events.length, events: uncertaintyFailoverCache.events, failoverActive: true, stale: uncertaintyFailoverCache.events.length > 0 },
        "public, s-maxage=30, stale-while-revalidate=90"
      );
    }
  }

  if (route === "config") {
    const render = await tryRenderJson("/api/config", 1_800);
    if (render.ok && typeof render.data?.wsUrl === "string") {
      return sendJson(res, 200, render.data, "public, s-maxage=30, stale-while-revalidate=60");
    }
    return sendJson(
      res,
      200,
      {
        wsUrl: "",
        failoverActive: true,
        renderStatus: !render.ok && render.suspended ? "suspended" : "unreachable",
        mapStyleUrl: "https://tiles.openfreemap.org/styles/dark"
      },
      "public, s-maxage=10, stale-while-revalidate=20"
    );
  }

  if (route === "frontline") {
    const render = await tryRenderJson("/api/frontline", 1_800);
    if (
      render.ok &&
      render.data &&
      typeof render.data === "object" &&
      (Array.isArray((render.data as any).features) || Boolean((render.data as any).geojson))
    ) {
      return sendJson(res, 200, render.data, "public, s-maxage=300, stale-while-revalidate=600");
    }
    try {
      const snap = await frontlineFailoverSource.fetchFrontline();
      return sendJson(res, 200, { ok: true, failoverActive: true, ...snap }, "public, s-maxage=300, stale-while-revalidate=600");
    } catch {
      const cached = frontlineFailoverSource.getCached();
      if (cached) {
        return sendJson(res, 200, { ok: true, failoverActive: true, stale: true, ...cached }, "public, s-maxage=120, stale-while-revalidate=300");
      }
      return sendJson(
        res,
        200,
        { ok: false, failoverActive: true, source: "builtin_fallback", features: [] },
        "public, s-maxage=15, stale-while-revalidate=30"
      );
    }
  }

  if (route === "location") {
    const method = String(req?.method || "GET").toUpperCase();
    const initData = typeof req?.headers?.["x-telegram-init-data"] === "string" ? req.headers["x-telegram-init-data"] : "";
    const forwardHeaders: Record<string, string> = { Accept: "application/json" };
    if (initData) forwardHeaders["x-telegram-init-data"] = initData;
    if (method === "GET") {
      const params = new URLSearchParams();
      if (typeof req?.query?.userId === "string" && req.query.userId.trim()) params.set("userId", req.query.userId.trim());
      if (typeof req?.query?.chatId === "string" && req.query.chatId.trim()) params.set("chatId", req.query.chatId.trim());
      const qs = params.toString();
      try {
        const r = await fetch(`https://eye-radar.onrender.com/api/location${qs ? `?${qs}` : ""}`, {
          headers: forwardHeaders,
          signal: AbortSignal.timeout(2_000)
        });
        if (r.ok && (r.headers.get("content-type") || "").includes("application/json")) {
          return sendJson(res, r.status, await r.json(), "no-store");
        }
      } catch {}
      return sendJson(res, 200, { ok: false, failoverActive: true, message: "No saved location in failover mode" }, "no-store");
    }
    if (method === "POST") {
      try {
        const bodyStr = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
        if (Buffer.byteLength(bodyStr, "utf8") > 16 * 1024) {
          return sendJson(res, 413, { ok: false, error: "Payload too large" }, "no-store");
        }
        const r = await fetch("https://eye-radar.onrender.com/api/location", {
          method: "POST",
          headers: { ...forwardHeaders, "Content-Type": "application/json" },
          body: bodyStr,
          signal: AbortSignal.timeout(2_500)
        });
        if ((r.headers.get("content-type") || "").includes("application/json") && r.status < 500) {
          return sendJson(res, r.status, await r.json(), "no-store");
        }
      } catch {}
    }
    return sendJson(res, 200, { ok: false, failoverActive: true, message: "Saved locally on device while backend is suspended" }, "no-store");
  }

  if (route === "diagnostics-client") {
    return sendJson(res, 200, { ok: true, failoverActive: true }, "no-store");
  }

  if (route === "track-diagnostic") {
    const id = typeof req?.query?.id === "string" ? req.query.id.trim() : "";
    if (!id) return sendJson(res, 400, { ok: false, error: "Missing track id" }, "no-store");
    const render = await tryRenderJson(`/api/tracks/${encodeURIComponent(id)}/diagnostic`, 1_800);
    if (render.ok && render.data) {
      return sendJson(res, 200, render.data, "public, s-maxage=2, stale-while-revalidate=6");
    }
    const diag = await computeFailoverTrackDiagnostic(id, Date.now());
    if (!diag) return sendJson(res, 404, { ok: false, error: "Track not found" }, "no-store");
    return sendJson(res, 200, diag, "public, s-maxage=2, stale-while-revalidate=6");
  }

  if (route === "stars-info") {
    const render = await tryRenderJson("/api/payments/stars/info", 1_800);
    if (render.ok && render.data?.ok) {
      return sendJson(res, 200, render.data, "public, s-maxage=15, stale-while-revalidate=30");
    }
    const botToken = (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || "").trim();
    const summary = await getDonationsSummary();
    return sendJson(
      res,
      200,
      {
        ok: true,
        enabled: Boolean(botToken && botToken !== "YOUR_TELEGRAM_BOT_TOKEN"),
        currency: "XTR",
        presets: [],
        botUsername: "AppEye_bot",
        directToBotOwner: true,
        totalTransactions: summary.totalTransactions,
        totalStars: summary.totalStars,
        failoverActive: true
      },
      "public, s-maxage=15, stale-while-revalidate=30"
    );
  }

  if (route === "stars-invoice") {
    if (String(req?.method || "GET").toUpperCase() !== "POST") {
      return sendJson(res, 405, { ok: false, error: "Method not allowed" }, "no-store");
    }
    let bodyObj: unknown = req?.body;
    if (typeof bodyObj === "string") {
      if (Buffer.byteLength(bodyObj, "utf8") > 4096) {
        return sendJson(res, 413, { ok: false, error: "Payload too large" }, "no-store");
      }
      try {
        bodyObj = JSON.parse(bodyObj);
      } catch {
        return sendJson(res, 400, { ok: false, error: "Malformed JSON body" }, "no-store");
      }
    }
    const parsed = StarsInvoiceRequestSchema.safeParse(bodyObj ?? {});
    if (!parsed.success) {
      return sendJson(res, 400, { ok: false, error: "Вкажіть коректну кількість Telegram Stars (від 1 до 2500)." }, "no-store");
    }
    const botToken = (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || "").trim();
    if (parsed.data.userId !== undefined) {
      const initData = typeof req?.headers?.["x-telegram-init-data"] === "string" ? req.headers["x-telegram-init-data"] : "";
      if (!botToken || !initData) {
        return sendJson(res, 403, { ok: false, error: "Потрібна авторизація Telegram Mini App." }, "no-store");
      }
      const verified = verifyTelegramWebAppInitData(initData, botToken);
      if (!verified.ok || (verified.userId && verified.userId !== parsed.data.userId)) {
        return sendJson(res, 403, { ok: false, error: "Недійсний підпис сесії Telegram." }, "no-store");
      }
    }
    const result = await createStarsInvoiceLink({
      amountStars: parsed.data.amountStars,
      chatId: parsed.data.userId
    });
    if (!result.ok) {
      return sendJson(res, 503, result, "no-store");
    }
    return sendJson(res, 200, result, "no-store");
  }

  if (route === "stars-treasury") {
    if (!isAuthorizedAdminFailover(req)) {
      return sendJson(res, 401, { ok: false, error: "Unauthorized" }, "no-store");
    }
    const report = await getStarsTreasuryReport();
    return sendJson(res, report.ok ? 200 : 503, report, "no-store");
  }

  return sendJson(res, 404, { ok: false, error: "Unknown failover route" }, "no-store");
}
