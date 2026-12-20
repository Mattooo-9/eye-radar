// api/diagnostics/client.ts — Absorb client telemetry cleanly when Render is suspended (0 console 503 spam)
import { sendJson } from "../../src/server/failover/liveFailover.js";

export default async function handler(_req: any, res: any) {
  return sendJson(res, 200, { ok: true, failoverActive: true }, "no-store");
}
