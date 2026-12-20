import { sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  const render = await tryRenderJson("/health", 2_200);
  if (render.ok && render.data) {
    return sendJson(res, 200, { ...render.data, failoverReady: true, renderStatus: "online" }, "no-store");
  }
  const renderStatus = !render.ok && render.suspended ? "suspended" : "unreachable";
  const renderHttpStatus = !render.ok ? render.status : 0;
  return sendJson(
    res,
    200,
    {
      ok: true,
      service: "eye-radar-vercel-failover",
      failoverReady: true,
      failoverActive: true,
      renderStatus,
      renderHttpStatus,
      timestamp: Date.now()
    },
    "no-store"
  );
}
