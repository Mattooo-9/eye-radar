// api/targets.ts — Render-first with instant automatic 18-source live failover (3s edge freshness)
import { computeFailoverTargets, sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  const render = await tryRenderJson("/api/targets", 1_800);
  if (render.ok && Array.isArray(render.data?.tracks)) {
    return sendJson(res, 200, render.data, "public, s-maxage=3, stale-while-revalidate=12");
  }
  const payload = await computeFailoverTargets(Date.now(), !render.ok && render.suspended);
  return sendJson(res, 200, payload, "public, s-maxage=3, stale-while-revalidate=12");
}
