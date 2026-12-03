// src/server/sources/alertsSitrepParser.ts
// Parser for the public real-time civil-defense SITREP feed at https://alerts.in.ua/llm
// Extracts:
//  - Section 4 (THREAT ACTIVITY): active tracked drones, jet UAVs, missiles, KABs over Ukrainian cities
//  - Section 5 (INCIDENT REPORTS): live explosion / impact reports (last 30 min)
//  - Section 6 (LAST THREAT MESSAGES): official Air Force of Ukraine (Повітряні сили ЗСУ) vector dispatches

import type { TrackType } from "../domain/types.js";
import { findCityInText, isControlledUkraineLocation, UKRAINE_CITIES, type GeoPoint } from "./ukraineGeo.js";

const ENGLISH_CITY_ENTRIES: Array<{ pattern: RegExp; point: GeoPoint; len: number }> = Object.values(UKRAINE_CITIES)
  .filter((c) => Boolean(c.name && c.name.length >= 3))
  .map((c) => {
    const esc = c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return {
      pattern: new RegExp(`\\b${esc}\\b`, "i"),
      point: c,
      len: c.name.length
    };
  })
  .sort((a, b) => {
    // Prefer specific cities over oblast centroids, then longest match first
    if (Boolean(a.point.isRegion) !== Boolean(b.point.isRegion)) {
      return a.point.isRegion ? 1 : -1;
    }
    return b.len - a.len;
  });

const ENGLISH_TRANSLIT_ALIASES: Array<{ re: RegExp; key: string }> = [
  { re: /\bzaporizhzh?ya\b|\bzaporizka\b/i, key: "zaporizhzhia" },
  { re: /\bkupyansk\b|\bkupiansk\b/i, key: "kupiansk" },
  { re: /\bchornomorsk\b/i, key: "chornomorsk" },
  { re: /\bodeska\b|\bodessa\b/i, key: "odesa" },
  { re: /\bkharkivska\b|\bkharkov\b/i, key: "kharkiv" },
  { re: /\bsumska\b/i, key: "sumy" },
  { re: /\bkyivska\b|\bkiev\b/i, key: "kyiv" },
  { re: /\bzhytomyrska\b/i, key: "zhytomyr" },
  { re: /\bdnipropetrovska\b|\bdnepr\b/i, key: "dnipro" },
  { re: /\bmykolaivska\b|\bnikolaev\b/i, key: "mykolaiv" },
  { re: /\bchernihivska\b/i, key: "chernihiv" },
  { re: /\bpoltavska\b/i, key: "poltava" },
  { re: /\bcherkaska\b/i, key: "cherkasy" },
  { re: /\bvinnytska\b/i, key: "vinnytsia" },
  { re: /\bdonetska\b/i, key: "kramatorsk" },
  { re: /\bkhersonska\b/i, key: "kherson" }
];

function findSitrepPlace(text: string): GeoPoint | null {
  const ukMatch = findCityInText(text);
  if (ukMatch && !ukMatch.isRegion) return ukMatch;
  for (const entry of ENGLISH_CITY_ENTRIES) {
    if (entry.pattern.test(text)) {
      if (!entry.point.isRegion || !ukMatch) return entry.point;
    }
  }
  if (ukMatch) return ukMatch;
  for (const alias of ENGLISH_TRANSLIT_ALIASES) {
    if (alias.re.test(text) && UKRAINE_CITIES[alias.key]) {
      return UKRAINE_CITIES[alias.key];
    }
  }
  return null;
}

export interface SitrepAirThreat {
  id: string;
  publishedAt: number;
  trackType: TrackType;
  modelUk: string;
  place: GeoPoint;
  heading?: number;
  rawText: string;
  sourceLabel: string;
  section: "threat_activity" | "air_force_dispatch";
}

export interface SitrepIncident {
  id: string;
  publishedAt: number;
  place: GeoPoint;
  rawText: string;
}

export interface ParsedAlertsSitrep {
  activeThreats: SitrepAirThreat[];
  airForceMessages: SitrepAirThreat[];
  incidents: SitrepIncident[];
}

/**
 * Converts a Kyiv local HH:MM timestamp (e.g. "23:34") into an exact UTC epoch ms
 * relative to `now`, accurately handling both EET (+02:00) and EEST (+03:00) and midnight wrap.
 */
export function parseKyivTimeToUtcMs(hhmm: string, now = Date.now()): number {
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return now;
  const targetH = Number(m[1]);
  const targetM = Number(m[2]);
  if (!Number.isFinite(targetH) || !Number.isFinite(targetM) || targetH > 23 || targetM > 59) {
    return now;
  }

  // Extract current Kyiv hour/minute so we compute exact delta without hardcoded TZ offset bugs
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Kyiv",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(new Date(now));

  const nowH = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const nowM = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const nowS = Number(parts.find((p) => p.type === "second")?.value ?? 0);

  const nowDayMin = nowH * 60 + nowM;
  const targetDayMin = targetH * 60 + targetM;
  let diffMin = nowDayMin - targetDayMin;

  // Handle midnight wrap (e.g. dispatch at 23:55 parsed at 00:05 -> diffMin = -1430 -> +10 min ago)
  if (diffMin < -5) {
    diffMin += 24 * 60;
  } else if (diffMin > 23 * 60 + 50) {
    diffMin -= 24 * 60;
  }

  return Math.max(0, now - (diffMin * 60 + nowS) * 1000);
}

/**
 * Extracts explicit flight heading (degrees 0..359) from Air Force English directional phrasing:
 * e.g. "from the east" -> 270°, "from the north" -> 180°, "on a westward course" -> 270°.
 */
export function parseEnglishAirForceDirection(text: string): number | undefined {
  const t = text.toLowerCase();
  if (/from the northeast|toward the southwest|southwestward|south-?west\s+course|heading\s+(?:toward\s+(?:the\s+)?)?south-?west/i.test(t)) return 225;
  if (/from the southeast|toward the northwest|northwestward|north-?west\s+course|heading\s+(?:toward\s+(?:the\s+)?)?north-?west/i.test(t)) return 315;
  if (/from the northwest|toward the southeast|southeastward|south-?east\s+course|heading\s+(?:toward\s+(?:the\s+)?)?south-?east/i.test(t)) return 135;
  if (/from the southwest|toward the northeast|northeastward|north-?east\s+course|heading\s+(?:toward\s+(?:the\s+)?)?north-?east/i.test(t)) return 45;
  if (/from the east|toward the west|westward|heading\s+(?:toward\s+(?:the\s+)?)?west|course\s+west/i.test(t)) return 270;
  if (/from the west|toward the east|eastward|heading\s+(?:toward\s+(?:the\s+)?)?east|course\s+east/i.test(t)) return 90;
  if (/from the north|toward the south|southward|heading\s+(?:toward\s+(?:the\s+)?)?south|course\s+south/i.test(t)) return 180;
  if (/from the south|from the waters of the black sea|toward the north|northward|heading\s+(?:toward\s+(?:the\s+)?)?north|course\s+north/i.test(t)) return 0;
  return undefined;
}

export function classifySitrepWeapon(text: string): { trackType: TrackType; modelUk: string } {
  const t = text.toLowerCase();
  if (/ballistic|iskander|kinzhal|aeroballistic|баліст|іскандер|кинджал/i.test(t)) {
    return { trackType: "munition", modelUk: "Балістична ракета" };
  }
  if (/cruise missile|kalibr|kh-101|kh-59|kh-69|missile|ракет/i.test(t)) {
    return { trackType: "munition", modelUk: "Крилата ракета" };
  }
  if (/guided aerial bomb|glide bomb|gliding bomb|\bkab\b|umpk|каб|умпк|авіабомб/i.test(t)) {
    return { trackType: "bomb", modelUk: "КАБ / УМПК" };
  }
  if (/jet-powered|jet uav|jet drone|turbojet|реактив/i.test(t)) {
    return { trackType: "uav", modelUk: "Реактивний БпЛА" };
  }
  if (/reconnaissance|recon\s+uav|recon\s+drone|orlan|zala|supercam|розвід/i.test(t)) {
    return { trackType: "uav", modelUk: "Розвідувальний БпЛА" };
  }
  if (/attack drone|strike drone|\buav\b|drone|shahed|geran|бпла|дрон/i.test(t)) {
    return { trackType: "uav", modelUk: "Ударний БпЛА" };
  }
  return { trackType: "uav", modelUk: "Повітряна ціль (ПС ЗСУ)" };
}

function stripMarkdownLinks(line: string): string {
  return line
    .replace(/\(\[source\]\([^)]+\)\)/gi, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSection(markdown: string, headingPrefix: string): string {
  const startIdx = markdown.indexOf(headingPrefix);
  if (startIdx < 0) return "";
  const afterHeading = markdown.slice(startIdx + headingPrefix.length);
  const nextSectionMatch = afterHeading.match(/\n## \d+\./);
  return nextSectionMatch && typeof nextSectionMatch.index === "number"
    ? afterHeading.slice(0, nextSectionMatch.index)
    : afterHeading;
}

/**
 * Parses the live https://alerts.in.ua/llm Markdown SITREP into structured real-time air targets,
 * official Air Force of Ukraine dispatches, and recent explosion/impact reports.
 */
export function parseAlertsInUaSitrep(markdown: string, now = Date.now()): ParsedAlertsSitrep {
  const activeThreats: SitrepAirThreat[] = [];
  const airForceMessages: SitrepAirThreat[] = [];
  const incidents: SitrepIncident[] = [];

  if (!markdown || markdown.length < 100) {
    return { activeThreats, airForceMessages, incidents };
  }

  // 1. Section 4: THREAT ACTIVITY (live active tracked threats right now)
  const sec4 = extractSection(markdown, "## 4. THREAT ACTIVITY");
  const bestByPlace = new Map<string, { threat: SitrepAirThreat; score: number }>();

  const scoreThreatRichness = (t: SitrepAirThreat): number => {
    let sc = 0;
    if (t.modelUk.includes("Реактивний") || t.modelUk.includes("ракета") || t.modelUk.includes("КАБ")) {
      sc += 4;
    } else if (!/threat of using uavs/i.test(t.rawText)) {
      sc += 2;
    }
    if (typeof t.heading === "number") sc += 2;
    return sc;
  };

  for (const rawLine of sec4.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    if (/\bNSTR\b|No active threat/i.test(line)) continue;

    const clean = stripMarkdownLinks(line.slice(2));
    const timeMatch = clean.match(/^(\d{1,2}:\d{2})\s*[—–-]\s*(.+)$/);
    if (!timeMatch) continue;

    const publishedAt = parseKyivTimeToUtcMs(timeMatch[1], now);
    const body = timeMatch[2].trim();

    const overMatch = body.match(/\bover\s+([^—–|]+?)(?:\s+[—–]\s+|\s+\|\s+|$)/i);
    const overClause = overMatch ? overMatch[1].trim() : "";
    if (overClause && /\boblast\b|область|чорне море|chorne more|азовське море|azov sea/i.test(overClause)) {
      continue;
    }

    let place = overClause ? findSitrepPlace(overClause) : null;
    if (!place && !(/\boblast\b|область|чорне море|chorne more/i.test(overClause))) {
      place = findSitrepPlace(body);
    }
    if (!place || place.isRegion || !isControlledUkraineLocation(place.lat, place.lon)) continue;

    const { trackType, modelUk } = classifySitrepWeapon(body);
    const heading = parseEnglishAirForceDirection(body);
    const slug = place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

    const threat: SitrepAirThreat = {
      id: `sitrep-active-${slug}`,
      publishedAt,
      trackType,
      modelUk,
      place,
      heading,
      rawText: `${timeMatch[1]} — ${body}`,
      sourceLabel: "ПС ЗСУ / alerts.in.ua",
      section: "threat_activity"
    };
    const richness = scoreThreatRichness(threat);
    const existing = bestByPlace.get(place.nameUk);
    if (
      !existing ||
      richness > existing.score ||
      (richness === existing.score && publishedAt > existing.threat.publishedAt)
    ) {
      bestByPlace.set(place.nameUk, { threat, score: richness });
    }
  }
  for (const entry of bestByPlace.values()) {
    activeThreats.push(entry.threat);
  }

  // 2. Section 5: INCIDENT REPORTS (live explosions/impacts last 30 min)
  const sec5 = extractSection(markdown, "## 5. INCIDENT REPORTS");
  for (const rawLine of sec5.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    if (/\bNSTR\b|No explosion/i.test(line)) continue;

    const clean = stripMarkdownLinks(line.slice(2));
    const timeMatch = clean.match(/^(\d{1,2}:\d{2})\s*[—–-]\s*(.+)$/);
    const publishedAt = timeMatch ? parseKyivTimeToUtcMs(timeMatch[1], now) : now;
    const body = timeMatch ? timeMatch[2].trim() : clean;
    const place = findSitrepPlace(body);
    if (!place || !isControlledUkraineLocation(place.lat, place.lon)) continue;

    const slug = place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    incidents.push({
      id: `sitrep-inc-${slug}-${Math.floor(publishedAt / 60000)}`,
      publishedAt,
      place,
      rawText: body
    });
  }

  // 3. Section 6: LAST THREAT MESSAGES (Official Air Force of Ukraine / War Monitor)
  const sec6 = extractSection(markdown, "## 6. LAST THREAT MESSAGES");
  for (const rawLine of sec6.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    if (/\bNSTR\b/i.test(line)) continue;

    const clean = stripMarkdownLinks(line.slice(2));
    // Format: "22:15 — Повітряні сили ЗСУ, official : A jet-powered drone heading toward..."
    const m = clean.match(/^(\d{1,2}:\d{2})\s*[—–-]\s*([^:]+):\s*(.+)$/);
    if (!m) continue;

    const timeStr = m[1];
    const sourceRaw = m[2].replace(/,\s*official/i, "").trim();
    const body = m[3].trim();
    if (/explosions have been reported/i.test(body)) continue; // Explosion report, not airborne flight

    const publishedAt = parseKyivTimeToUtcMs(timeStr, now);
    const place = findSitrepPlace(body);
    if (!place || !isControlledUkraineLocation(place.lat, place.lon)) continue;

    const { trackType, modelUk } = classifySitrepWeapon(body);
    const heading = parseEnglishAirForceDirection(body);
    const slug = place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

    airForceMessages.push({
      id: `sitrep-af-${slug}-${Math.floor(publishedAt / 60000)}`,
      publishedAt,
      trackType,
      modelUk,
      place,
      heading,
      rawText: `${timeStr} · ${sourceRaw}: ${body}`,
      sourceLabel: sourceRaw || "Повітряні сили ЗСУ",
      section: "air_force_dispatch"
    });
  }

  return { activeThreats, airForceMessages, incidents };
}
