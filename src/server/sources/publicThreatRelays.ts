// src/server/sources/publicThreatRelays.ts
// Shared, zero-DB, zero-Telegram-scraping adapter for open structured Ukraine air-threat JSON relays:
//   1. neptun.in.ua/api/v1/threats
//   2. mapa.ua/api/v1/current
//   3. ua-alert.online/api/targets
// Every item passes strict freshness (<= 25 min), controlled-Ukraine bounds, OPSEC defense filtering,
// text sanitization (strips t.me/ & @handles), and explicit-vs-presumptive truthfulness tagging.

import { isCitizenAirDefenseOrMilitaryReport, isProtectedDefenseInfrastructureText } from "../domain/opsecGuard.js";
import type { TrackType } from "../domain/types.js";
import { getMaxThreatAgeMs, type ConsensusCandidate } from "../core/dataQualityEngine.js";
import { findCityInText, isControlledUkraineLocation, isInsideUkraineGeo } from "./ukraineGeo.js";

const USER_AGENT = "EyeRadar/2.0 (Civil Airspace Awareness; Public Relay Consensus)";
const MAX_RELAY_AGE_MS = 25 * 60_000;
const CACHE_TTL_MS = 2_500;

interface RelayCacheEntry {
  ts: number;
  items: ConsensusCandidate[];
  ok: boolean;
}

const cache: Record<string, RelayCacheEntry> = {};

function sanitizeSnippet(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/t\.me\/\S+/gi, "")
    .replace(/@[A-Za-z0-9_]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

function mapRelayType(rawType?: string | null, rawSub?: string | null, text = ""): {
  trackType: TrackType;
  modelUk: string;
  explicit: boolean;
} {
  const combined = `${rawType ?? ""} ${rawSub ?? ""} ${text}`.toLowerCase();
  if (/aeroballistic|кинджал|циркон|kinzhal|zircon/.test(combined)) {
    return { trackType: "munition", modelUk: "Аеробалістична ракета", explicit: true };
  }
  if (/ballistic|баліст|іскандер|iskander|с-?300|с-?400|kn-23/.test(combined)) {
    return { trackType: "munition", modelUk: "Балістична загроза", explicit: true };
  }
  if (/cruise|missile|ракет|калібр|kalibr|х-101|х-59|х-69/.test(combined)) {
    return { trackType: "munition", modelUk: /крилат|cruise|х-101|калібр/.test(combined) ? "Крилата ракета" : "Ракетна загроза", explicit: true };
  }
  if (/kab|bomb|каб|умпк|авіабомб/.test(combined)) {
    return { trackType: "bomb", modelUk: "КАБ / УМПК", explicit: true };
  }
  if (/fpv|фпв/.test(combined)) {
    return { trackType: "fpv", modelUk: "FPV-дрон", explicit: true };
  }
  if (/heli|гелікопт|вертол/.test(combined)) {
    return { trackType: "helicopter", modelUk: "Гелікоптер", explicit: true };
  }
  if (/aircraft|jet_fighter|винищув|літак|авіац/.test(combined)) {
    return { trackType: "aircraft", modelUk: "Тактична авіація", explicit: true };
  }
  if (/recon|розвід|orlan|zala|supercam|орлан/.test(combined)) {
    return { trackType: "uav", modelUk: "Розвідувальний БпЛА", explicit: true };
  }
  if (/гербер|пароді|імітат|decoy/.test(combined)) {
    return { trackType: "uav", modelUk: "БпЛА (імітатор / Гербера)", explicit: true };
  }
  if (/геран[ьі]?\s*[_-]?\s*5(?!\d)|geran\s*[_-]?\s*5(?!\d)/.test(combined)) {
    return { trackType: "uav", modelUk: "Герань-5 (реактивний БпЛА)", explicit: true };
  }
  if (/геран[ьі]?\s*[_-]?\s*4(?!\d)|geran\s*[_-]?\s*4(?!\d)/.test(combined)) {
    return { trackType: "uav", modelUk: "Герань-4 (ударний БпЛА)", explicit: true };
  }
  if (/геран[ьі]?\s*[_-]?\s*3(?!\d)|geran\s*[_-]?\s*3(?!\d)|shahed\s*[_-]?\s*238|шахед\s*[_-]?\s*238/.test(combined)) {
    return { trackType: "uav", modelUk: "Герань-3 / Shahed-238 (реактивний БпЛА)", explicit: true };
  }
  if (/молні|молния|molniya/.test(combined)) {
    return { trackType: "uav", modelUk: "Молнія (ударний БпЛА)", explicit: true };
  }
  if (/італмас|italmas/.test(combined)) {
    return { trackType: "uav", modelUk: "Італмас (ударний БпЛА)", explicit: true };
  }
  if (/ланцет|lancet/.test(combined)) {
    return { trackType: "uav", modelUk: "Ланцет (баражуючий боєприпас)", explicit: true };
  }
  if (/бм-?35|bm-?35/.test(combined)) {
    return { trackType: "uav", modelUk: "БМ-35 (ударний БпЛА)", explicit: true };
  }
  if (/shahed_jet|drone_jet|реактив/.test(combined)) {
    return { trackType: "uav", modelUk: "Реактивний БпЛА", explicit: true };
  }
  if (/drone_piston/.test(combined)) {
    return { trackType: "uav", modelUk: "БпЛА (гвинтовий)", explicit: false };
  }
  if (/uav|drone|бпла|дрон|shahed|шахед|геран/.test(combined)) {
    const namedShahed = /shahed|шахед|геран/.test(`${rawType ?? ""} ${rawSub ?? ""} ${text}`.toLowerCase());
    return {
      trackType: "uav",
      modelUk: namedShahed ? "Ударний БпЛА (Shahed / Герань)" : "БпЛА (тип не уточнено)",
      explicit: namedShahed
    };
  }
  return { trackType: "unknown", modelUk: "Невідома повітряна ціль", explicit: false };
}

const inFlightRelays = new Map<string, Promise<{ items: ConsensusCandidate[]; ok: boolean }>>();

async function fetchWithCache(key: string, fetcher: () => Promise<ConsensusCandidate[]>, now: number): Promise<{ items: ConsensusCandidate[]; ok: boolean }> {
  const hit = cache[key];
  if (hit && now - hit.ts < CACHE_TTL_MS) {
    return { items: hit.items.filter((i) => now - i.publishedAt <= MAX_RELAY_AGE_MS), ok: hit.ok };
  }
  const existingFlight = inFlightRelays.get(key);
  if (existingFlight) return existingFlight;
  const p = (async () => {
    try {
      const items = await fetcher();
      cache[key] = { ts: Date.now(), items, ok: true };
      return { items, ok: true };
    } catch {
      if (hit && Date.now() - hit.ts < 90_000) {
        return { items: hit.items.filter((i) => Date.now() - i.publishedAt <= MAX_RELAY_AGE_MS), ok: false };
      }
      return { items: [], ok: false };
    } finally {
      inFlightRelays.delete(key);
    }
  })();
  inFlightRelays.set(key, p);
  return p;
}

export async function fetchNeptunRelays(now = Date.now()): Promise<{ items: ConsensusCandidate[]; ok: boolean }> {
  return fetchWithCache("neptun", async () => {
    const r = await fetch("https://neptun.in.ua/api/v1/threats", {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(3_500)
    });
    if (!r.ok) throw new Error(`neptun HTTP ${r.status}`);
    const data = (await r.json()) as {
      threats?: Array<{
        id?: string;
        type?: string;
        title?: string;
        region?: string;
        district?: string;
        locality?: string;
        lat?: number;
        lon?: number;
        heading?: number;
        confidenceLevel?: string;
        sourceCount?: number;
        updatedAt?: string;
        explanationShort?: string;
        status?: string;
        uncertaintyKm?: number;
        lifecycle?: string;
        presumptiveCourse?: boolean;
      }>;
    };
    if (!data || !Array.isArray(data.threats)) throw new Error("neptun invalid schema");
    const out: ConsensusCandidate[] = [];
    for (const t of data.threats) {
      if (t.status && t.status !== "active") continue;
      if (typeof t.lat !== "number" || typeof t.lon !== "number" || !Number.isFinite(t.lat) || !Number.isFinite(t.lon)) continue;
      if (!isControlledUkraineLocation(t.lat, t.lon)) continue;
      const ts = t.updatedAt ? Date.parse(t.updatedAt) : NaN;
      if (!Number.isFinite(ts) || now - ts > MAX_RELAY_AGE_MS || ts > now + 120_000) continue;
      const rawText = sanitizeSnippet(`${t.title ?? ""} ${t.explanationShort ?? ""}`);
      const opsecProbe = `${rawText} ${t.locality ?? ""} ${t.district ?? ""} ${t.region ?? ""}`;
      if (isProtectedDefenseInfrastructureText(opsecProbe) || isCitizenAirDefenseOrMilitaryReport("", opsecProbe)) continue;
      const mapped = mapRelayType(t.type, "", `${t.title ?? ""} ${t.explanationShort ?? ""}`);
      if (now - ts > getMaxThreatAgeMs(mapped.trackType)) continue;
      const hasHeading = typeof t.heading === "number" && Number.isFinite(t.heading) && t.heading >= 0 && t.heading <= 360;
      const uncM =
        typeof t.uncertaintyKm === "number" && Number.isFinite(t.uncertaintyKm) && t.uncertaintyKm > 0
          ? Math.max(3_500, Math.min(30_000, Math.round(t.uncertaintyKm * 1000)))
          : 6_000;
      const baseRel = t.lifecycle === "confirmed" ? 0.80 : 0.66;
      out.push({
        id: `neptun-${t.id || out.length}`,
        source: "neptun.in.ua",
        lineage: "relay:neptun.in.ua",
        lat: t.lat,
        lon: t.lon,
        placeLabel: (t.locality || t.district || t.region || "").trim() || undefined,
        trackType: mapped.trackType,
        modelUk: mapped.modelUk,
        typeExplicit: mapped.explicit,
        heading: hasHeading ? ((t.heading! % 360) + 360) % 360 : undefined,
        headingExplicit: hasHeading && !t.presumptiveCourse,
        uncertaintyMeters: uncM,
        reliability: baseRel,
        publishedAt: ts,
        quote: rawText
      });
    }
    return out;
  }, now);
}

export async function fetchMapaUaRelays(now = Date.now()): Promise<{ items: ConsensusCandidate[]; ok: boolean }> {
  return fetchWithCache("mapa_ua", async () => {
    const r = await fetch("https://mapa.ua/api/v1/current", {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(3_800)
    });
    if (!r.ok) throw new Error(`mapa.ua HTTP ${r.status}`);
    const data = (await r.json()) as {
      objects?: Array<{
        id?: number | string;
        kind?: string;
        subkind?: string;
        title?: string;
        status?: string;
        heading?: number;
        lat?: number;
        lon?: number;
        last_seen?: number;
        to_city?: string;
        trail?: Array<[number, number, number]>;
      }>;
    };
    if (!data || !Array.isArray(data.objects)) throw new Error("mapa.ua invalid schema");
    const out: ConsensusCandidate[] = [];
    for (const o of data.objects) {
      if (o.status !== "active") continue;
      if (typeof o.lat !== "number" || typeof o.lon !== "number" || !Number.isFinite(o.lat) || !Number.isFinite(o.lon)) continue;
      if (!isControlledUkraineLocation(o.lat, o.lon)) continue;
      const lastSeenMs = typeof o.last_seen === "number" && Number.isFinite(o.last_seen)
        ? (o.last_seen > 1e12 ? o.last_seen : o.last_seen * 1000)
        : NaN;
      if (!Number.isFinite(lastSeenMs) || now - lastSeenMs > MAX_RELAY_AGE_MS || lastSeenMs > now + 120_000) continue;
      const cleanTitle = sanitizeSnippet(o.title);
      const opsecProbe = `${cleanTitle} ${o.to_city ?? ""}`;
      if (isProtectedDefenseInfrastructureText(opsecProbe) || isCitizenAirDefenseOrMilitaryReport("", opsecProbe)) continue;
      const mapped = mapRelayType(o.kind, o.subkind, cleanTitle);
      if (now - lastSeenMs > getMaxThreatAgeMs(mapped.trackType)) continue;
      const hasHeading = typeof o.heading === "number" && Number.isFinite(o.heading) && o.heading >= 0 && o.heading <= 360;
      const trail: Array<[number, number, number]> = [];
      if (Array.isArray(o.trail)) {
        for (const pt of o.trail.slice(-8)) {
          if (Array.isArray(pt) && pt.length >= 2 && typeof pt[0] === "number" && typeof pt[1] === "number" && Number.isFinite(pt[0]) && Number.isFinite(pt[1]) && isInsideUkraineGeo(pt[0], pt[1])) {
            const ptTs = typeof pt[2] === "number" && Number.isFinite(pt[2]) ? (pt[2] > 1e12 ? pt[2] : pt[2] * 1000) : lastSeenMs;
            trail.push([pt[0], pt[1], ptTs]);
          }
        }
      }
      const placeUk =
        findCityInText(cleanTitle)?.nameUk ||
        findCityInText(o.to_city || "")?.nameUk ||
        sanitizeSnippet(o.to_city) ||
        undefined;
      out.push({
        id: `mapa-${o.id ?? out.length}`,
        source: "mapa.ua",
        lineage: "relay:mapa.ua",
        lat: o.lat,
        lon: o.lon,
        placeLabel: placeUk,
        trackType: mapped.trackType,
        modelUk: mapped.modelUk,
        typeExplicit: mapped.explicit,
        heading: hasHeading ? ((o.heading! % 360) + 360) % 360 : undefined,
        headingExplicit: hasHeading,
        uncertaintyMeters: 5_000,
        reliability: 0.74,
        publishedAt: lastSeenMs,
        quote: cleanTitle,
        trail: trail.length >= 2 ? trail : undefined
      });
    }
    return out;
  }, now);
}

export async function fetchUaAlertRelays(now = Date.now()): Promise<{ items: ConsensusCandidate[]; ok: boolean }> {
  return fetchWithCache("ua_alert", async () => {
    const r = await fetch("https://ua-alert.online/api/targets", {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(3_500)
    });
    if (!r.ok) throw new Error(`ua-alert HTTP ${r.status}`);
    const arr = (await r.json()) as Array<{
      id?: string;
      threat_type?: string;
      threat_class?: string;
      type_explicit?: boolean;
      current?: { name?: string; lat?: number; lon?: number; radius_km?: number };
      destination?: { name?: string; lat?: number; lon?: number } | null;
      heading_deg?: number | null;
      motion_heading_deg?: number | null;
      position_radius_km?: number | null;
      position_at?: string;
      last_update?: string;
      expires_at?: string;
      history_path?: Array<[number, number, number?, number?]>;
      source?: { channel?: string; text?: string };
    }>;
    if (!Array.isArray(arr)) throw new Error("ua-alert invalid schema");
    const out: ConsensusCandidate[] = [];
    for (const t of arr) {
      if (t.expires_at) {
        const expMs = Date.parse(t.expires_at);
        if (Number.isFinite(expMs) && now > expMs) continue;
      }
      const lat = t.current?.lat;
      const lon = t.current?.lon;
      if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (!isControlledUkraineLocation(lat, lon)) continue;
      const tsStr = t.position_at || t.last_update;
      const ts = tsStr ? Date.parse(tsStr) : NaN;
      if (!Number.isFinite(ts) || now - ts > MAX_RELAY_AGE_MS || ts > now + 120_000) continue;
      const cleanText = sanitizeSnippet(t.source?.text);
      const opsecProbe = `${cleanText} ${t.current?.name ?? ""} ${t.destination?.name ?? ""}`;
      if (isProtectedDefenseInfrastructureText(opsecProbe) || isCitizenAirDefenseOrMilitaryReport("", opsecProbe)) continue;

      // Never upgrade generic drone to Shahed-136/238 unless upstream marks type_explicit === true
      // or explicitly names the airframe/weapon in the raw text.
      const hasExplicitNameInText = /геран[ьі]?\s*[_-]?\s*[345](?!\d)|geran\s*[_-]?\s*[345](?!\d)|shahed\s*[_-]?\s*238|шахед\s*[_-]?\s*238|гербер|молні|молния|італмас|ланцет|бм-?35|орлан|zala|supercam|реактив|каб|умпк|кинджал|циркон|іскандер|калібр|х-101|х-59|х-69|баліст|ракет/i.test(
        cleanText
      );
      const mapped = t.type_explicit
        ? mapRelayType(t.threat_type, t.threat_class, cleanText)
        : hasExplicitNameInText
        ? mapRelayType(t.threat_class === "drone" ? "uav" : t.threat_class, "", cleanText)
        : mapRelayType(t.threat_class === "drone" ? "uav" : t.threat_class, "", "");
      if (now - ts > getMaxThreatAgeMs(mapped.trackType)) continue;
      const explicitHdg = typeof t.heading_deg === "number" && Number.isFinite(t.heading_deg) && t.heading_deg >= 0 && t.heading_deg <= 360;
      const motionHdg = typeof t.motion_heading_deg === "number" && Number.isFinite(t.motion_heading_deg) && t.motion_heading_deg >= 0 && t.motion_heading_deg <= 360;
      const uncKm = typeof t.position_radius_km === "number" && t.position_radius_km > 0
        ? t.position_radius_km
        : (typeof t.current?.radius_km === "number" && t.current.radius_km > 0 ? t.current.radius_km : 5);
      const uncM = Math.max(3_500, Math.min(30_000, Math.round(uncKm * 1000)));
      const route = t.destination?.name && t.current?.name && t.destination.name !== t.current.name
        ? `${t.current.name} → ${t.destination.name}`
        : t.current?.name;
      const trail: Array<[number, number, number]> = [];
      if (Array.isArray(t.history_path)) {
        for (const pt of t.history_path.slice(-8)) {
          if (Array.isArray(pt) && pt.length >= 2 && typeof pt[0] === "number" && typeof pt[1] === "number" && Number.isFinite(pt[0]) && Number.isFinite(pt[1]) && isInsideUkraineGeo(pt[0], pt[1])) {
            const ptTs = typeof pt[2] === "number" && Number.isFinite(pt[2]) ? (pt[2] > 1e12 ? pt[2] : pt[2] * 1000) : ts;
            trail.push([pt[0], pt[1], ptTs]);
          }
        }
      }
      out.push({
        id: `uaalert-${t.id || out.length}`,
        source: "ua-alert.online",
        lineage: "relay:ua-alert.online",
        lat,
        lon,
        placeLabel: sanitizeSnippet(route) || undefined,
        trackType: mapped.trackType,
        modelUk: mapped.modelUk,
        typeExplicit: Boolean((t.type_explicit || hasExplicitNameInText) && mapped.explicit),
        heading: explicitHdg
          ? ((t.heading_deg! % 360) + 360) % 360
          : motionHdg
          ? ((t.motion_heading_deg! % 360) + 360) % 360
          : undefined,
        headingExplicit: explicitHdg,
        uncertaintyMeters: uncM,
        reliability: t.type_explicit ? 0.78 : 0.68,
        publishedAt: ts,
        quote: cleanText,
        trail: trail.length >= 2 ? trail : undefined
      });
    }
    return out;
  }, now);
}

export async function fetchAllPublicThreatRelays(now = Date.now()): Promise<{
  candidates: ConsensusCandidate[];
  okSources: string[];
  failedSources: string[];
}> {
  const [neptun, mapa, uaAlert] = await Promise.allSettled([
    fetchNeptunRelays(now),
    fetchMapaUaRelays(now),
    fetchUaAlertRelays(now)
  ]);

  const candidates: ConsensusCandidate[] = [];
  const okSources: string[] = [];
  const failedSources: string[] = [];

  for (const [name, res] of [
    ["neptun.in.ua", neptun],
    ["mapa.ua", mapa],
    ["ua-alert.online", uaAlert]
  ] as const) {
    if (res.status === "fulfilled" && res.value.ok) {
      okSources.push(name);
      candidates.push(...res.value.items);
    } else if (res.status === "fulfilled" && res.value.items.length > 0) {
      // Stale micro-cache fallback keeps partial awareness alive during brief hiccups
      candidates.push(...res.value.items);
      failedSources.push(`${name}(cached)`);
    } else {
      failedSources.push(name);
    }
  }

  return { candidates, okSources, failedSources };
}
