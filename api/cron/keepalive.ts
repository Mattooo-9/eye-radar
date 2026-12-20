// api/cron/keepalive.ts
// Unified keepalive & health check for Render backend + Vercel live failover endpoints.

export default async function handler(_req: any, res: any) {
  const startedAt = Date.now();
  const [healthRes, targetsRes, alertsRes, cleanupRes, adsbRes] = await Promise.allSettled([
    fetch("https://eye-radar.onrender.com/health", { signal: AbortSignal.timeout(5_000) }).then((r) =>
      r.ok ? r.json() : null
    ),
    fetch("https://eye-radar.vercel.app/api/targets", { signal: AbortSignal.timeout(7_000) }).then((r) =>
      r.ok ? r.json() : null
    ),
    fetch("https://eye-radar.vercel.app/api/alerts", { signal: AbortSignal.timeout(7_000) }).then((r) =>
      r.ok ? r.json() : null
    ),
    fetch("https://eye-radar.onrender.com/api/cron/cleanup-messages", { signal: AbortSignal.timeout(5_000) }).then((r) =>
      r.ok ? r.json() : null
    ),
    fetch("https://eye-radar.vercel.app/api/adsb/mil", { signal: AbortSignal.timeout(6_000) }).then((r) =>
      r.ok ? r.json() : null
    )
  ]);

  const health = healthRes.status === "fulfilled" ? (healthRes.value as any) : null;
  const targets = targetsRes.status === "fulfilled" ? (targetsRes.value as any) : null;
  const alerts = alertsRes.status === "fulfilled" ? (alertsRes.value as any) : null;
  const cleanup = cleanupRes.status === "fulfilled" ? (cleanupRes.value as any) : null;
  const adsb = adsbRes.status === "fulfilled" ? (adsbRes.value as any) : null;

  const renderOk = Boolean(health?.ok && health?.database?.ok);
  const failoverOk = Boolean(Array.isArray(targets?.tracks) && alerts?.status === "fresh");
  const ok = renderOk || failoverOk;

  res.setHeader("Cache-Control", "no-store");
  return res.status(ok ? 200 : 503).json({
    ok,
    mode: renderOk ? "render_primary" : failoverOk ? "vercel_failover" : "offline",
    latencyMs: Date.now() - startedAt,
    sha: health?.releaseSha ? String(health.releaseSha).slice(0, 7) : null,
    renderOk,
    failoverOk,
    tracksCount: Array.isArray(targets?.tracks) ? targets.tracks.length : null,
    alertsCount: alerts?.count ?? null,
    alertsStatus: alerts?.status ?? null,
    adsbRelayOk: Boolean(adsb?.ok),
    deletedBotMessages: cleanup?.deleted ?? 0,
    timestamp: Date.now()
  });
}
