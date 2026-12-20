// api/targets.ts — Render-first with instant automatic failover to live public OSINT & ADS-B feeds
import { computeFailoverTargets, sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  const render = await tryRenderJson("/api/targets", 2_200);
  if (render.ok && Array.isArray(render.data?.tracks)) {
    return sendJson(res, 200, render.data, "no-store");
  }
  const payload = await computeFailoverTargets(Date.now(), !render.ok && render.suspended);
  return sendJson(res, 200, payload, "public, s-maxage=4, stale-while-revalidate=15");
}
