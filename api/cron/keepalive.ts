// api/cron/keepalive.ts
// Lightweight unified keepalive endpoint for GitHub Actions & external uptime monitors:
// keeps Render worker warm, refreshes Vercel edge ADS-B relay, verifies alerts, and triggers Telegram cleanup.

export default async function handler(_req: any, res: any) {
  const startedAt = Date.now();
  const [healthRes, alertsRes, cleanupRes, adsbRes] = await Promise.allSettled([
    fetch("https://eye-radar.onrender.com/health", { signal: AbortSignal.timeout(8_000) }).then((r) =>
      r.ok ? r.json() : null
    ),
    fetch("https://eye-radar.onrender.com/api/alerts", { signal: AbortSignal.timeout(6_000) }).then((r) =>
      r.ok ? r.json() : null
    ),
    fetch("https://eye-radar.onrender.com/api/cron/cleanup-messages", { signal: AbortSignal.timeout(6_000) }).then((r) =>
      r.ok ? r.json() : null
    ),
    fetch("https://eye-radar.vercel.app/api/adsb/mil", { signal: AbortSignal.timeout(6_000) }).then((r) =>
      r.ok ? r.json() : null
    )
  ]);

  const health = healthRes.status === "fulfilled" ? (healthRes.value as any) : null;
  const alerts = alertsRes.status === "fulfilled" ? (alertsRes.value as any) : null;
  const cleanup = cleanupRes.status === "fulfilled" ? (cleanupRes.value as any) : null;
  const adsb = adsbRes.status === "fulfilled" ? (adsbRes.value as any) : null;

  const ok = Boolean(health?.ok && health?.database?.ok);
  res.setHeader("Cache-Control", "no-store");
  return res.status(ok ? 200 : 503).json({
    ok,
    latencyMs: Date.now() - startedAt,
    sha: health?.releaseSha ? String(health.releaseSha).slice(0, 7) : null,
    health: health?.summary?.overallHealth ?? "UNKNOWN",
    ramMb: health?.watchdog?.memoryMb ?? null,
    dbMs: health?.database?.latencyMs ?? null,
    alertsCount: alerts?.count ?? null,
    alertsStatus: alerts?.status ?? null,
    adsbRelayOk: Boolean(adsb?.ok),
    adsbUpstream: adsb?.upstream ?? null,
    deletedBotMessages: cleanup?.deleted ?? 0,
    queueSize: cleanup?.queueSize ?? null,
    timestamp: Date.now()
  });
}
