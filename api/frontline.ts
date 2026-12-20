// api/frontline.ts — Render-first with graceful HTTP 200 fallback so MapView keeps built-in frontline cleanly
import { sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  const render = await tryRenderJson("/api/frontline", 1_800);
  if (render.ok && render.data) {
    return sendJson(res, 200, render.data, "public, s-maxage=30, stale-while-revalidate=120");
  }
  return sendJson(
    res,
    200,
    { ok: false, failoverActive: true, source: "builtin_fallback", features: [] },
    "public, s-maxage=30, stale-while-revalidate=120"
  );
}
