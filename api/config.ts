// api/config.ts — Render-first with instant failover config so client avoids stalling on suspended WS
import { sendJson, tryRenderJson } from "../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  const render = await tryRenderJson("/api/config", 1_800);
  if (render.ok && typeof render.data?.wsUrl === "string") {
    return sendJson(res, 200, render.data, "no-store");
  }
  return sendJson(
    res,
    200,
    {
      wsUrl: "",
      failoverActive: true,
      renderStatus: !render.ok && render.suspended ? "suspended" : "unreachable",
      mapStyleUrl: "https://tiles.openfreemap.org/styles/dark"
    },
    "public, s-maxage=10, stale-while-revalidate=30"
  );
}
