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
import {
  correlateCorridorSequence,
  fuseConsensusThreats,
  type ConsensusCandidate
} from "../core/dataQualityEngine.js";
import { fetchAllPublicThreatRelays } from "../sources/publicThreatRelays.js";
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
  { id: "web:УНІАН", label: "УНІАН", url: "https://rss.unian.net/site/news_ukr.rss" },
  { id: "web:Еспресо", label: "Еспресо", url: "https://espreso.tv/rss" },
  { id: "web:24 Канал", label: "24 Канал", url: "https://24tv.ua/rss/all.xml" },
  { id: "web:LIGA.net", label: "LIGA.net", url: "https://news.liga.net/ua/all/rss.xml" },
  { id: "web:NV.ua", label: "NV.ua", url: "https://nv.ua/ukr/rss/all.xml" },
  { id: "web:РБК-Україна", label: "РБК-Україна", url: "https://www.rbc.ua/static/rss/ukrnet.strong.ukr.rss.xml" },
  { id: "web:ТСН", label: "ТСН", url: "https://tsn.ua/rss/full.rss" },
  { id: "web:Радіо Свобода", label: "Радіо Свобода", url: "https://www.radiosvoboda.org/api/zrqiteuuir" },
  { id: "web:LB.ua", label: "LB.ua", url: "https://lb.ua/rss/ukr/news.xml" },
  { id: "web:Главком", label: "Главком", url: "https://glavcom.ua/xml/rss.xml" },
  { id: "web:ZAXID.NET", label: "ZAXID.NET", url: "https://zaxid.net/rss/all.xml" },
  { id: "web:Дзеркало тижня", label: "Дзеркало тижня", url: "https://zn.ua/ukr/rss/full.rss" },
  { id: "web:Фокус Україна", label: "Фокус Україна", url: "https://focus.ua/uk/modules/rss.php" },
  { id: "web:Накипіло", label: "Накипіло (Харків)", url: "https://nakypilo.ua/feed/" }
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

let renderBackoffUntil = 0;
let lastRenderSuspended = false;

export async function tryRenderJson<T = any>(
  path: string,
  timeoutMs = 1_500
): Promise<{ ok: true; data: T } | { ok: false; status: number; suspended: boolean }> {
  const now = Date.now();
  if (now < renderBackoffUntil) {
    return { ok: false, status: lastRenderSuspended ? 503 : 0, suspended: lastRenderSuspended };
  }
  try {
    const r = await fetch(`${RENDER_ORIGIN}${path}`, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      const suspended = r.status === 503 && /suspended/i.test(text);
      if (suspended) {
        lastRenderSuspended = true;
        renderBackoffUntil = now + 30_000; // Skip suspended origin for 30s (auto-probes recovery after!)
      } else if (r.status >= 500) {
        lastRenderSuspended = false;
        renderBackoffUntil = now + 10_000;
      }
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
    renderBackoffUntil = 0;
    lastRenderSuspended = false;
    return { ok: true, data };
  } catch {
    lastRenderSuspended = false;
    renderBackoffUntil = now + 10_000;
    return { ok: false, status: 0, suspended: false };
  }
}

// Per-isolate micro-caches + singleflight coalescing maximize free-tier freshness while shielding upstreams
const sitrepCache: { ts: number; md: string } = { ts: 0, md: "" };
const alertsCache: { ts: number; payload: any } = { ts: 0, payload: null };
const targetsCache: { ts: number; payload: any } = { ts: 0, payload: null };
const rssCache: { ts: number; items: FailoverRssItem[]; okSources: string[] } = { ts: 0, items: [], okSources: [] };
const windCache: { ts: number; wind: { speedKmh: number; directionDeg: number } | null } = { ts: 0, wind: null };
let sitrepInFlight: Promise<string> | null = null;
let alertsInFlight: Promise<any> | null = null;
let rssInFlight: Promise<{ items: FailoverRssItem[]; okSources: string[] }> | null = null;
let windInFlight: Promise<{ speedKmh: number; directionDeg: number } | null> | null = null;
let targetsInFlight: Promise<any> | null = null;

async function fetchSitrepCached(maxAgeMs = 2_000): Promise<string> {
  const now = Date.now();
  if (sitrepCache.md && now - sitrepCache.ts < maxAgeMs) {
    return sitrepCache.md;
  }
  if (sitrepInFlight) return sitrepInFlight;
  sitrepInFlight = (async () => {
    try {
      const r = await fetch(ALERTS_SITREP_URL, {
        headers: { "User-Agent": USER_AGENT, Accept: "text/markdown,text/plain,*/*" },
        signal: AbortSignal.timeout(3_500)
      });
      if (!r.ok) throw new Error(`alerts.in.ua/llm HTTP ${r.status}`);
      const md = await r.text();
      const looksValidSitrep =
        md.length >= 200 &&
        (md.includes("## 4. THREAT ACTIVITY") || md.includes("CURRENT WARNING STATUS"));
      if (!looksValidSitrep) throw new Error("alerts.in.ua/llm invalid or challenge HTML payload");
      sitrepCache.ts = Date.now();
      sitrepCache.md = md;
      return md;
    } catch (err) {
      if (sitrepCache.md && Date.now() - sitrepCache.ts < 5 * 60_000) {
        return sitrepCache.md;
      }
      throw err;
    } finally {
      sitrepInFlight = null;
    }
  })();
  return sitrepInFlight;
}

async function fetchLiveWindCached(): Promise<{ speedKmh: number; directionDeg: number } | null> {
  const now = Date.now();
  if (windCache.wind && now - windCache.ts < 5 * 60_000) {
    return windCache.wind;
  }
  if (windInFlight) return windCache.wind ?? windInFlight;
  windInFlight = (async () => {
    try {
      const r = await fetch(
        "https://api.open-meteo.com/v1/forecast?latitude=49.0&longitude=32.0&current=wind_speed_100m,wind_direction_100m",
        {
          headers: { "User-Agent": USER_AGENT },
          signal: AbortSignal.timeout(2_000)
        }
      );
      if (!r.ok) return windCache.wind;
      const data = (await r.json()) as { current?: { wind_speed_100m?: number; wind_direction_100m?: number } };
      const spd = data.current?.wind_speed_100m;
      const dir = data.current?.wind_direction_100m;
      if (typeof spd === "number" && Number.isFinite(spd) && typeof dir === "number" && Number.isFinite(dir)) {
        windCache.wind = { speedKmh: spd, directionDeg: dir };
        windCache.ts = Date.now();
      }
    } catch {}
    finally {
      windInFlight = null;
    }
    return windCache.wind;
  })();
  // Non-blocking SWR once warm so wind never stalls /api/targets
  if (windCache.wind) return windCache.wind;
  return windInFlight;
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
  now = Date.now(),
  nonBlockingIfWarm = false
): Promise<{ items: FailoverRssItem[]; okSources: string[] }> {
  if (rssCache.ts > 0 && now - rssCache.ts < 12_000) {
    return { items: rssCache.items, okSources: rssCache.okSources };
  }
  const hasWarmCache = rssCache.okSources.length > 0;
  if (!rssInFlight) {
    rssInFlight = (async () => {
      try {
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
          rssCache.ts = Date.now();
          rssCache.items = items.sort((a, b) => b.publishedAt - a.publishedAt).slice(0, 40);
          rssCache.okSources = okSources;
        } else {
          // Failure backoff: avoid re-hammering all 21 RSS feeds immediately on every request during an outage
          rssCache.ts = Date.now() - 10_000;
        }
        return { items: rssCache.items, okSources: rssCache.okSources };
      } finally {
        rssInFlight = null;
      }
    })();
  }
  if (nonBlockingIfWarm) {
    if (hasWarmCache) {
      return { items: rssCache.items, okSources: rssCache.okSources };
    }
    // Cold start: wait at most 900ms so /api/targets returns fast even while 21 RSS feeds warm up
    return Promise.race([
      rssInFlight,
      new Promise<{ items: FailoverRssItem[]; okSources: string[] }>((resolve) =>
        setTimeout(() => resolve({ items: rssCache.items, okSources: rssCache.okSources }), 900)
      )
    ]);
  }
  return rssInFlight;
}

export async function computeFailoverAlerts(now = Date.now(), renderSuspended = false): Promise<any> {
  if (alertsCache.payload && now - alertsCache.ts < 1_500) {
    return alertsCache.payload;
  }
  if (alertsInFlight) {
    return alertsInFlight;
  }

  alertsInFlight = (async () => {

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

  const pollAlertsComUa = async (): Promise<{ source: string; regions: AlertRegion[] }> => {
    const r = await fetch("https://alerts.com.ua/api/states", {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(3_500)
    });
    if (!r.ok) throw new Error(`alerts.com.ua HTTP ${r.status}`);
    const data = (await r.json()) as {
      states?: Array<{ name?: string; alert?: boolean; changed?: string }>;
    };
    if (!Array.isArray(data.states)) throw new Error("alerts.com.ua invalid");
    const regions: AlertRegion[] = [];
    for (const st of data.states) {
      if (!st?.alert || !st.name) continue;
      const key = normalizeAlertKey(st.name);
      const changedTs = parseChangedTs(st.changed);
      if (!STANDING_OCCUPIED_KEYS.has(key) && (!changedTs || now - changedTs > 24 * 3600 * 1000)) continue;
      regions.push({
        id: key,
        name: st.name,
        active: true,
        type: st.name.includes("область") ? "oblast" : "city",
        updatedAt: now,
        changedAt: st.changed || undefined,
        startedAt: changedTs
      });
    }
    return { source: "alerts.com.ua", regions };
  };

  const pollUbillingKlimenko = async (): Promise<{ source: string; regions: AlertRegion[] }> => {
    const r = await fetch("https://ubilling.net.ua/aerialalerts/?source=klimenko&raw", {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(3_500)
    });
    if (!r.ok) throw new Error(`ubilling-klimenko HTTP ${r.status}`);
    const data = (await r.json()) as {
      raw?: Record<string, { enabled?: boolean; enabled_at?: string | null }>;
    };
    if (!data.raw || typeof data.raw !== "object") throw new Error("ubilling-klimenko invalid");
    const regions: AlertRegion[] = [];
    for (const [nameRaw, st] of Object.entries(data.raw)) {
      if (!st?.enabled) continue;
      const name = nameRaw === "АР Крим" ? "Автономна Республіка Крим" : nameRaw;
      const key = normalizeAlertKey(name);
      const start = parseChangedTs(st.enabled_at);
      if (!STANDING_OCCUPIED_KEYS.has(key) && (!start || now - start > 72 * 3600 * 1000)) continue;
      regions.push({
        id: key,
        name,
        active: true,
        type: name.includes("область") ? "oblast" : "city",
        updatedAt: now,
        changedAt: st.enabled_at || undefined,
        startedAt: start
      });
    }
    return { source: "ubilling-klimenko", regions };
  };

  const results = await Promise.allSettled([
    pollUbilling(),
    pollSirenPpUa(),
    pollVadim(),
    pollSitrepOblasts(),
    pollAlertsComUa(),
    pollUbillingKlimenko()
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
  })();
  try {
    return await alertsInFlight;
  } finally {
    alertsInFlight = null;
  }
}

const adsbCache: { ts: number; backoffUntil: number; tracks: any[]; okSources: string[] } = {
  ts: 0,
  backoffUntil: 0,
  tracks: [],
  okSources: []
};
let adsbInFlight: Promise<{ tracks: any[]; okSources: string[] }> | null = null;

async function fetchAdsbMilUkraine(now: number): Promise<{ tracks: any[]; okSources: string[] }> {
  if (now < adsbCache.backoffUntil) {
    return { tracks: adsbCache.tracks, okSources: adsbCache.okSources };
  }
  if (adsbCache.ts > 0 && now - adsbCache.ts < 6_000) {
    return { tracks: adsbCache.tracks, okSources: adsbCache.okSources };
  }
  if (adsbInFlight) return adsbInFlight;
  adsbInFlight = (async () => {
    try {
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
      const seenPos = typeof a.seen_pos === "number" && Number.isFinite(a.seen_pos) ? Math.max(0, a.seen_pos) : null;
      const seenAny = typeof a.seen === "number" && Number.isFinite(a.seen) ? Math.max(0, a.seen) : null;
      const posAgeSec = seenPos ?? seenAny;
      if (posAgeSec === null || posAgeSec > 25) continue;
      if (typeof a.gs !== "number" || !Number.isFinite(a.gs) || a.gs <= 20) continue;
      const callsign = typeof a.flight === "string" ? a.flight.trim() : "";
      const desc = typeof a.desc === "string" ? a.desc : "";
      const model = typeof a.t === "string" ? a.t : "";
      const gate = shouldIngestAdsbContact(lat, lon, callsign, desc, model);
      if (!gate.allowed) continue;
      const hex = String(a.hex || "").toLowerCase();
      if (!hex) continue;
      const contactTs = now - Math.round(posAgeSec * 1000);
      const existing = byHex.get(hex);
      if (existing && existing.timestamp >= contactTs) continue;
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
        timestamp: contactTs,
        confidence: 0.94,
        uncertaintyRadius: 1200,
        threatLevel: gate.isMil ? "high" : "medium",
        model: desc || model || (type === "helicopter" ? "Гелікоптер" : "Повітряний борт"),
        callsign: callsign || hex.toUpperCase(),
        sources: [res.value.source],
        evidence: ["adsb_transponder_live", "failover_relay"],
        evidenceFamilies: ["adsb"],
        provenanceChain: [
          {
            source: res.value.source,
            sourceFamily: "adsb",
            observedAt: contactTs,
            receivedAt: now,
            processedAt: now,
            latencyMs: Math.max(0, now - contactTs),
            confidence: 0.94,
            evidence: ["adsb_transponder_live"],
            provenanceStr: `${res.value.source}: ${callsign || hex.toUpperCase()}`
          }
        ]
      });
    }
  }
  const result = { tracks: [...byHex.values()], okSources };
  if (okSources.length > 0) {
    adsbCache.ts = Date.now();
    adsbCache.tracks = result.tracks;
    adsbCache.okSources = okSources;
  } else {
    adsbCache.backoffUntil = Date.now() + 20_000;
  }
  return result;
    } finally {
      adsbInFlight = null;
    }
  })();
  return adsbInFlight;
}

export async function computeFailoverTargets(now = Date.now(), renderSuspended = false): Promise<any> {
  if (targetsCache.payload && now - targetsCache.ts < 1_000) {
    return targetsCache.payload;
  }
  if (targetsInFlight) {
    return targetsInFlight;
  }

  targetsInFlight = (async () => {
  const [sitrepOutcome, relaysOutcome, adsbOutcome, alertsOutcome, rssOutcome, windOutcome] = await Promise.allSettled([
    fetchSitrepCached(1_500),
    fetchAllPublicThreatRelays(now),
    fetchAdsbMilUkraine(now),
    computeFailoverAlerts(now, renderSuspended),
    fetchRssCorroborationCached(now, true),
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

  // Gather ALL independent public threat observations for probabilistic consensus fusion
  const consensusCandidates: ConsensusCandidate[] = [];

  if (sitrepOutcome.status === "fulfilled") {
    const parsed = parseAlertsInUaSitrep(sitrepOutcome.value, now);
    const getMaxAgeMs = (tt: TrackType) =>
      tt === "bomb" ? 10 * 60_000 : tt === "munition" ? 14 * 60_000 : 25 * 60_000;
    const candidates: SitrepAirThreat[] = parsed.activeThreats.filter(
      (t) => t.isTrackedTarget && now - t.publishedAt <= getMaxAgeMs(t.trackType)
    );

    const isJetThreat = (st: SitrepAirThreat) =>
      /реактив|jet|геран[ьі]?\s*-?\s*[35](?!\d)|geran\s*-?\s*[35](?!\d)|shahed-?\s*238/i.test(`${st.modelUk} ${st.rawText}`);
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

    for (const st of candidates) {
      if (corridor.supersededIds.has(st.id)) continue;
      if (!isControlledUkraineLocation(st.place.lat, st.place.lon)) continue;
      if (isProtectedDefenseInfrastructureText(st.rawText)) continue;

      const corridorHeading = corridor.derivedHeadingById.get(st.id);
      const explicitHdg = typeof st.heading === "number" && Number.isFinite(st.heading) && st.heading >= 0;
      const routeLabel =
        st.destinationPlace && st.destinationPlace.nameUk !== st.place.nameUk
          ? `${st.place.nameUk} → ${st.destinationPlace.nameUk}`
          : st.place.nameUk;
      const trail = corridor.trailById.get(st.id);

      consensusCandidates.push({
        id: st.id,
        source: "alerts.in.ua",
        lineage: st.isUnofficialMonitor ? "relay:alerts.in.ua:unofficial" : "origin:air_force_ps_zsu",
        lat: st.place.lat,
        lon: st.place.lon,
        placeLabel: routeLabel,
        trackType: st.trackType,
        modelUk: st.modelUk,
        typeExplicit: st.modelUk !== "БпЛА" && st.modelUk !== "БпЛА (тип не уточнено)",
        heading: explicitHdg ? st.heading : typeof corridorHeading === "number" ? corridorHeading : undefined,
        headingExplicit: explicitHdg,
        uncertaintyMeters: st.isSubregionFallback ? 12_000 : 4_500,
        reliability: st.isUnofficialMonitor ? 0.72 : 0.84,
        publishedAt: st.publishedAt,
        quote: stripPublicSourceText(st.rawText),
        trail: Array.isArray(trail) && trail.length >= 2 ? trail : undefined
      });
    }
  }

  const relayOkSources: string[] = [];
  if (relaysOutcome.status === "fulfilled") {
    relayOkSources.push(...relaysOutcome.value.okSources);
    consensusCandidates.push(...relaysOutcome.value.candidates);
  }

  // Fuse all responding relays via inverse-variance weighting, circular-mean heading & Noisy-OR reliability.
  // Strictly ZERO fabricated speeds (speed: 0, measuredSpeed: undefined) and ZERO guessed frontline headings!
  const fusedThreats = fuseConsensusThreats(consensusCandidates, now);
  for (const ft of fusedThreats) {
    if (!isInsideUkraineGeo(ft.lat, ft.lon)) continue;
    const rssCorr = rssItems.filter(
      (item) =>
        typeof item.lat === "number" &&
        typeof item.lon === "number" &&
        Math.abs(item.publishedAt - ft.timestamp) <= 30 * 60_000 &&
        haversineMeters(ft.lat, ft.lon, item.lat, item.lon) <= 60_000
    ).length;
    const boostedConfidence = Math.min(0.95, Math.round((ft.confidence + (rssCorr > 0 ? 0.03 : 0)) * 100) / 100);
    const modelLabel = ft.placeLabel ? `${ft.modelUk} · ${ft.placeLabel}` : ft.modelUk;
    tracks.push({
      id: ft.id,
      type: ft.trackType,
      dataCategory: "osint_message",
      lat: ft.lat,
      lon: ft.lon,
      heading: ft.heading,
      measuredHeading: ft.hasExplicitHeading ? ft.heading : undefined,
      speed: 0,
      timestamp: ft.timestamp,
      confidence: boostedConfidence,
      uncertaintyRadius: ft.uncertaintyMeters,
      threatLevel: ft.trackType === "munition" ? "critical" : "high",
      model: modelLabel,
      callsign: ft.sources.length > 1 ? `Консенсус (${ft.sources.length}): ${ft.sources.join("+")}` : ft.sources[0],
      sources: ft.sources,
      measuredHistory: ft.trail.slice(-5),
      evidence: [
        "multi_source_probabilistic_consensus",
        `independent_sources:${ft.independentLineages.length}`,
        `heading_agreement:${ft.headingAgreement}`,
        ...(ft.spatialSpreadMeters > 0 ? [`spatial_spread_m:${ft.spatialSpreadMeters}`] : []),
        ...(ft.spatialOutliersDownweighted > 0 ? [`spatial_outliers_downweighted:${ft.spatialOutliersDownweighted}`] : []),
        ...(ft.conflictDetected ? ["heading_dominant_mode_conflict"] : []),
        ...(rssCorr > 0 ? ["multi_source_rss_corroborated"] : []),
        ...ft.sources.map((s) => `relay:${s}`)
      ],
      evidenceFamilies: ["osint"],
      provenanceChain: ft.provenance.map((p) => ({
        source: p.source,
        sourceFamily: "osint",
        observedAt: p.observedAt,
        receivedAt: now,
        processedAt: now,
        latencyMs: Math.max(0, now - p.observedAt),
        confidence: p.confidence,
        evidence: [`uncertainty_m:${p.uncertaintyMeters}`],
        provenanceStr: p.quote
      }))
    });
    osintCount++;
  }

  const alertsData = alertsOutcome.status === "fulfilled" ? alertsOutcome.value : null;
  if (
    sitrepOutcome.status === "rejected" &&
    relayOkSources.length === 0 &&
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
    ...relayOkSources,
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
    totalConfiguredSources: 1 + 3 + 4 + FAILOVER_RSS_FEEDS.length + 1,
    alertSourcesConfigured: 6,
    consensusEngine: "huber-irls+inverse-variance+circular-mean+noisy-or",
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
  })();
  try {
    return await targetsInFlight;
  } finally {
    targetsInFlight = null;
  }
}

export async function computeFailoverOsintFeed(limit = 25, now = Date.now()): Promise<any> {
  const maxItems = Math.max(1, Math.min(50, limit));
  const [sitrepRes, relaysRes, rssRes] = await Promise.allSettled([
    fetchSitrepCached(4_000),
    fetchAllPublicThreatRelays(now),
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

  if (relaysRes.status === "fulfilled" && relaysRes.value.okSources.length > 0) {
    const relayFeedItems = relaysRes.value.candidates
      .filter((c) => !isProtectedDefenseInfrastructureText(c.quote || ""))
      .map((c) => {
        const redactCoords = isCitizenAirDefenseOrMilitaryReport("", c.quote || "");
        return {
          id: `relay-feed-${c.id}`,
          source: c.source,
          timestamp: c.publishedAt,
          publishedAt: c.publishedAt,
          text: stripPublicSourceText(c.quote || `${c.modelUk}${c.placeLabel ? ` · ${c.placeLabel}` : ""}`).slice(0, 220),
          ...(redactCoords ? {} : { lat: c.lat, lon: c.lon }),
          ...(c.placeLabel ? { city: c.placeLabel } : {}),
          type: c.trackType,
          isUnofficial: true
        };
      });
    channels.push({
      name: `Структуровані реле (${relaysRes.value.okSources.join(", ")})`,
      status: "online",
      count: relayFeedItems.length
    });
    items.push(...relayFeedItems);
  }

  if (rssRes.status === "fulfilled" && rssRes.value.okSources.length > 0) {
    const rssFeedItems = rssRes.value.items.map((r) => {
      const lower = r.title.toLowerCase();
      const redactCoords = isCitizenAirDefenseOrMilitaryReport("", r.title);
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
        ...(!redactCoords && typeof r.lat === "number" && typeof r.lon === "number" ? { lat: r.lat, lon: r.lon, city: r.city } : {}),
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
      .filter((inc) => !isCitizenAirDefenseOrMilitaryReport("", inc.rawText))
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
  const cachedTracks =
    targetsCache.payload && now - targetsCache.ts < 12_000 && Array.isArray(targetsCache.payload.tracks)
      ? targetsCache.payload.tracks
      : null;
  const cachedMatch = cachedTracks ? cachedTracks.find((t: any) => t?.id === trackId) : null;
  const track = cachedMatch
    ? cachedMatch
    : await computeFailoverTargets(now, false).then((data) =>
        Array.isArray(data?.tracks) ? data.tracks.find((t: any) => t?.id === trackId) : null
      );
  if (!track) return null;
  const isSensor = track.dataCategory === "sensor_observation";
  const provenanceChain = Array.isArray(track.provenanceChain) ? track.provenanceChain : [];
  const evidence = Array.isArray(track.evidence) ? track.evidence : [];
  const observedTimes = provenanceChain
    .map((p: any) => (typeof p?.observedAt === "number" ? p.observedAt : NaN))
    .filter((n: number) => Number.isFinite(n) && n > 0);
  const firstSeen = observedTimes.length > 0 ? Math.min(...observedTimes) : track.timestamp;
  const lastMeasurementTime = typeof track.timestamp === "number" && Number.isFinite(track.timestamp) ? track.timestamp : now;
  const ageSec = Math.max(0, Math.round((now - lastMeasurementTime) / 1000));
  const measuredSpeedMs = typeof track.measuredSpeed === "number" && Number.isFinite(track.measuredSpeed) ? track.measuredSpeed : undefined;
  const measuredSpeedKmh = measuredSpeedMs !== undefined ? Math.round(measuredSpeedMs * 3.6) : null;
  const measuredAltM = typeof track.measuredAltitude === "number" && Number.isFinite(track.measuredAltitude) ? track.measuredAltitude : undefined;
  const measuredHeading = typeof track.measuredHeading === "number" && Number.isFinite(track.measuredHeading) && track.measuredHeading >= 0 ? track.measuredHeading : undefined;
  const estHeading = typeof track.heading === "number" && Number.isFinite(track.heading) ? track.heading : -1;
  const estSpeedMs = typeof track.speed === "number" && Number.isFinite(track.speed) ? track.speed : 0;
  const uncM = typeof track.uncertaintyRadius === "number" && Number.isFinite(track.uncertaintyRadius) ? track.uncertaintyRadius : undefined;

  return {
    id: track.id,
    lifecycle: isSensor ? "CONFIRMED" : "UNVERIFIED_OSINT_CONSENSUS",
    hitsCount: Math.max(1, provenanceChain.length),
    firstSeen,
    lastMeasurementTime,
    ageSec,
    isSynthetic: false,
    failoverActive: true,
    renderStatus: lastRenderSuspended ? "suspended" : "unreachable",
    // Flat compatibility fields read by TargetCard.tsx
    confidence: track.confidence,
    uncertaintyRadius: uncM,
    measuredSpeed: measuredSpeedMs,
    measuredAltitude: measuredAltM,
    measuredHeading,
    evidence,
    // Structured TrackDiagnosticData schema read by TrackInspectorModal.tsx
    classification: {
      type: track.type,
      model: track.model,
      confidence: typeof track.confidence === "number" ? track.confidence : 0,
      evidence,
      evidenceFamilies: Array.isArray(track.evidenceFamilies) ? track.evidenceFamilies : [isSensor ? "adsb" : "osint"]
    },
    kinematics: {
      estimated: {
        lat: track.lat,
        lon: track.lon,
        speedKmh: Math.round(estSpeedMs * 3.6),
        speedMs: estSpeedMs,
        heading: estHeading,
        altitudeM: measuredAltM
      },
      measured: {
        ...(isSensor ? { lat: track.lat, lon: track.lon } : {}),
        speedKmh: measuredSpeedKmh,
        altitudeM: measuredAltM,
        heading: measuredHeading,
        deltaFromEstimatedMeters: null
      },
      uncertaintyRadiusMeters: uncM
    },
    filter: {
      filterAvailable: false,
      immActiveModel: "CV",
      cvProbability: 0,
      ctProbability: 0
    },
    measuredHistory: Array.isArray(track.measuredHistory) ? track.measuredHistory : [],
    provenanceChain
  };
}

export { haversineMeters };
