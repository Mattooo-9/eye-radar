// api/uncertainty-events.ts — Render-first with honest empty failover
import { sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  const render = await tryRenderJson("/api/uncertainty-events", 2_000);
  if (render.ok && Array.isArray(render.data?.events)) {
    return sendJson(res, 200, render.data, "no-store");
  }
  return sendJson(res, 200, { events: [], failoverActive: true }, "public, s-maxage=10, stale-while-revalidate=30");
}
