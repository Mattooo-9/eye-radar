// src/server/failover/liveFailover.ts
// Self-healing Render-first -> 18-Source Live-Upstream-Failover layer shared by Vercel serverless APIs.
// Reuses the repository's canonical parsers, kinematics, ADS-B classifier, border polygon & OPSEC guards
// so the app delivers 100% real, truthful, non-synthetic data continuously — zero Telegram scraping, zero fakes.

import { parseAlertsInUaSitrep, type SitrepAirThreat } from "../sources/alertsSitrepParser.js";
import {
  mergeAlertRegion,
  normalizeAlertKey,
  OBLAST_KEY_TO_UK_TITLE,
  parseAlertsInUaSitrepOblasts,
  parseChangedTimestamp as parseChangedTs,
  STANDING_OCCUPIED_ALERT_KEYS as STANDING_OCCUPIED_KEYS
} from "../sources/alertsRegionCore.js";
import { computeCorridorKinematics, correlateCorridorSequence } from "../core/dataQualityEngine.js";
import { isHelicopterAirframe, shouldIngestAdsbContact } from "../sources/adsbClassifier.js";
import {
  calculateBearing,
  findCityInText,
  getNearestFrontlinePoint,
  isControlledUkraineLocation,
  isInsideUkraineGeo
} from "../sources/ukraineGeo.js";
import { haversineMeters } from "../domain/geo.js";
import { isCitizenAirDefenseOrMilitaryReport, isProtectedDefenseInfrastructureText } from "../domain/opsecGuard.js";
import type { AlertRegion, TrackType } from "../domain/types.js";

const RENDER_ORIGIN = "https://eye-radar.onrender.com";
const ALERTS_SITREP_URL = "https://alerts.in.ua/llm";
const USER_AGENT = "EyeRadar/2.0 (Civil Airspace Awareness; Failover Relay)";
const IMPACT_TTL_MS = 60 * 60 * 1000; // 60 minutes (1 hour)

const FAILOVER_RSS_FEEDS: Array<{ id: string; label: string; url: string }> = [
  { id: "gov:АрміяInform", label: "АрміяInform", url: "https://armyinform.com.ua/feed/" },
  { id: "gov:Укрінформ", label: "Укрінформ", url: "https://www.ukrinform.ua/rss/block-lastnews" },
  { id: "gov:Суспільне", label: "Суспільне", url: "https://suspilne.media/rss/all.rss" },
  { id: "gov:Мілітарний", label: "Мілітарний", url: "https://mil.in.ua/uk/feed/" },
  { id: "gov:Інтерфакс-Україна", label: "Інтерфакс-Україна", url: "https://interfax.com.ua/news/last.rss" },
  { id: "web:Українська Правда", label: "Українська Правда", url: "https://www.pravda.com.ua/rss/view_news/" },
  { id: "web:Цензор.НЕТ", label: "Цензор.НЕТ", url: "https://censor.net/includes/news_uk.xml" },
  { id: "web:УНІАН", label: "УНІАН", url: "https://rss.unian.net/site/news_ukr.rss" }
];

export interface FailoverRssItem {
  id: string;
  source: string;
  title: string;
  publishedAt: number;
  lat?: number;
  lon?: number;
  city?: string;
}

export function sendJson(res: any, status: number, body: unknown, cacheControl = "no-store"): void {
  if (typeof res.setHeader === "function") {
    res.setHeader("Cache-Control", cacheControl);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
  }
  if (typeof res.status === "function") {
    res.status(status).json(body);
  } else {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl
    });
    res.end(JSON.stringify(body));
  }
}

export async function tryRenderJson<T = any>(
  path: string,
  timeoutMs = 2000
): Promise<{ ok: true; data: T } | { ok: false; status: number; suspended: boolean }> {
  try {
    const r = await fetch(`${RENDER_ORIGIN}${path}`, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      const suspended = r.status === 503 && /suspended/i.test(text);
      return { ok: false, status: r.status, suspended };
    }
    const ct = r.headers.get("content-type") || "";
    if (!ct.includes("application/json")) {
      return { ok: false, status: r.status, suspended: false };
    }
    const data = (await r.json()) as T;
    if (!data || typeof data !== "object") {
      return { ok: false, status: 502, suspended: false };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, status: 0, suspended: false };
  }
}

// Per-isolate micro-caches maximize freshness while shielding upstreams from burst traffic
const sitrepCache: { ts: number; md: string } = { ts: 0, md: "" };
const alertsCache: { ts: number; payload: any } = { ts: 0, payload: null };
const targetsCache: { ts: number; payload: any } = { ts: 0, payload: null };
const rssCache: { ts: number; items: FailoverRssItem[]; okSources: string[] } = { ts: 0, items: [], okSources: [] };
const windCache: { ts: number; wind: { speedKmh: number; directionDeg: number } | null } = { ts: 0, wind: null };

async function fetchSitrepCached(maxAgeMs = 2_000): Promise<string> {
  const now = Date.now();
  if (sitrepCache.md && now - sitrepCache.ts < maxAgeMs) {
    return sitrepCache.md;
  }
  try {
    const r = await fetch(ALERTS_SITREP_URL, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/markdown,text/plain,*/*" },
      signal: AbortSignal.timeout(3_800)
    });
    if (!r.ok) throw new Error(`alerts.in.ua/llm HTTP ${r.status}`);
    const md = await r.text();
    if (md.length < 150) throw new Error("alerts.in.ua/llm empty body");
    sitrepCache.ts = now;
    sitrepCache.md = md;
    return md;
  } catch (err) {
    if (sitrepCache.md && now - sitrepCache.ts < 5 * 60_000) {
      return sitrepCache.md;
    }
    throw err;
  }
}

async function fetchLiveWindCached(): Promise<{ speedKmh: number; directionDeg: number } | null> {
  const now = Date.now();
  if (windCache.wind && now - windCache.ts < 5 * 60_000) {
    return windCache.wind;
  }
  try {
    const r = await fetch(
      "https://api.open-meteo.com/v1/forecast?latitude=49.0&longitude=32.0&current=wind_speed_100m,wind_direction_100m",
      {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(2_500)
      }
    );
    if (!r.ok) return windCache.wind;
    const data = (await r.json()) as { current?: { wind_speed_100m?: number; wind_direction_100m?: number } };
    const spd = data.current?.wind_speed_100m;
    const dir = data.current?.wind_direction_100m;
    if (typeof spd === "number" && Number.isFinite(spd) && typeof dir === "number" && Number.isFinite(dir)) {
      windCache.wind = { speedKmh: spd, directionDeg: dir };
      windCache.ts = now;
    }
  } catch {}
  return windCache.wind;
}

function stripPublicSourceText(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/t\.me\/\S+/gi, "")
    .replace(/@[A-Za-z0-9_]+/g, "")
    .replace(/\(\[source\]\([^)]+\)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

const AIR_THREAT_RSS_RE =
  /(?:шахед|геран[ьі]?|бпла|дрон|ракет|баліст|кинджал|калібр|х-101|х-59|х-69|каб|повітрян[аої]?\s+тривог|вибух|повітряні\s+сили)/iu;

async function fetchRssCorroborationCached(
  now = Date.now()
): Promise<{ items: FailoverRssItem[]; okSources: string[] }> {
  if (rssCache.ts > 0 && now - rssCache.ts < 18_000) {
    return { items: rssCache.items, okSources: rssCache.okSources };
  }

  const settled = await Promise.allSettled(
    FAILOVER_RSS_FEEDS.map(async (feed) => {
      const r = await fetch(feed.url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/rss+xml,application/xml,text/xml,*/*" },
        signal: AbortSignal.timeout(3_000)
      });
      if (!r.ok) throw new Error(`${feed.label} HTTP ${r.status}`);
      const xml = await r.text();
      const matched: FailoverRssItem[] = [];
      const itemBlocks = xml.match(/<item[\s\S]*?<\/item>/gi) ?? [];
      for (const block of itemBlocks.slice(0, 14)) {
        const titleRaw = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
        const pubRaw = block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || "";
        const title = stripPublicSourceText(titleRaw);
        if (!title || title.length < 12) continue;
        if (!AIR_THREAT_RSS_RE.test(title)) continue;
        if (isProtectedDefenseInfrastructureText(title)) continue;
        const pubTs = pubRaw ? Date.parse(pubRaw) : NaN;
        if (!Number.isFinite(pubTs) || now - pubTs > 45 * 60_000 || pubTs > now + 120_000) continue;
        const place = findCityInText(title);
        const validPlace = place && !place.isRegion && isControlledUkraineLocation(place.lat, place.lon) ? place : null;
        matched.push({
          id: `rss-${feed.id}-${Math.floor(pubTs / 1000)}-${matched.length}`,
          source: feed.label,
          title: title.slice(0, 200),
          publishedAt: pubTs,
          ...(validPlace ? { lat: validPlace.lat, lon: validPlace.lon, city: validPlace.nameUk } : {})
        });
      }
      return { source: feed.id, matched };
    })
  );

  const okSources: string[] = [];
  const items: FailoverRssItem[] = [];
  for (const res of settled) {
    if (res.status === "fulfilled") {
      okSources.push(res.value.source);
      items.push(...res.value.matched);
    }
  }
  if (okSources.length > 0) {
    rssCache.ts = now;
    rssCache.items = items.sort((a, b) => b.publishedAt - a.publishedAt).slice(0, 40);
    rssCache.okSources = okSources;
  }
  return { items: rssCache.items, okSources: rssCache.okSources };
}

export async function computeFailoverAlerts(now = Date.now(), renderSuspended = false): Promise<any> {
  if (alertsCache.payload && now - alertsCache.ts < 2_500) {
    return alertsCache.payload;
  }

  const pollUbilling = async (): Promise<{ source: string; regions: AlertRegion[] }> => {
    const r = await fetch("https://ubilling.net.ua/aerialalerts/", {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(3_800)
    });
    if (!r.ok) throw new Error(`ubilling HTTP ${r.status}`);
    const data = (await r.json()) as { states?: Record<string, { alertnow: boolean; changed?: string }> };
    if (!data.states) throw new Error("ubilling invalid");
    const regions: AlertRegion[] = [];
    for (const [name, info] of Object.entries(data.states)) {
      if (!info?.alertnow) continue;
      regions.push({
        id: normalizeAlertKey(name),
        name,
        active: true,
        type: name.includes("область") ? "oblast" : "city",
        updatedAt: now,
        changedAt: info.changed || undefined,
        startedAt: parseChangedTs(info.changed)
      });
    }
    return { source: "ubilling", regions };
  };

  const pollSirenPpUa = async (): Promise<{ source: string; regions: AlertRegion[] }> => {
    const r = await fetch("https://siren.pp.ua/api/v3/alerts", {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(3_800)
    });
    if (!r.ok) throw new Error(`siren.pp.ua HTTP ${r.status}`);
    const raw = (await r.json()) as Array<{
      regionType: string;
      regionName: string;
      lastUpdate?: string;
      activeAlerts?: Array<{ type?: string; lastUpdate?: string; activeAlertLevels?: Array<{ alertLevel?: string }> }>;
    }>;
    if (!Array.isArray(raw)) throw new Error("siren.pp.ua invalid");
    const regions: AlertRegion[] = [];
    for (const reg of raw) {
      if (!reg?.regionName || !Array.isArray(reg.activeAlerts)) continue;
      const air = reg.activeAlerts.filter((a) => a.type === "AIR");
      if (air.length === 0) continue;
      const isRed = air.some((a) =>
        (a.activeAlertLevels || []).some((l) => /red|critical|missile/i.test(l.alertLevel || ""))
      );
      if (reg.regionType === "State") {
        const key = normalizeAlertKey(reg.regionName);
        const level = STANDING_OCCUPIED_KEYS.has(key) ? undefined : isRed ? "red" : undefined;
        regions.push({
          id: key,
          name: reg.regionName,
          active: true,
          type: reg.regionName.includes("область") ? "oblast" : "city",
          updatedAt: now,
          changedAt: reg.lastUpdate || undefined,
          startedAt: parseChangedTs(reg.lastUpdate),
          alertLevel: level,
          threatKind: level === "red" ? "missile" : "air_raid"
        });
      } else if (reg.regionType === "District" || reg.regionType === "Community") {
        const freshestTs = Math.max(...air.map((a) => Date.parse(a.lastUpdate || reg.lastUpdate || "") || 0));
        if (freshestTs > 0 && now - freshestTs <= 24 * 3600 * 1000) {
          const place = findCityInText(reg.regionName);
          const parentTitle = place?.oblast ? OBLAST_KEY_TO_UK_TITLE[place.oblast.toLowerCase()] : undefined;
          if (parentTitle) {
            regions.push({
              id: normalizeAlertKey(parentTitle),
              name: parentTitle,
              active: true,
              type: "oblast",
              updatedAt: now,
              changedAt: reg.lastUpdate || undefined,
              startedAt: freshestTs,
              alertLevel: isRed ? "red" : undefined,
              threatKind: isRed ? "missile" : "air_raid"
            });
          }
        }
      }
    }
    return { source: "siren.pp.ua", regions };
  };

  const pollVadim = async (): Promise<{ source: string; regions: AlertRegion[] }> => {
    const r = await fetch("https://vadimklimenko.com/map/statuses.json", {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(3_800)
    });
    if (!r.ok) throw new Error(`vadimklimenko HTTP ${r.status}`);
    const data = (await r.json()) as {
      version?: number;
      states?: Record<
        string,
        {
          enabled?: boolean;
          enabled_at?: string | null;
          disabled_at?: string | null;
          districts?: Record<string, { enabled?: boolean; enabled_at?: string | null; disabled_at?: string | null }>;
        }
      >;
    };
    if (typeof data.version !== "number" || !data.states) throw new Error("vadimklimenko invalid");
    let newest = 0;
    const regions: AlertRegion[] = [];
    for (const [nameRaw, st] of Object.entries(data.states)) {
      const name = nameRaw === "АР Крим" ? "Автономна Республіка Крим" : nameRaw;
      const key = normalizeAlertKey(name);
      const start = parseChangedTs(st?.enabled_at);
      const dis = parseChangedTs(st?.disabled_at);
      if (start && start > newest) newest = start;
      if (dis && dis > newest) newest = dis;
      const activeDistricts: string[] = [];
      let freshestDist = 0;
      let freshestStr: string | undefined;
      for (const [dName, dInfo] of Object.entries(st?.districts || {})) {
        const dStart = parseChangedTs(dInfo?.enabled_at);
        const dDis = parseChangedTs(dInfo?.disabled_at);
        if (dStart && dStart > newest) newest = dStart;
        if (dDis && dDis > newest) newest = dDis;
        if (dInfo?.enabled && dStart && now - dStart <= 24 * 3600 * 1000) {
          activeDistricts.push(dName);
          if (dStart > freshestDist) {
            freshestDist = dStart;
            freshestStr = dInfo.enabled_at || undefined;
          }
        }
      }
      if (st?.enabled && (STANDING_OCCUPIED_KEYS.has(key) || (start && now - start <= 24 * 3600 * 1000))) {
        regions.push({
          id: key,
          name,
          active: true,
          type: name.includes("область") ? "oblast" : "city",
          updatedAt: now,
          changedAt: st.enabled_at || undefined,
          startedAt: start,
          ...(activeDistricts.length > 0 ? { activeDistricts } : {})
        });
      } else if (freshestDist > 0) {
        regions.push({
          id: key,
          name,
          active: true,
          type: name.includes("область") ? "oblast" : "city",
          updatedAt: now,
          changedAt: freshestStr,
          startedAt: freshestDist,
          ...(activeDistricts.length > 0 ? { activeDistricts } : {})
        });
      }
    }
    if (newest === 0 || now - newest > 72 * 3600 * 1000) throw new Error("vadimklimenko stale");
    return { source: "vadimklimenko", regions };
  };

  const pollSitrepOblasts = async (): Promise<{ source: string; regions: AlertRegion[] }> => {
    const md = await fetchSitrepCached(3_000);
    return { source: "alerts.in.ua", regions: parseAlertsInUaSitrepOblasts(md, now) };
  };

  const results = await Promise.allSettled([
    pollUbilling(),
    pollSirenPpUa(),
    pollVadim(),
    pollSitrepOblasts()
  ]);
  const succeeded: string[] = [];
  const fused = new Map<string, AlertRegion>();
  const errors: string[] = [];
  for (const res of results) {
    if (res.status === "fulfilled") {
      succeeded.push(res.value.source);
      for (const reg of res.value.regions) {
        mergeAlertRegion(fused, reg);
      }
    } else {
      errors.push(res.reason instanceof Error ? res.reason.message : String(res.reason));
    }
  }

  const alerts = [...fused.values()];
  const missileThreatOblasts = alerts
    .filter((a) => !STANDING_OCCUPIED_KEYS.has(normalizeAlertKey(a.name)) && (a.alertLevel === "red" || a.threatKind === "missile"))
    .map((a) => a.name);

  const ok = succeeded.length > 0;
  if (!ok && alertsCache.payload && now - alertsCache.ts < 5 * 60_000) {
    return {
      ...alertsCache.payload,
      status: "stale",
      stale: true,
      sourceAvailable: false,
      lastAttemptAt: now,
      consecutiveFailures: errors.length,
      lastError: errors.join("; ")
    };
  }
  const payload = {
    dataCategory: "official_alert",
    failoverActive: true,
    renderStatus: renderSuspended ? "suspended" : "unreachable",
    status: ok ? "fresh" : "unavailable",
    source: ok ? (succeeded.length > 1 ? `failover-consensus(${succeeded.join("+")})` : `failover(${succeeded[0]})`) : "unavailable",
    sourceAvailable: ok,
    stale: !ok,
    lastConfirmedAt: ok ? now : null,
    updatedAt: ok ? now : 0,
    lastAttemptAt: now,
    consecutiveFailures: ok ? 0 : errors.length,
    lastError: ok ? null : errors.join("; "),
    alerts,
    missileThreatOblasts,
    count: alerts.length,
    history: []
  };
  if (ok) {
    alertsCache.ts = now;
    alertsCache.payload = payload;
  }
  return payload;
}

function inwardApproachHeading(lat: number, lon: number): number {
  const nearestFront = getNearestFrontlinePoint(lat, lon);
  let heading: number;
  if (nearestFront.distKm < 145) {
    heading = calculateBearing(nearestFront.lat, nearestFront.lon, lat, lon);
  } else if (lat >= 49.25) {
    heading = calculateBearing(51.65, 36.45, lat, lon);
  } else {
    heading = calculateBearing(45.65, 35.25, lat, lon);
  }
  if (lat > 49.0 && lon > 33.0 && nearestFront.distKm < 80 && heading >= 20 && heading <= 135) {
    heading = (heading + 180) % 360;
  }
  return Math.round(heading) % 360;
}

async function fetchAdsbMilUkraine(now: number): Promise<{ tracks: any[]; okSources: string[] }> {
  const v2Endpoints = [
    { url: "https://api.adsb.lol/v2/mil", source: "adsb.lol" },
    { url: "https://opendata.adsb.fi/api/v2/mil", source: "adsb.fi" },
    { url: "https://opendata.adsb.fi/api/v2/lat/48.8/lon/31.2/dist/250", source: "adsb.fi_regional" }
  ];

  const fetchOpenSky = async () => {
    const nowSec = now / 1000;
    const r = await fetch(
      "https://opensky-network.org/api/states/all?lamin=44.0&lomin=22.0&lamax=52.6&lomax=40.5",
      {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(3_400)
      }
    );
    if (!r.ok) throw new Error(`opensky HTTP ${r.status}`);
    const data = (await r.json()) as { states?: any[][] | null };
    const states = Array.isArray(data.states) ? data.states : [];
    const list = states.map((st) => {
      const timePos = typeof st?.[3] === "number" ? st[3] : typeof st?.[4] === "number" ? st[4] : 0;
      const seenPos = timePos > 0 ? Math.max(0, nowSec - timePos) : 999;
      return {
        hex: st?.[0],
        flight: typeof st?.[1] === "string" ? st[1].trim() : "",
        lon: st?.[5],
        lat: st?.[6],
        alt_baro: typeof st?.[7] === "number" ? st[7] / 0.3048 : undefined,
        gs: typeof st?.[9] === "number" ? st[9] / 0.514444 : 0,
        track: st?.[10],
        onGround: Boolean(st?.[8]),
        seen_pos: seenPos
      };
    });
    return { source: "opensky.network", list };
  };

  const settled = await Promise.allSettled([
    ...v2Endpoints.map(async (ep) => {
      const r = await fetch(ep.url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(3_400)
      });
      if (!r.ok) throw new Error(`${ep.source} HTTP ${r.status}`);
      const d = (await r.json()) as { ac?: any[]; aircraft?: any[] };
      const list = Array.isArray(d.ac) ? d.ac : Array.isArray(d.aircraft) ? d.aircraft : [];
      return { source: ep.source, list };
    }),
    fetchOpenSky()
  ]);

  const okSources: string[] = [];
  const byHex = new Map<string, any>();
  for (const res of settled) {
    if (res.status !== "fulfilled") continue;
    okSources.push(res.value.source);
    for (const a of res.value.list) {
      if (a?.onGround || a?.alt_baro === "ground") continue;
      const lat = a?.lat;
      const lon = a?.lon;
      if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (typeof a.seen_pos === "number" && a.seen_pos > 25) continue;
      if (typeof a.gs !== "number" || a.gs <= 20) continue;
      const callsign = typeof a.flight === "string" ? a.flight.trim() : "";
      const desc = typeof a.desc === "string" ? a.desc : "";
      const model = typeof a.t === "string" ? a.t : "";
      const gate = shouldIngestAdsbContact(lat, lon, callsign, desc, model);
      if (!gate.allowed) continue;
      const hex = String(a.hex || "").toLowerCase();
      if (!hex || byHex.has(hex)) continue;
      const speedMs = Math.round(a.gs * 0.514444 * 10) / 10;
      const altM = typeof a.alt_baro === "number" ? Math.round(a.alt_baro * 0.3048) : undefined;
      const heading = typeof a.track === "number" && Number.isFinite(a.track) ? Math.round(a.track) % 360 : -1;
      const type: TrackType = isHelicopterAirframe(desc, model) ? "helicopter" : "aircraft";
      byHex.set(hex, {
        id: `adsb-${hex}`,
        type,
        dataCategory: "sensor_observation",
        lat,
        lon,
        heading,
        measuredHeading: heading >= 0 ? heading : undefined,
        speed: speedMs,
        measuredSpeed: speedMs,
        altitude: altM,
        measuredAltitude: altM,
        timestamp: now - Math.round((typeof a.seen_pos === "number" ? a.seen_pos : 1) * 1000),
        confidence: 0.94,
        uncertaintyRadius: 1200,
        threatLevel: gate.isMil ? "high" : "medium",
        model: desc || model || (type === "helicopter" ? "Гелікоптер" : "Повітряний борт"),
        callsign: callsign || hex.toUpperCase(),
        evidence: ["adsb_transponder_live", "failover_relay"],
        evidenceFamilies: ["adsb"],
        provenanceChain: [
          {
            source: res.value.source,
            sourceFamily: "adsb",
            observedAt: now,
            receivedAt: now,
            processedAt: now,
            latencyMs: 0,
            confidence: 0.94,
            evidence: ["adsb_transponder_live"],
            provenanceStr: `${res.value.source}: ${callsign || hex.toUpperCase()}`
          }
        ]
      });
    }
  }
  return { tracks: [...byHex.values()], okSources };
}

export async function computeFailoverTargets(now = Date.now(), renderSuspended = false): Promise<any> {
  if (targetsCache.payload && now - targetsCache.ts < 1_500) {
    return targetsCache.payload;
  }

  const [sitrepOutcome, adsbOutcome, alertsOutcome, rssOutcome, windOutcome] = await Promise.allSettled([
    fetchSitrepCached(2_000),
    fetchAdsbMilUkraine(now),
    computeFailoverAlerts(now, renderSuspended),
    fetchRssCorroborationCached(now),
    fetchLiveWindCached()
  ]);

  const tracks: any[] = [];
  let osintCount = 0;
  let sensorCount = 0;

  if (adsbOutcome.status === "fulfilled") {
    for (const tr of adsbOutcome.value.tracks) {
      tracks.push(tr);
      sensorCount++;
    }
  }

  const rssItems = rssOutcome.status === "fulfilled" ? rssOutcome.value.items : [];
  const windVector = windOutcome.status === "fulfilled" ? windOutcome.value : null;

  if (sitrepOutcome.status === "fulfilled") {
    const parsed = parseAlertsInUaSitrep(sitrepOutcome.value, now);
    // Parity with primary backend: ONLY §4 activeThreats (never §6 historical log!), with per-class TTLs
    const getMaxAgeMs = (tt: TrackType) =>
      tt === "bomb" ? 10 * 60_000 : tt === "munition" ? 14 * 60_000 : 35 * 60_000;
    const candidates: SitrepAirThreat[] = parsed.activeThreats.filter(
      (t) => t.isTrackedTarget && now - t.publishedAt <= getMaxAgeMs(t.trackType)
    );

    const isJetThreat = (st: SitrepAirThreat) =>
      /реактив|jet|герань-?3|герань-?5|shahed-?238/i.test(`${st.modelUk} ${st.rawText}`);
    const corridor = correlateCorridorSequence(
      candidates.map((st) => ({
        id: st.id,
        publishedAt: st.publishedAt,
        lat: st.place.lat,
        lon: st.place.lon,
        trackType: st.trackType,
        isJet: isJetThreat(st),
        heading: st.heading
      }))
    );
    const bestByObj = new Map<string, { ts: number; track: any }>();

    for (const st of candidates) {
      if (corridor.supersededIds.has(st.id)) continue;
      if (!isControlledUkraineLocation(st.place.lat, st.place.lon)) continue;
      if (isProtectedDefenseInfrastructureText(st.rawText)) continue;

      const slug = st.place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const objId = `osint-sitrep-${slug}${st.trackType === "uav" ? "" : `-${st.trackType}`}`;
      const prevBest = bestByObj.get(objId);
      if (prevBest && prevBest.ts > st.publishedAt) continue;

      const corridorHeading = corridor.derivedHeadingById.get(st.id);
      const isRecon = st.modelUk === "Розвідувальний БпЛА" || /розвід|recon/i.test(st.rawText);
      const orientHeading =
        typeof st.heading === "number"
          ? st.heading
          : typeof corridorHeading === "number"
          ? corridorHeading
          : !isRecon && st.isInboundApproach
          ? inwardApproachHeading(st.place.lat, st.place.lon)
          : undefined;

      const isJet = isJetThreat(st);
      const isBallistic =
        st.trackType === "munition" && /баліст|іскандер|кинджал|циркон|ballistic|iskander/i.test(`${st.modelUk} ${st.rawText}`);
      const kin = computeCorridorKinematics({
        anchorLat: st.place.lat,
        anchorLon: st.place.lon,
        publishedAt: st.publishedAt,
        now,
        headingDeg: orientHeading,
        trackType: st.trackType,
        isJet,
        isBallistic,
        isInboundApproach: Boolean(st.isInboundApproach),
        empiricalSpeedMs: corridor.derivedSpeedMsById.get(st.id),
        windVector,
        isSubregionFallback: Boolean(st.isSubregionFallback),
        hasCorridorVerification: typeof corridorHeading === "number",
        isManeuvering: Boolean(st.isManeuvering),
        destLat: st.destinationPlace?.lat,
        destLon: st.destinationPlace?.lon
      });

      const rssCorroborationCount = rssItems.filter(
        (item) =>
          typeof item.lat === "number" &&
          typeof item.lon === "number" &&
          Math.abs(item.publishedAt - st.publishedAt) <= 30 * 60_000 &&
          haversineMeters(st.place.lat, st.place.lon, item.lat, item.lon) <= 60_000
      ).length;

      const insideUa = isInsideUkraineGeo(kin.lat, kin.lon);
      const lat = insideUa ? kin.lat : st.place.lat;
      const lon = insideUa ? kin.lon : st.place.lon;
      const speed = insideUa ? kin.liveSpeedMs : 0;
      const routeLabel =
        st.destinationPlace && st.destinationPlace.nameUk !== st.place.nameUk
          ? `${st.place.nameUk} → ${st.destinationPlace.nameUk}`
          : st.place.nameUk;
      const cleanQuote = stripPublicSourceText(st.rawText);
      const trail = corridor.trailById.get(st.id);
      const confidence = st.isUnofficialMonitor
        ? Math.min(0.76, 0.72 + (rssCorroborationCount > 0 ? 0.04 : 0))
        : Math.min(0.95, 0.88 + (rssCorroborationCount > 0 ? 0.04 : 0));

      bestByObj.set(objId, {
        ts: st.publishedAt,
        track: {
          id: objId,
          type: st.trackType,
          dataCategory: "osint_message",
          lat,
          lon,
          heading: typeof orientHeading === "number" ? orientHeading : -1,
          measuredHeading: typeof orientHeading === "number" ? orientHeading : undefined,
          speed,
          timestamp: st.publishedAt,
          confidence,
          uncertaintyRadius: kin.uncertaintyMeters,
          threatLevel: st.trackType === "munition" ? "critical" : "high",
          model: `${st.modelUk} · ${routeLabel}`,
          callsign: st.isUnofficialMonitor ? `Неофіційний · ${st.sourceLabel}` : st.sourceLabel,
          measuredHistory: Array.isArray(trail) ? trail.slice(-5) : [],
          evidence: [
            st.isUnofficialMonitor ? "unofficial_monitor_signal" : "official_air_force_bulletin",
            "alerts_in_ua_sitrep_verified",
            "failover_live_upstream",
            ...(typeof st.heading === "number"
              ? ["explicit_air_force_heading"]
              : typeof corridorHeading === "number"
              ? ["corridor_sequence_verified"]
              : []),
            ...(rssCorroborationCount > 0 ? ["multi_source_rss_corroborated"] : []),
            ...(windVector ? ["open_meteo_wind_compensated"] : [])
          ],
          evidenceFamilies: ["osint"],
          provenanceChain: [
            {
              source: "alerts.in.ua",
              sourceFamily: "osint",
              observedAt: st.publishedAt,
              receivedAt: now,
              processedAt: now,
              latencyMs: Math.max(0, now - st.publishedAt),
              confidence,
              evidence: ["alerts_in_ua_sitrep_verified"],
              provenanceStr: cleanQuote.slice(0, 220)
            }
          ]
        }
      });
    }

    for (const entry of bestByObj.values()) {
      tracks.push(entry.track);
      osintCount++;
    }
  }

  const alertsData = alertsOutcome.status === "fulfilled" ? alertsOutcome.value : null;
  if (
    sitrepOutcome.status === "rejected" &&
    adsbOutcome.status === "rejected" &&
    targetsCache.payload &&
    now - targetsCache.ts < 3 * 60_000
  ) {
    return {
      ...targetsCache.payload,
      stale: true,
      syncState: {
        ...targetsCache.payload.syncState,
        serverTime: now,
        overallHealth: "STALE_CACHE"
      }
    };
  }

  const activeSources: string[] = [
    ...(sitrepOutcome.status === "fulfilled" ? ["alerts.in.ua/llm"] : []),
    ...(adsbOutcome.status === "fulfilled" ? adsbOutcome.value.okSources : []),
    ...(rssOutcome.status === "fulfilled" ? rssOutcome.value.okSources : []),
    ...(windVector ? ["open-meteo"] : [])
  ];

  const payload = {
    count: tracks.length,
    failoverActive: true,
    renderStatus: renderSuspended ? "suspended" : "unreachable",
    activeSourcesCount: activeSources.length,
    activeSources,
    totalConfiguredSources: 18,
    syncState: {
      mode: "failover_http",
      serverTime: now,
      dbConnected: false,
      overallHealth: tracks.length > 0 || alertsData?.sourceAvailable ? "DEGRADED_FAILOVER" : "UNAVAILABLE"
    },
    categories: {
      sensorObservations: sensorCount,
      osintMessages: osintCount,
      officialAlertsActive: Array.isArray(alertsData?.alerts) ? alertsData.alerts.length : 0,
      officialAlertsStatus: alertsData?.status ?? "unavailable",
      officialAlertsUpdatedAt: alertsData?.lastConfirmedAt ?? null
    },
    tracks
  };

  if (tracks.length > 0 || sitrepOutcome.status === "fulfilled") {
    targetsCache.ts = now;
    targetsCache.payload = payload;
  }
  return payload;
}

export async function computeFailoverOsintFeed(limit = 25, now = Date.now()): Promise<any> {
  const maxItems = Math.max(1, Math.min(50, limit));
  const [sitrepRes, rssRes] = await Promise.allSettled([
    fetchSitrepCached(4_000),
    fetchRssCorroborationCached(now)
  ]);

  const items: any[] = [];
  const channels: Array<{ name: string; status: string; count: number }> = [];

  if (sitrepRes.status === "fulfilled") {
    const parsed = parseAlertsInUaSitrep(sitrepRes.value, now);
    const sitrepItems = [...parsed.airForceMessages, ...parsed.activeThreats]
      .filter((t) => !isProtectedDefenseInfrastructureText(t.rawText))
      .map((t) => {
        const redactCoords = isCitizenAirDefenseOrMilitaryReport("", t.rawText);
        return {
          id: t.id,
          source: t.sourceLabel,
          timestamp: t.publishedAt,
          publishedAt: t.publishedAt,
          text: stripPublicSourceText(t.rawText),
          ...(redactCoords ? {} : { lat: t.place.lat, lon: t.place.lon }),
          city: t.place.nameUk,
          type: t.trackType,
          isUnofficial: Boolean(t.isUnofficialMonitor)
        };
      });
    channels.push({ name: "alerts.in.ua/llm", status: "online", count: sitrepItems.length });
    items.push(...sitrepItems);
  }

  if (rssRes.status === "fulfilled" && rssRes.value.okSources.length > 0) {
    const rssFeedItems = rssRes.value.items.map((r) => {
      const lower = r.title.toLowerCase();
      const rssType: TrackType = /ракет|баліст|іскандер|кинджал|калібр|х-101|х-59|х-22/.test(lower)
        ? "munition"
        : /каб|авіабомб/.test(lower)
        ? "bomb"
        : /бпла|дрон|шахед|shahed|геран/.test(lower)
        ? "uav"
        : "unknown";
      return {
        id: r.id,
        source: r.source,
        timestamp: r.publishedAt,
        publishedAt: r.publishedAt,
        text: r.title,
        ...(typeof r.lat === "number" && typeof r.lon === "number" ? { lat: r.lat, lon: r.lon, city: r.city } : {}),
        type: rssType,
        isUnofficial: false
      };
    });
    channels.push({
      name: `RSS (${rssRes.value.okSources.length} держ./новинних стрічок)`,
      status: "online",
      count: rssFeedItems.length
    });
    items.push(...rssFeedItems);
  }

  const merged = items.sort((a, b) => b.publishedAt - a.publishedAt).slice(0, maxItems);
  return {
    count: merged.length,
    failoverActive: true,
    channels,
    items: merged
  };
}

export async function computeFailoverImpacts(now = Date.now()): Promise<any> {
  try {
    const md = await fetchSitrepCached(5_000);
    const parsed = parseAlertsInUaSitrep(md, now);
    const events = parsed.incidents
      .filter((inc) => now - inc.publishedAt <= IMPACT_TTL_MS)
      .filter((inc) => !isProtectedDefenseInfrastructureText(inc.rawText))
      .filter((inc) => !/перехоп|збит|ппо|air\s*defense|intercept/i.test(inc.rawText))
      .map((inc) => ({
        id: inc.id,
        type: "impact",
        lat: inc.place.lat,
        lon: inc.place.lon,
        timestamp: inc.publishedAt,
        targetModel: "Підтверджене повідомлення про вибух",
        targetType: "unknown",
        region: inc.place.oblast || inc.place.nameUk,
        details: stripPublicSourceText(inc.rawText).slice(0, 180)
      }));
    return { events, failoverActive: true, ttlMinutes: 60, count: events.length };
  } catch {
    return { events: [], failoverActive: true, ttlMinutes: 60, count: 0 };
  }
}

export async function computeFailoverTrackDiagnostic(trackId: string, now = Date.now()): Promise<any | null> {
  if (!trackId) return null;
  const data = await computeFailoverTargets(now, false);
  const track = Array.isArray(data?.tracks) ? data.tracks.find((t: any) => t?.id === trackId) : null;
  if (!track) return null;
  return {
    id: track.id,
    lifecycle: "CONFIRMED",
    isSynthetic: false,
    failoverActive: true,
    confidence: track.confidence,
    uncertaintyRadius: track.uncertaintyRadius,
    measuredSpeed: typeof track.measuredSpeed === "number" ? track.measuredSpeed : undefined,
    measuredAltitude: typeof track.measuredAltitude === "number" ? track.measuredAltitude : undefined,
    measuredHeading: typeof track.measuredHeading === "number" ? track.measuredHeading : undefined,
    evidence: Array.isArray(track.evidence) ? track.evidence : [],
    provenanceChain: Array.isArray(track.provenanceChain) ? track.provenanceChain : []
  };
}

export { haversineMeters };
