// api/failover.ts — Consolidated Render-first failover router (keeps Vercel Hobby function count at 8/12).
import {
  computeFailoverImpacts,
  computeFailoverOsintFeed,
  computeFailoverTrackDiagnostic,
  sendJson,
  tryRenderJson
} from "../src/server/failover/liveFailover.js";
import { FirmsThermalSource } from "../src/server/sources/firmsThermal.js";
import { DeepStateFrontlineSource } from "../src/server/sources/deepstateFrontline.js";
import { UncertaintyEventManager } from "../src/server/core/uncertaintyEventManager.js";

const firmsFailoverSource = new FirmsThermalSource(process.env.NASA_FIRMS_MAP_KEY);
const frontlineFailoverSource = new DeepStateFrontlineSource();
const uncertaintyFailoverCache: { ts: number; events: any[] } = { ts: 0, events: [] };

export default async function handler(req: any, res: any) {
  const route = String(req?.query?.route || "").trim().toLowerCase();

  if (route === "osint-feed") {
    const rawLimit = Number(req?.query?.limit ?? 25);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.round(rawLimit)) : 25;
    const render = await tryRenderJson(`/api/osint/feed?limit=${limit}`, 2_200);
    if (render.ok && Array.isArray(render.data?.items)) {
      return sendJson(res, 200, render.data, "public, s-maxage=3, stale-while-revalidate=10");
    }
    try {
      const payload = await computeFailoverOsintFeed(limit, Date.now());
      return sendJson(res, 200, payload, "public, s-maxage=3, stale-while-revalidate=10");
    } catch {
      return sendJson(res, 200, { count: 0, failoverActive: true, channels: [], items: [] }, "no-store");
    }
  }

  if (route === "impacts") {
    const render = await tryRenderJson("/api/impacts", 2_200);
    if (render.ok && Array.isArray(render.data?.events)) {
      return sendJson(res, 200, render.data, "public, s-maxage=5, stale-while-revalidate=15");
    }
    const payload = await computeFailoverImpacts(Date.now());
    return sendJson(res, 200, payload, "public, s-maxage=5, stale-while-revalidate=15");
  }

  if (route === "uncertainty-events") {
    const render = await tryRenderJson("/api/uncertainty-events", 2_000);
    if (render.ok && Array.isArray(render.data?.events)) {
      return sendJson(res, 200, render.data, "public, s-maxage=12, stale-while-revalidate=30");
    }
    const now = Date.now();
    if (uncertaintyFailoverCache.events.length > 0 && now - uncertaintyFailoverCache.ts < 60_000) {
      return sendJson(
        res,
        200,
        { count: uncertaintyFailoverCache.events.length, events: uncertaintyFailoverCache.events, failoverActive: true, source: "nasa_firms_viirs" },
        "public, s-maxage=60, stale-while-revalidate=180"
      );
    }
    try {
      const obsList = await firmsFailoverSource.fetchThermalObservations();
      const mgr = new UncertaintyEventManager();
      for (const obs of obsList) mgr.ingestObservation(obs, now);
      const events = mgr.getActiveEvents(now);
      uncertaintyFailoverCache.ts = now;
      uncertaintyFailoverCache.events = events;
      return sendJson(
        res,
        200,
        { count: events.length, events, failoverActive: true, source: "nasa_firms_viirs" },
        "public, s-maxage=60, stale-while-revalidate=180"
      );
    } catch {
      return sendJson(
        res,
        200,
        { count: uncertaintyFailoverCache.events.length, events: uncertaintyFailoverCache.events, failoverActive: true, stale: uncertaintyFailoverCache.events.length > 0 },
        "public, s-maxage=30, stale-while-revalidate=90"
      );
    }
  }

  if (route === "config") {
    const render = await tryRenderJson("/api/config", 1_800);
    if (render.ok && typeof render.data?.wsUrl === "string") {
      return sendJson(res, 200, render.data, "public, s-maxage=120, stale-while-revalidate=300");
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
      "public, s-maxage=60, stale-while-revalidate=180"
    );
  }

  if (route === "frontline") {
    const render = await tryRenderJson("/api/frontline", 1_800);
    if (render.ok && render.data) {
      return sendJson(res, 200, render.data, "public, s-maxage=300, stale-while-revalidate=600");
    }
    try {
      const snap = await frontlineFailoverSource.fetchFrontline();
      return sendJson(res, 200, { ok: true, failoverActive: true, ...snap }, "public, s-maxage=300, stale-while-revalidate=600");
    } catch {
      const cached = frontlineFailoverSource.getCached();
      if (cached) {
        return sendJson(res, 200, { ok: true, failoverActive: true, stale: true, ...cached }, "public, s-maxage=120, stale-while-revalidate=300");
      }
      return sendJson(
        res,
        200,
        { ok: false, failoverActive: true, source: "builtin_fallback", features: [] },
        "public, s-maxage=120, stale-while-revalidate=300"
      );
    }
  }

  if (route === "location") {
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

  if (route === "diagnostics-client") {
    return sendJson(res, 200, { ok: true, failoverActive: true }, "no-store");
  }

  if (route === "track-diagnostic") {
    const id = typeof req?.query?.id === "string" ? req.query.id.trim() : "";
    if (!id) return sendJson(res, 400, { ok: false, error: "Missing track id" }, "no-store");
    const render = await tryRenderJson(`/api/tracks/${encodeURIComponent(id)}/diagnostic`, 1_800);
    if (render.ok && render.data) {
      return sendJson(res, 200, render.data, "public, s-maxage=2, stale-while-revalidate=6");
    }
    const diag = await computeFailoverTrackDiagnostic(id, Date.now());
    if (!diag) return sendJson(res, 404, { ok: false, error: "Track not found" }, "no-store");
    return sendJson(res, 200, diag, "public, s-maxage=2, stale-while-revalidate=6");
  }

  return sendJson(res, 404, { ok: false, error: "Unknown failover route" }, "no-store");
}
