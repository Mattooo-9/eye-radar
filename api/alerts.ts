// api/alerts.ts — Render-first with instant automatic 4-mirror official alert consensus failover
import { computeFailoverAlerts, sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  const render = await tryRenderJson("/api/alerts", 2_200);
  if (render.ok && Array.isArray(render.data?.alerts)) {
    return sendJson(res, 200, render.data, "no-store");
  }
  const payload = await computeFailoverAlerts(Date.now(), !render.ok && render.suspended);
  return sendJson(res, 200, payload, "public, s-maxage=8, stale-while-revalidate=20");
}
