// api/cron/cleanup-messages.ts
export default async function handler(_req: any, res: any) {
  try {
    const [{ messageDeletionService }, { lifecycleCleanupService }] = await Promise.all([
      import("../../src/server/bot/messageDeletionService.js"),
      import("../../src/server/core/lifecyclePolicy.js")
    ]);

    // Trigger Render worker's cleanup endpoint as well (Render always holds BOT_TOKEN for Telegram deleteMessage calls)
    const [localResult, lifecycle, renderResult] = await Promise.all([
      messageDeletionService.processPendingDeletions(),
      lifecycleCleanupService.runCleanupSweep(),
      fetch("https://eye-radar.onrender.com/api/cron/cleanup-messages", {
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
      error: err?.message || String(err)
    };
    if (typeof res.status === "function") {
      return res.status(500).json(payload);
    }
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  }
}
