// api/impacts.ts — Render-first with live §5 verified incident reports failover (0 OPSEC leaks)
import { computeFailoverImpacts, sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  const render = await tryRenderJson("/api/impacts", 2_200);
  if (render.ok && Array.isArray(render.data?.events)) {
    return sendJson(res, 200, render.data, "no-store");
  }
  const payload = await computeFailoverImpacts(Date.now());
  return sendJson(res, 200, payload, "public, s-maxage=12, stale-while-revalidate=30");
}
