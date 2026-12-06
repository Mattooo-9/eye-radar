// src/server/sources/alertsSitrepParser.ts
// Parser for the public real-time civil-defense SITREP feed at https://alerts.in.ua/llm
// Extracts:
//  - Section 4 (THREAT ACTIVITY): alerts.in.ua's live table of active threats per settlement,
//    separating confirmed tracked airborne objects (`isTrackedTarget = true`) from generic district
//    threat sirens (`"🛵 The threat of using UAVs"` -> `isTrackedTarget = false`), and disambiguating
//    origin vs destination so `"passed Dymer heading toward Kyiv"` emits ONE vector target at Dymer (158° -> Kyiv)
//    rather than cloning a second fake stationary drone on Kyiv.
//  - Section 5 (INCIDENT REPORTS): live explosion / impact reports (last 30 min)
//  - Section 6 (LAST THREAT MESSAGES): official Air Force (Повітряні сили ЗСУ) vector dispatches & lift notices.

import type { TrackType } from "../domain/types.js";
import {
  calculateBearing,
  findCityInText,
  isControlledUkraineLocation,
  UKRAINE_CITIES,
  type GeoPoint
} from "./ukraineGeo.js";

const ENGLISH_CITY_ENTRIES: Array<{ pattern: RegExp; point: GeoPoint; len: number }> = Object.values(UKRAINE_CITIES)
  .filter((c) => Boolean(c.name && c.name.length >= 3))
  .map((c) => {
    const esc = c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return {
      pattern: new RegExp(`\\b${esc}\\b`, "i"),
      point: c,
      len: c.name.length
    };
  });

const ENGLISH_TRANSLIT_ALIASES: Array<{ re: RegExp; key: string }> = [
  { re: /\bzaporizhzh?ya\b|\bzaporizka\b/i, key: "zaporizhzhia" },
  { re: /\bkupyansk\b|\bkupiansk\b/i, key: "kupiansk" },
  { re: /\bchornomorsk\b/i, key: "chornomorsk" },
  { re: /\bpivdenne\b/i, key: "yuzhne" },
  { re: /\bbuyalyk\b/i, key: "buialyk" },
  { re: /\bopishnya\b/i, key: "opishnia" },
  { re: /\bpiryatyn\b/i, key: "pyriatyn" },
  { re: /\bhadyach\b/i, key: "hadiach" },
  { re: /\bizyum\b/i, key: "izium" },
  { re: /\bzhurivka\b|\bzgurivka\b/i, key: "zhurivka" },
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

  let best: { point: GeoPoint; idx: number; len: number } | null = null;
  let bestRegion: GeoPoint | null = null;
  for (const entry of ENGLISH_CITY_ENTRIES) {
    const m = entry.pattern.exec(text);
    if (!m) continue;
    if (entry.point.isRegion) {
      bestRegion = bestRegion ?? entry.point;
      continue;
    }
    if (!best || m.index < best.idx || (m.index === best.idx && entry.len > best.len)) {
      best = { point: entry.point, idx: m.index, len: entry.len };
    }
  }
  for (const alias of ENGLISH_TRANSLIT_ALIASES) {
    const m = alias.re.exec(text);
    const pt = UKRAINE_CITIES[alias.key];
    if (m && pt && !pt.isRegion) {
      if (!best || m.index < best.idx) {
        best = { point: pt, idx: m.index, len: m[0].length };
      }
    }
  }
  if (best) return best.point;

  for (const alias of ENGLISH_TRANSLIT_ALIASES) {
    if (alias.re.test(text) && UKRAINE_CITIES[alias.key]) {
      return UKRAINE_CITIES[alias.key];
    }
  }
  if (ukMatch) return ukMatch;
  return bestRegion;
}

/**
 * Removes Air Force regional headers ("Poltava region:", "Cherkasy Oblast:", "Полтавщина:")
 * so the oblast name inside the header is never mistaken for the oblast-capital city location.
 */
export function stripRegionPrefix(text: string): string {
  return text
    .replace(/\b[A-Z][a-z'’-]+\s+(?:[Rr]egion|[Oo]blast)\s*:/g, " ")
    .replace(/[А-ЯІЇЄҐ][а-яіїєґ'’-]+(?:щина|ська\s+область|ська\s+обл\.?)\s*:/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface SitrepAirThreat {
  id: string;
  publishedAt: number;
  trackType: TrackType;
  modelUk: string;
  place: GeoPoint;
  destinationPlace?: GeoPoint;
  heading?: number;
  isTrackedTarget: boolean;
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

export function parseKyivTimeToUtcMs(hhmm: string, now = Date.now()): number {
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return now;
  const targetH = Number(m[1]);
  const targetM = Number(m[2]);
  if (!Number.isFinite(targetH) || !Number.isFinite(targetM) || targetH > 23 || targetM > 59) {
    return now;
  }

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

  if (diffMin < -5) {
    diffMin += 24 * 60;
  } else if (diffMin > 23 * 60 + 50) {
    diffMin -= 24 * 60;
  }

  return Math.max(0, now - (diffMin * 60 + nowS) * 1000);
}

const UK_END = "(?![а-яіїєґ'’])";

const DIRECTION_RULES: Array<{ heading: number; re: RegExp }> = [
  {
    heading: 315,
    re: new RegExp(
      `from the south-?east\\b|toward(?:s)? the north-?west\\b|to the north-?west\\b|north-?westward|north-?west(?:ern)?\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?north-?west\\b|у\\s+північно-західному\\s+напрямку|на\\s+північний\\s+захід${UK_END}|з\\s+південного\\s+сходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 225,
    re: new RegExp(
      `from the north-?east\\b|toward(?:s)? the south-?west\\b|to the south-?west\\b|south-?westward|south-?west(?:ern)?\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?south-?west\\b|у\\s+південно-західному\\s+напрямку|на\\s+південний\\s+захід${UK_END}|з\\s+північного\\s+сходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 135,
    re: new RegExp(
      `from the north-?west\\b|toward(?:s)? the south-?east\\b|to the south-?east\\b|south-?eastward|south-?east(?:ern)?\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?south-?east\\b|у\\s+південно-східному\\s+напрямку|на\\s+південний\\s+схід${UK_END}|з\\s+північного\\s+заходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 45,
    re: new RegExp(
      `from the south-?west\\b|toward(?:s)? the north-?east\\b|to the north-?east\\b|north-?eastward|north-?east(?:ern)?\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?north-?east\\b|у\\s+північно-східному\\s+напрямку|на\\s+північний\\s+схід${UK_END}|з\\s+південного\\s+заходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 270,
    re: new RegExp(
      `from the east\\b|toward(?:s)? the west\\b|to the west\\b|westward|\\bwestern\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?west\\b|course\\s+west\\b|у\\s+західному\\s+напрямку|на\\s+захід${UK_END}|зі\\s+сходу${UK_END}|з\\s+сходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 90,
    re: new RegExp(
      `from the west\\b|toward(?:s)? the east\\b|to the east\\b|eastward|\\beastern\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?east\\b|course\\s+east\\b|у\\s+східному\\s+напрямку|на\\s+схід${UK_END}|із\\s+заходу${UK_END}|з\\s+заходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 180,
    re: new RegExp(
      `from the north\\b|toward(?:s)? the south\\b|to the south\\b|southward|\\bsouthern\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?south\\b|course\\s+south\\b|у\\s+південному\\s+напрямку|на\\s+південь${UK_END}|з\\s+півночі${UK_END}|із\\s+півночі${UK_END}`,
      "i"
    )
  },
  {
    heading: 0,
    re: new RegExp(
      `from the south\\b|from the (?:waters of the )?black sea|from the black sea waters|from the sea\\b|toward(?:s)? the north\\b|to the north\\b|northward|\\bnorthern\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?north\\b|course\\s+north\\b|у\\s+північному\\s+напрямку|на\\s+північ${UK_END}|з\\s+півдня${UK_END}|із\\s+півдня${UK_END}|з\\s+акваторії\\s+чорного\\s+моря|з\\s+моря${UK_END}`,
      "i"
    )
  }
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getPlaceEnglishTokens(place: GeoPoint): string[] {
  const tokens = [place.name];
  for (const alias of ENGLISH_TRANSLIT_ALIASES) {
    if (UKRAINE_CITIES[alias.key]?.nameUk === place.nameUk) {
      const src = alias.re.source.replace(/\\b/g, "").split("|");
      for (const s of src) {
        const clean = s.replace(/[^a-zA-Z-]/g, "");
        if (clean.length >= 3) tokens.push(clean);
      }
    }
  }
  return tokens;
}

/**
 * Checks whether `place` in `text` is ONLY mentioned as a destination ("toward <Place>", "to <Place>"),
 * NOT as an origin/current location ("over/past/passed/near/at <Place>").
 */
function isPlaceMentionedOnlyAsDestination(text: string, place: GeoPoint): boolean {
  const tokens = getPlaceEnglishTokens(place);
  let seenAsDest = false;
  let seenAsOrigin = false;
  for (const tok of tokens) {
    const esc = escapeRe(tok);
    if (new RegExp(`(?:over|past|passed|near|at|in\\s+the\\s+area\\s+of|from)\\s+(?:n\\.p\\.\\s*|m\\.\\s*|smt\\s*)?${esc}\\b`, "i").test(text)) {
      seenAsOrigin = true;
    }
    if (new RegExp(`(?:toward(?:s)?|heading\\s+to|moving\\s+to)\\s+(?:the\\s+city\\s+of\\s+|n\\.p\\.\\s*|m\\.\\s*|smt\\s*)?${esc}\\b`, "i").test(text)) {
      seenAsDest = true;
    }
  }
  return seenAsDest && !seenAsOrigin;
}

/**
 * Extracts explicit origin and destination settlements from an Air Force vector phrase
 * such as "passed Dymer heading toward Kyiv" or "over Shakhtarske ... heading toward Synelnykove".
 */
function extractOriginAndDestination(text: string): {
  origin?: GeoPoint;
  destination?: GeoPoint;
  destinationIsOblast?: boolean;
} {
  let origin: GeoPoint | undefined;
  let destination: GeoPoint | undefined;
  let destinationIsOblast = false;

  const originMatch = text.match(
    /\b(?:over|past|passed|near|at)\s+(?:the\s+city\s+of\s+|n\.p\.\s*|m\.\s*|smt\s*)?([A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+)?)/i
  );
  if (originMatch) {
    const cleanOrigin = originMatch[1].replace(/\s+(?:in|heading|moving|toward|towards|course|from)\b.*$/i, "").trim();
    const p = findSitrepPlace(cleanOrigin);
    if (p && !p.isRegion) origin = p;
  }

  const destMatch = text.match(
    /(?:heading\s+toward(?:s)?|moving\s+toward(?:s)?|course\s+toward(?:s)?|toward(?:s)?|курсом\s+на|у\s+напрямку|в\s+напрямку)\s+([^.,;—–|➡️]+)/i
  );
  if (destMatch) {
    const rawDest = destMatch[1].trim();
    destinationIsOblast =
      (/\b(?:region|oblast)\b/i.test(rawDest) && !/\bin\s+(?:the\s+)?[A-Z][a-z'’-]+\s+(?:region|oblast)\b/i.test(rawDest)) ||
      /(?:ська\s+область|щина)\b/u.test(rawDest);
    // Exclude "in <Oblast> region" tail so "toward Pivdenne in Odesa region" resolves to Pivdenne, never Odesa
    const destClause = rawDest
      .replace(/\bthe city of\b/gi, " ")
      .replace(/\bin\s+(?:the\s+)?[A-Z][a-z'’-]+\s+(?:region|oblast)\b.*$/i, "")
      .replace(/\band\s+toward(?:s)?\b.*$/i, "")
      .trim();
    if (destClause) {
      const d = findSitrepPlace(destClause);
      if (d) destination = d;
    }
  }

  return { origin, destination, destinationIsOblast };
}

/**
 * Extracts the explicit flight heading (degrees 0..359) from Air Force phrasing (English & Ukrainian).
 * Never fabricates a default and never computes a backward bearing when `originPlace` is itself a destination.
 */
export function parseEnglishAirForceDirection(text: string, originPlace?: GeoPoint | null): number | undefined {
  // Remove regional context clauses ("in the east of Kyiv region") BEFORE matching cardinal rules so
  // "from the east of Kyiv region" still matches "from the east" (270°), whereas "in the east of Dnipropetrovsk region"
  // does NOT match "east" (90° — DIRECTION_RULES already requires "from/toward/course/direction east").
  for (const rule of DIRECTION_RULES) {
    if (rule.re.test(text)) return rule.heading;
  }
  if (!originPlace) return undefined;

  // Guard against multi-destination lists ("toward Balakliia and toward Zlatopil"):
  // if `originPlace` is itself only mentioned after "toward", it is a destination, not the launch/origin point!
  if (isPlaceMentionedOnlyAsDestination(text, originPlace)) {
    return undefined;
  }

  const { destination } = extractOriginAndDestination(text);
  if (!destination || destination.nameUk === originPlace.nameUk) return undefined;
  if (Math.abs(destination.lat - originPlace.lat) < 0.005 && Math.abs(destination.lon - originPlace.lon) < 0.005) {
    return undefined;
  }
  return Math.round(calculateBearing(originPlace.lat, originPlace.lon, destination.lat, destination.lon)) % 360;
}

export function classifySitrepWeapon(text: string): { trackType: TrackType; modelUk: string } {
  const t = text.toLowerCase();
  if (/ballistic|iskander|kinzhal|zircon|aeroballistic|баліст|іскандер|кинджал|циркон/i.test(t)) {
    return { trackType: "munition", modelUk: "Балістична ракета" };
  }
  if (text.includes("🚀") || /cruise missile|kalibr|kh-101|kh-59|kh-69|high-speed target|missile|ракет/i.test(t)) {
    return { trackType: "munition", modelUk: "Крилата ракета" };
  }
  if (text.includes("💣") || /guided aerial bomb|glide bomb|gliding bomb|\bkab\b|umpk|каб|умпк|авіабомб/i.test(t)) {
    return { trackType: "bomb", modelUk: "КАБ / УМПК" };
  }
  if (text.includes("🏍") || /jet-powered|jet uav|jet drone|turbojet|реактив/i.test(t)) {
    return { trackType: "uav", modelUk: "Реактивний БпЛА" };
  }
  if (text.includes("🛸") || /reconnaissance|recon\s+uav|recon\s+drone|orlan|zala|supercam|розвід/i.test(t)) {
    return { trackType: "uav", modelUk: "Розвідувальний БпЛА" };
  }
  if (text.includes("🛵") || /attack drone|strike drone|\buav\b|drone|shahed|geran|бпла|дрон/i.test(t)) {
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

export function coalesceBullets(section: string): string[] {
  const bullets: string[] = [];
  for (const rawLine of section.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("- ")) {
      bullets.push(line);
      continue;
    }
    if (line.startsWith("#") || /^NSTR\b/i.test(line)) continue;
    if (bullets.length > 0) {
      bullets[bullets.length - 1] = `${bullets[bullets.length - 1]} | ${line}`;
    }
  }
  return bullets;
}

function slugOf(place: GeoPoint): string {
  return place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const GENERIC_MODELS = new Set(["Ударний БпЛА", "Повітряна ціль (ПС ЗСУ)"]);
const BOILERPLATE_THREAT_SIREN_RE =
  /\b(?:the\s+threat\s+of\s+using\s+(?:uavs?|attack\s+drones?|strike\s+drones?|unmanned\s+aerial\s+vehicles?)|загроза\s+застосування\s+(?:бпла|ударних\s+бпла))\s*\.?\s*$/iu;
const LIFTED_NOTICE_RE =
  /\bhas\s+been\s+lifted\b|\bno\s+further\s+sightings\b|відбій|загроз[уа]\s+скасовано/i;

function textMentionsPlace(text: string, place: GeoPoint): boolean {
  for (const tok of getPlaceEnglishTokens(place)) {
    if (new RegExp(`\\b${escapeRe(tok)}\\b`, "i").test(text)) return true;
  }
  const mentioned = findCityInText(text);
  return Boolean(mentioned && mentioned.nameUk === place.nameUk);
}

function expandHromadaAndRaionStems(overClause: string): string {
  const stems: string[] = [];
  const ukAdjRe = /([А-ЯІЇЄҐа-яіїєґ'’-]{3,}?)(?:івськ|ївськ|ськ|цьк|зьк)(?:а|ий)\s+(?:територіальна\s+громада|громада|район)/giu;
  let m: RegExpExecArray | null;
  while ((m = ukAdjRe.exec(overClause)) !== null) {
    const stem = m[1];
    stems.push(stem, `${stem}і`, `${stem}и`, `${stem}а`, `${stem}ів`, `${stem}ка`);
  }
  return stems.length > 0 ? `${overClause} ${stems.join(" ")}` : overClause;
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

  // 1. Section 6: LAST THREAT MESSAGES (parsed first for §4 enrichment & lift/stand-down suppression)
  const sec6 = extractSection(markdown, "## 6. LAST THREAT MESSAGES");
  const sec6Bodies: Array<{ publishedAt: number; body: string }> = [];
  let ballisticLiftedAt = 0;

  for (const line of coalesceBullets(sec6)) {
    if (/\bNSTR\b/i.test(line)) continue;
    const clean = stripMarkdownLinks(line.slice(2));
    const m = clean.match(/^(\d{1,2}:\d{2})\s*[—–-]\s*([^:]+):\s*(.+)$/);
    if (!m) continue;

    const timeStr = m[1];
    const sourceRaw = m[2].replace(/,\s*official/i, "").replace(/,\s*unofficial.*$/i, "").trim();
    const body = m[3].replace(/\s*\|\s*/g, " ").trim();
    const publishedAt = parseKyivTimeToUtcMs(timeStr, now);

    if (/ballistic.*lifted|відбій.*баліст/i.test(body)) {
      ballisticLiftedAt = Math.max(ballisticLiftedAt, publishedAt);
      continue;
    }
    if (LIFTED_NOTICE_RE.test(body) || /explosions\s+(?:have\s+been\s+reported|in\s+the)/i.test(body)) {
      continue;
    }

    sec6Bodies.push({ publishedAt, body });

    const placeText = stripRegionPrefix(body);
    const { origin, destination } = extractOriginAndDestination(placeText);
    const place = origin ?? findSitrepPlace(placeText);
    if (!place || place.isRegion || !isControlledUkraineLocation(place.lat, place.lon)) continue;

    const { trackType, modelUk } = classifySitrepWeapon(body);
    const heading = parseEnglishAirForceDirection(placeText, place);

    airForceMessages.push({
      id: `sitrep-af-${slugOf(place)}-${Math.floor(publishedAt / 60000)}`,
      publishedAt,
      trackType,
      modelUk,
      place,
      destinationPlace: destination && !destination.isRegion && destination.nameUk !== place.nameUk ? destination : undefined,
      heading,
      isTrackedTarget: true,
      rawText: `${timeStr} · ${sourceRaw}: ${body}`,
      sourceLabel: sourceRaw || "Повітряні сили ЗСУ",
      section: "air_force_dispatch"
    });
  }

  // 2. Section 4: THREAT ACTIVITY (live active-threat table)
  const sec4 = extractSection(markdown, "## 4. THREAT ACTIVITY");
  const bestByPlace = new Map<string, { threat: SitrepAirThreat; score: number }>();

  const scoreThreatRichness = (t: SitrepAirThreat): number => {
    let sc = 0;
    if (t.isTrackedTarget) sc += 6;
    if (t.modelUk.includes("Реактивний") || t.modelUk.includes("ракета") || t.modelUk.includes("КАБ")) {
      sc += 4;
    } else if (!/threat of using/i.test(t.rawText)) {
      sc += 2;
    }
    if (/\(\d+\s+tracked\)/i.test(t.rawText)) sc += 2;
    if (typeof t.heading === "number") sc += 2;
    return sc;
  };

  for (const line of coalesceBullets(sec4)) {
    if (/\bNSTR\b|No active threat/i.test(line)) continue;

    const clean = stripMarkdownLinks(line.slice(2)).replace(/\*\*/g, "");
    const timeMatch = clean.match(/^(\d{1,2}:\d{2})(?:\s*\([+-]\d{2}:\d{2}\))?\s*(?:[—–-]\s*)?(.+)$/);
    if (!timeMatch) continue;

    const publishedAt = parseKyivTimeToUtcMs(timeMatch[1], now);
    const body = timeMatch[2].trim();

    const overMatch = body.match(/\bover\s+([^—–|]+?)(?:\s+[—–]\s+|\s+\|\s+|$)/i);
    const overClause = overMatch ? overMatch[1].trim() : "";
    const headText = overMatch ? body.slice(0, (overMatch.index ?? 0) + overMatch[0].length) : "";
    const noteText = overMatch ? body.slice((overMatch.index ?? 0) + overMatch[0].length) : body;

    // Oblast-level summary duplicates (e.g. "over Kyivska oblast", "over Kursk oblast") are skipped,
    // while settlement rows with parenthetical qualifiers ("over Dymer (Vyshhorodskyi, Kyiv oblast)") are preserved!
    const overPrimaryName = overClause.replace(/\([^)]*\)/g, " ").trim();
    if (overPrimaryName && /\boblast\b|область|брянськ|briansk|курськ|kursk|бєлгород|belgorod/i.test(overPrimaryName)) {
      continue;
    }

    let place: GeoPoint | null = null;
    let isSeaApproach = false;
    if (overClause && /чорне море|chorne more|азовське море|azov sea/i.test(overClause)) {
      // Coastal sea approach: keep ONLY if the note names a specific controlled Ukrainian coastal town (e.g. "toward Pivdenne from the sea")
      const { destination: coastalTarget } = extractOriginAndDestination(stripRegionPrefix(noteText));
      if (coastalTarget && !coastalTarget.isRegion && isControlledUkraineLocation(coastalTarget.lat, coastalTarget.lon)) {
        place = coastalTarget;
        isSeaApproach = true;
      } else {
        continue;
      }
    } else {
      place = overClause
        ? findSitrepPlace(expandHromadaAndRaionStems(overClause))
        : findSitrepPlace(stripRegionPrefix(body));

      // Raion header disambiguation: alerts.in.ua sometimes tags "Kharkiv region: jet-powered drones towards Balakliia, Izyum"
      // as `over Kharkivskyi raion` because of the "Kharkiv region:" prefix. If `overClause` is a raion and the stripped note
      // names a specific settlement in the same oblast while NOT mentioning `place`, anchor at that named settlement instead!
      if (place && overClause && /\braion\b|район/i.test(overClause)) {
        const noteNoRegion = stripRegionPrefix(noteText);
        if (!textMentionsPlace(noteNoRegion, place)) {
          const explicitInNote = findSitrepPlace(noteNoRegion);
          if (
            explicitInNote &&
            !explicitInNote.isRegion &&
            isControlledUkraineLocation(explicitInNote.lat, explicitInNote.lon) &&
            (!place.oblast || !explicitInNote.oblast || place.oblast.toLowerCase() === explicitInNote.oblast.toLowerCase())
          ) {
            place = explicitInNote;
          }
        }
      }
    }
    if (!place || place.isRegion || !isControlledUkraineLocation(place.lat, place.lon)) continue;

    const subClauses = noteText
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    const matchingSubs = subClauses.filter((s) => textMentionsPlace(stripRegionPrefix(s), place!));
    const targetedNote = matchingSubs.length > 0 ? matchingSubs.join(" | ") : noteText;
    const cleanTargetedNote = stripRegionPrefix(targetedNote);

    // ORIGIN-VS-DESTINATION CLONE GUARD:
    // When alerts.in.ua emits TWO §4 rows for ONE dispatch ("passed Dymer heading toward Kyiv" ->
    // one row `over Dymer` and a second row `over m. Kyiv`), `Kyiv` is ONLY the destination while `Dymer`
    // is the explicit current location. Skip spawning a second fake cloned drone already sitting on `Kyiv`!
    if (!isSeaApproach) {
      const { origin: explicitOrigin, destination: explicitDest } = extractOriginAndDestination(cleanTargetedNote);
      if (
        explicitOrigin &&
        explicitDest &&
        explicitOrigin.nameUk !== explicitDest.nameUk &&
        place.nameUk === explicitDest.nameUk &&
        isPlaceMentionedOnlyAsDestination(cleanTargetedNote, place)
      ) {
        continue;
      }
    }

    let { trackType, modelUk } = classifySitrepWeapon(`${headText} ${targetedNote}`);
    if (GENERIC_MODELS.has(modelUk) && targetedNote !== noteText) {
      const fullCls = classifySitrepWeapon(body);
      if (!GENERIC_MODELS.has(fullCls.modelUk)) {
        trackType = fullCls.trackType;
        modelUk = fullCls.modelUk;
      }
    }

    // Suppress ballistic threats older than an explicit §6 "ballistic threat has been lifted" notice
    if (modelUk === "Балістична ракета" && ballisticLiftedAt > publishedAt) {
      continue;
    }

    let heading = parseEnglishAirForceDirection(cleanTargetedNote, place);
    if (typeof heading !== "number" && targetedNote !== noteText) {
      heading = parseEnglishAirForceDirection(stripRegionPrefix(noteText), place);
    }

    const { origin: parsedOrigin, destination: parsedDest, destinationIsOblast } =
      extractOriginAndDestination(cleanTargetedNote);
    let destinationPlace: GeoPoint | undefined =
      !isSeaApproach &&
      !destinationIsOblast &&
      parsedDest &&
      !parsedDest.isRegion &&
      parsedDest.nameUk !== place.nameUk &&
      (!parsedOrigin || parsedOrigin.nameUk === place.nameUk)
        ? parsedDest
        : undefined;

    const hasTrackedCount = /\(\d+\s+tracked\)/i.test(headText) || /\(\d+\s+tracked\)/i.test(clean);
    const isBoilerplateSiren = !hasTrackedCount && BOILERPLATE_THREAT_SIREN_RE.test(noteText);
    // Confirmed tracked airborne target vs generic district UAV siren ("🛵 The threat of using UAVs")
    let isTrackedTarget =
      hasTrackedCount ||
      isSeaApproach ||
      !isBoilerplateSiren ||
      trackType === "bomb" ||
      trackType === "munition";

    // Enrich from matching official Air Force §6 dispatch (<= 15 min, mentions the same settlement,
    // excluding "<Name> region/oblast" phrases so "heading toward Kherson region" never enriches Kherson city).
    if (GENERIC_MODELS.has(modelUk) || typeof heading !== "number") {
      const match = sec6Bodies.find((m) => {
        if (Math.abs(m.publishedAt - publishedAt) > 15 * 60 * 1000) return false;
        const withoutOblastWords = stripRegionPrefix(m.body).replace(
          /\b(?:northern|southern|eastern|western|central)?\s*[A-Z][a-z'’-]+\s+(?:region|oblast)\b/gi,
          " "
        );
        return textMentionsPlace(withoutOblastWords, place!);
      });
      if (match) {
        const cleanMatchBody = stripRegionPrefix(match.body);
        const matchOD = extractOriginAndDestination(cleanMatchBody);
        const onlyDestOfOther =
          Boolean(matchOD.origin && matchOD.destination) &&
          matchOD.origin!.nameUk !== place.nameUk &&
          matchOD.destination!.nameUk === place.nameUk &&
          isPlaceMentionedOnlyAsDestination(cleanMatchBody, place);

        if (!onlyDestOfOther) {
          const af = classifySitrepWeapon(match.body);
          if (GENERIC_MODELS.has(modelUk) && !GENERIC_MODELS.has(af.modelUk)) {
            trackType = af.trackType;
            modelUk = af.modelUk;
          }
          if (typeof heading !== "number") {
            heading = parseEnglishAirForceDirection(cleanMatchBody, place);
          }
          if (
            !destinationPlace &&
            !matchOD.destinationIsOblast &&
            matchOD.destination &&
            !matchOD.destination.isRegion &&
            matchOD.destination.nameUk !== place.nameUk
          ) {
            destinationPlace = matchOD.destination;
          }
        }
      }
    }

    const threat: SitrepAirThreat = {
      id: `sitrep-active-${slugOf(place)}`,
      publishedAt,
      trackType,
      modelUk,
      place,
      destinationPlace,
      heading,
      isTrackedTarget,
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

  // 3. Section 5: INCIDENT REPORTS (live explosions/impacts last 30 min)
  const sec5 = extractSection(markdown, "## 5. INCIDENT REPORTS");
  for (const line of coalesceBullets(sec5)) {
    if (/\bNSTR\b|No explosion/i.test(line)) continue;

    const clean = stripMarkdownLinks(line.slice(2));
    const timeMatch = clean.match(/^(\d{1,2}:\d{2})\s*[—–-]\s*(.+)$/);
    const publishedAt = timeMatch ? parseKyivTimeToUtcMs(timeMatch[1], now) : now;
    const body = timeMatch ? timeMatch[2].trim() : clean;
    const place = findSitrepPlace(stripRegionPrefix(body));
    if (!place || !isControlledUkraineLocation(place.lat, place.lon)) continue;

    incidents.push({
      id: `sitrep-inc-${slugOf(place)}-${Math.floor(publishedAt / 60000)}`,
      publishedAt,
      place,
      rawText: body
    });
  }

  return { activeThreats, airForceMessages, incidents };
}
