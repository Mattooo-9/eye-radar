// api/osint/feed.ts — Render-first with live alerts.in.ua/llm SITREP failover
import { computeFailoverOsintFeed, sendJson, tryRenderJson } from "../../src/server/failover/liveFailover.js";

export default async function handler(req: any, res: any) {
  const rawLimit = Number(req?.query?.limit ?? 25);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.round(rawLimit)) : 25;
  const render = await tryRenderJson(`/api/osint/feed?limit=${limit}`, 2_200);
  if (render.ok && Array.isArray(render.data?.items)) {
    return sendJson(res, 200, render.data, "no-store");
  }
  try {
    const payload = await computeFailoverOsintFeed(limit, Date.now());
    return sendJson(res, 200, payload, "public, s-maxage=8, stale-while-revalidate=20");
  } catch {
    return sendJson(res, 200, { count: 0, failoverActive: true, channels: [], items: [] }, "no-store");
  }
}
