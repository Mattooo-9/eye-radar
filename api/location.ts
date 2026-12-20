// api/location.ts — Render-first with graceful HTTP 200 failover response (0 console 503 spam)
import { sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(req: any, res: any) {
  const method = String(req?.method || "GET").toUpperCase();
  if (method === "GET") {
    const userId = typeof req?.query?.userId === "string" ? encodeURIComponent(req.query.userId) : "";
    const render = await tryRenderJson(`/api/location${userId ? `?userId=${userId}` : ""}`, 1_800);
    if (render.ok && render.data) {
      return sendJson(res, 200, render.data, "no-store");
    }
    return sendJson(res, 200, { ok: false, failoverActive: true, message: "No saved location in failover mode" }, "no-store");
  }
  return sendJson(res, 200, { ok: false, failoverActive: true, message: "Saved locally on device while backend is suspended" }, "no-store");
}
