// api/cron/cleanup-messages.ts
import crypto from "node:crypto";

function isAuthorizedCron(req: any): boolean {
  const cronSecret = (process.env.CRON_SECRET || process.env.ADMIN_API_KEY || "").trim();
  if (!cronSecret) {
    // Fail closed in production so missing secrets never expose cleanup endpoints unauthenticated
    return process.env.NODE_ENV !== "production";
  }
  const auth = String(req?.headers?.authorization || "").replace(/^Bearer\s+/i, "").trim();
  const apiKey = String(req?.headers?.["x-api-key"] || "").trim();
  const provided = auth || apiKey;
  if (!provided) return false;
  const hA = crypto.createHash("sha256").update(provided).digest();
  const hB = crypto.createHash("sha256").update(cronSecret).digest();
  return crypto.timingSafeEqual(hA, hB);
}

export default async function handler(req: any, res: any) {
  if (!isAuthorizedCron(req)) {
    const body = { ok: false, error: "Unauthorized" };
    if (typeof res.status === "function") return res.status(401).json(body);
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
    return;
  }
  try {
    const [{ messageDeletionService }, { lifecycleCleanupService }, { maybeNotifyAdminStarsReady }] = await Promise.all([
      import("../../src/server/bot/messageDeletionService.js"),
      import("../../src/server/core/lifecyclePolicy.js"),
      import("../../src/server/bot/starsPaymentService.js")
    ]);

    const adminKey = (process.env.CRON_SECRET || process.env.ADMIN_API_KEY || "").trim();
    const [localResult, lifecycle, starsTreasuryAlert, renderResult] = await Promise.all([
      messageDeletionService.processPendingDeletions(),
      lifecycleCleanupService.runCleanupSweep(),
      maybeNotifyAdminStarsReady().catch(() => ({ checked: false, ready: false, notified: false })),
      fetch("https://eye-radar.onrender.com/api/cron/cleanup-messages", {
        headers: adminKey ? { Authorization: `Bearer ${adminKey}` } : undefined,
        signal: AbortSignal.timeout(10_000)
      })
        .then(async (r) => (r.ok ? ((await r.json()) as any) : null))
        .catch(() => null)
    ]);

    const payload = {
      ok: true,
      deleted: (localResult.deleted ?? 0) + (renderResult?.deleted ?? 0),
      errors: (localResult.errors ?? 0) + (renderResult?.errors ?? 0),
      lifecycle,
      starsTreasuryAlert,
      renderCleanup: renderResult ? { ok: renderResult.ok, deleted: renderResult.deleted, queueSize: renderResult.queueSize } : null,
      backendHealthy: Boolean(renderResult?.ok),
      timestamp: Date.now()
    };
    if (typeof res.status === "function") {
      return res.status(200).json(payload);
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  } catch (err: any) {
    const payload = {
      ok: false,
      error: "Cleanup sweep failed"
    };
    if (typeof res.status === "function") {
      return res.status(500).json(payload);
    }
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  }
}
