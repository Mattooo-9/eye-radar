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
  deobfuscateCyrillic,
  findCityInText,
  findDynamicEnglishPlace,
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
  { re: /\bkhersonska\b/i, key: "kherson" },
  { re: /\bvilnyansk\b/i, key: "vilniansk" },
  { re: /\bpoznyaky\b|\bpozniaky\b/i, key: "pozniaky" },
  { re: /\bdarnytskyi\s+bridge\b/i, key: "darnytskyi_bridge" },
  { re: /\bvynohradar\b/i, key: "vynohradar" },
  { re: /\bpochaina\b/i, key: "pochaina" },
  { re: /\bpodil\b/i, key: "podil" },
  { re: /\bobolon\b/i, key: "obolon" },
  { re: /\btroieshchyna\b|\btroyeshchyna\b/i, key: "troieshchyna" },
  { re: /\bosokorky\b/i, key: "osokorky" },
  { re: /\bteremky\b/i, key: "teremky" },
  { re: /\bsviatoshyn\b|\bsvyatoshyn\b/i, key: "sviatoshyn" },
  { re: /\bborshchahivka\b/i, key: "borshchahivka" },
  { re: /\bzhuliany\b|\bzhulyany\b/i, key: "zhuliany" },
  { re: /\bvita-lytovska\b/i, key: "vita_lytovska" },
  { re: /\bolyshivka\b/i, key: "olyshivka" },
  { re: /\bmezhova\b/i, key: "mezhova" },
  { re: /\bdobropillya\b|\bdobropillia\b/i, key: "dobropillia" },
  { re: /\bmarganets\b/i, key: "marhanets" },
  { re: /\bvysokopillya\b|\bvysokopillia\b/i, key: "vysokopillia" },
  { re: /\barkhanhelske\b|\barkhangelske\b/i, key: "arkhanhelske" },
  { re: /\bkarnaukhivka\b/i, key: "karnaukhivka" },
  { re: /\bzachepylivka\b/i, key: "zachepylivka" },
  { re: /\bkamyanske\b|\bkamianske\b/i, key: "kamianske" },
  { re: /\bchechelnyk\b/i, key: "chechelnyk" },
  { re: /\bananiv\b|\bananyiv\b/i, key: "ananiv" },
  { re: /\bteplodar\b/i, key: "teplodar" },
  { re: /\bkrasyatychi\b|\bkrasiatychi\b/i, key: "krasiatychi" },
  { re: /\bshyriaieve\b|\bshyryayeve\b/i, key: "shyriaieve" },
  { re: /\bpobuzke\b|\bpobuzhke\b/i, key: "pobuzke" },
  { re: /\bsedniv\b|\bsednev\b/i, key: "sedniv" },
  { re: /\bkorsun-shevchenkivskyi\b|\bkorsun\b/i, key: "korsun_shevchenkivskyi" },
  { re: /\bpetropavlivka\b/i, key: "petropavlivka_dp" },
  { re: /\bverkhnodniprovsk\b/i, key: "verkhnodniprovsk" },
  { re: /\bkrynychky\b/i, key: "krynychky" },
  { re: /\btomakivka\b/i, key: "tomakivka" },
  { re: /\bbereznehuvate\b/i, key: "bereznehuvate" },
  { re: /\bnosivka\b/i, key: "nosivka" },
  { re: /\bhradyzk\b|\bgradyzk\b/i, key: "hradyzk" },
  { re: /\bslovechne\b/i, key: "slovechne" },
  { re: /\btsvitkove\b/i, key: "tsvitkove" },
  { re: /\bdubrovytsia\b|\bdubrovytsya\b/i, key: "dubrovytsia" },
  { re: /\bzarichne\b/i, key: "zarichne" },
  { re: /\bvolodymyrets\b/i, key: "volodymyrets" },
  { re: /\brafalivka\b/i, key: "rafalivka" },
  { re: /\bklesiv\b/i, key: "klesiv" },
  { re: /\bmanevychi\b/i, key: "manevychi" },
  { re: /\bliubeshiv\b|\blyubeshiv\b/i, key: "liubeshiv" },
  { re: /\bratne\b/i, key: "ratne" },
  { re: /\bshatsk\b/i, key: "shatsk" },
  { re: /\bliuboml\b|\blyuboml\b/i, key: "liuboml" },
  { re: /\bpoliske\b/i, key: "poliske" },
  { re: /\bluhyny\b/i, key: "luhyny" },
  { re: /\byemilchyne\b/i, key: "yemilchyne" },
  { re: /\bkhoroshiv\b/i, key: "khoroshiv" },
  { re: /\bpulyny\b/i, key: "pulyny" },
  { re: /\bcherniakhiv\b|\bchernyakhiv\b/i, key: "cherniakhiv" },
  { re: /\bromaniv\b/i, key: "romaniv" },
  { re: /\bliubar\b|\blyubar\b/i, key: "liubar" },
  { re: /\bruzhyn\b/i, key: "ruzhyn" },
  { re: /\bbaranivka\b/i, key: "baranivka" },
  { re: /\bbahacheve\b|\bvatutine\b/i, key: "bahacheve" },
  { re: /\bkhotyn\b/i, key: "khotyn" },
  { re: /\bsokyriany\b|\bsokyryany\b/i, key: "sokyriany" },
  { re: /\bkelmentsi\b/i, key: "kelmentsi" },
  { re: /\bnovodnistrovsk\b/i, key: "novodnistrovsk" },
  { re: /\bnovoselytsia\b|\bnovoselytsya\b/i, key: "novoselytsia" },
  { re: /\bstorozhynets\b/i, key: "storozhynets" },
  { re: /\bkitsman\b/i, key: "kitsman" },
  { re: /\bzastavna\b/i, key: "zastavna" },
  { re: /\bvyzhnytsia\b|\bvyzhnytsya\b/i, key: "vyzhnytsia" },
  { re: /\bputyla\b/i, key: "putyla" },
  { re: /\bhlyboka\b/i, key: "hlyboka" },
  { re: /\bhnivan\b/i, key: "hnivan" },
  { re: /\btyvriv\b/i, key: "tyvriv" }
];

function inferOblastHint(rawText: string): string | undefined {
  const m = rawText.match(/\b(Vinnytsia|Odesa|Sumy|Kharkiv|Chernihiv|Kyiv|Zhytomyr|Poltava|Cherkasy|Dnipropetrovsk|Zaporizhzhia|Mykolaiv|Kherson|Kirovohrad|Donetsk)\s+(?:region|oblast)\b/i);
  if (m) return m[1].toLowerCase();
  if (/вінницьк|вінниччин/iu.test(rawText)) return "vinnytsia";
  if (/сумськ|сумщин/iu.test(rawText)) return "sumy";
  return undefined;
}

function findSitrepPlace(text: string, oblastHint?: string): GeoPoint | null {
  if (oblastHint === "vinnytsia" && /\btrostianets|\btrostyanets|тростян/iu.test(text) && UKRAINE_CITIES.trostianets_vn) {
    return UKRAINE_CITIES.trostianets_vn;
  }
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
  const dynamicEn = findDynamicEnglishPlace(text);
  if (dynamicEn && !dynamicEn.isRegion) return dynamicEn;
  return bestRegion ?? dynamicEn;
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
  isInboundApproach?: boolean;
  isManeuvering?: boolean;
  isCircling?: boolean;
  isSubregionFallback?: boolean;
  isUnofficialMonitor?: boolean;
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

export interface UnresolvedSitrepPlace {
  nameEn: string;
  nameUk?: string;
  oblastHint?: string;
}

export interface ParsedAlertsSitrep {
  activeThreats: SitrepAirThreat[];
  airForceMessages: SitrepAirThreat[];
  incidents: SitrepIncident[];
  unresolvedPlaces?: UnresolvedSitrepPlace[];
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
// Negative lookahead prevents "from the north of Chernihiv region" or "з півночі Київщини"
// (which name geographic subregions!) from being misread as pure 180°/0°/270°/90° compass vectors!
const NO_OF = "(?!\\s+of\\b)";
const UK_NO_REG = "(?!\\s+(?:област|[а-яіїєґ'’-]+(?:щин|ччин|област|р-н|район)))";

const DIRECTION_RULES: Array<{ heading: number; re: RegExp }> = [
  {
    heading: 315,
    re: new RegExp(
      `from the south-?east\\b${NO_OF}|toward(?:s)? the north-?west\\b${NO_OF}|to the north-?west\\b${NO_OF}|north-?westward|north-?west(?:ern)?\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?north-?west\\b${NO_OF}|у\\s+північно-західному\\s+напрямку|на\\s+північний\\s+захід${UK_END}|з\\s+південного\\s+сходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 225,
    re: new RegExp(
      `from the north-?east\\b${NO_OF}|toward(?:s)? the south-?west\\b${NO_OF}|to the south-?west\\b${NO_OF}|south-?westward|south-?west(?:ern)?\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?south-?west\\b${NO_OF}|у\\s+південно-західному\\s+напрямку|на\\s+південний\\s+захід${UK_END}|з\\s+північного\\s+сходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 135,
    re: new RegExp(
      `from the north-?west\\b${NO_OF}|toward(?:s)? the south-?east\\b${NO_OF}|to the south-?east\\b${NO_OF}|south-?eastward|south-?east(?:ern)?\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?south-?east\\b${NO_OF}|у\\s+південно-східному\\s+напрямку|на\\s+південний\\s+схід${UK_END}|з\\s+північного\\s+заходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 45,
    re: new RegExp(
      `from the south-?west\\b${NO_OF}|toward(?:s)? the north-?east\\b${NO_OF}|to the north-?east\\b${NO_OF}|north-?eastward|north-?east(?:ern)?\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?north-?east\\b${NO_OF}|у\\s+північно-східному\\s+напрямку|на\\s+північний\\s+схід${UK_END}|з\\s+південного\\s+заходу${UK_END}`,
      "i"
    )
  },
  {
    heading: 270,
    re: new RegExp(
      `from the east\\b${NO_OF}|toward(?:s)? the west\\b${NO_OF}|to the west\\b${NO_OF}|westward|\\bwestern\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?west\\b${NO_OF}|course\\s+west\\b${NO_OF}|у\\s+західному\\s+напрямку|курс\\s+(?:на\\s+)?захід${UK_END}|на\\s+захід${UK_END}${UK_NO_REG}|зі\\s+сходу${UK_END}${UK_NO_REG}|з\\s+сходу${UK_END}${UK_NO_REG}`,
      "i"
    )
  },
  {
    heading: 90,
    re: new RegExp(
      `from the west\\b${NO_OF}|toward(?:s)? the east\\b${NO_OF}|to the east\\b${NO_OF}|eastward|\\beastern\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?east\\b${NO_OF}|course\\s+east\\b${NO_OF}|у\\s+східному\\s+напрямку|курс\\s+(?:на\\s+)?схід${UK_END}|на\\s+схід${UK_END}${UK_NO_REG}|із\\s+заходу${UK_END}${UK_NO_REG}|з\\s+заходу${UK_END}${UK_NO_REG}`,
      "i"
    )
  },
  {
    heading: 180,
    re: new RegExp(
      `from the north\\b${NO_OF}|toward(?:s)? the south\\b${NO_OF}|to the south\\b${NO_OF}|southward|\\bsouthern\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?south\\b${NO_OF}|course\\s+south\\b${NO_OF}|у\\s+південному\\s+напрямку|курс\\s+(?:на\\s+)?південн?(?:ий|ь)${UK_END}|на\\s+південь${UK_END}${UK_NO_REG}|з\\s+півночі${UK_END}${UK_NO_REG}|із\\s+півночі${UK_END}${UK_NO_REG}`,
      "i"
    )
  },
  {
    heading: 0,
    re: new RegExp(
      `from the south\\b${NO_OF}|from the (?:waters of the )?black sea|from the black sea waters|from the sea\\b|toward(?:s)? the north\\b${NO_OF}|to the north\\b${NO_OF}|northward|\\bnorthern\\s+(?:direction|course)|heading\\s+(?:toward(?:s)?\\s+(?:the\\s+)?)?north\\b${NO_OF}|course\\s+north\\b${NO_OF}|у\\s+північному\\s+напрямку|курс\\s+(?:на\\s+)?північ(?:ний)?${UK_END}|на\\s+північ${UK_END}${UK_NO_REG}|з\\s+півдня${UK_END}${UK_NO_REG}|із\\s+півдня${UK_END}${UK_NO_REG}|з\\s+акваторії\\s+чорного\\s+моря|з\\s+моря${UK_END}`,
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
function extractOriginAndDestination(text: string, oblastHint?: string): {
  origin?: GeoPoint;
  destination?: GeoPoint;
  destinationIsOblast?: boolean;
} {
  let origin: GeoPoint | undefined;
  let destination: GeoPoint | undefined;
  let destinationIsOblast = false;
  const hint = oblastHint ?? inferOblastHint(text);

  const originMatch = text.match(
    /(?:\b(?:over|past|passed|near|at|in\s+the\s+area\s+of)\s+(?:the\s+city\s+of\s+|n\.p\.\s*|m\.\s*|smt\s*)?([A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+)?)|(?:повз|над|біля|поблизу)\s+(?:м\.\s*|смт\s*)?([А-ЯІЇЄҐ][А-ЯІЇЄҐа-яіїєґ'’-]+(?:\s+[А-ЯІЇЄҐ][А-ЯІЇЄҐа-яіїєґ'’-]+)?))/u
  );
  if (originMatch) {
    const rawOriginToken = (originMatch[1] || originMatch[2] || "").trim();
    const cleanOrigin = rawOriginToken
      .replace(/\s+(?:in|heading|moving|toward|towards|course|from|курсом|в|у|на|та|і)\b.*$/iu, "")
      .trim();
    const p = findSitrepPlace(cleanOrigin, hint);
    if (p && !p.isRegion) origin = p;
  }

  const destMatch = text.match(
    /(?:heading\s+toward(?:s)?|moving\s+toward(?:s)?|course\s+toward(?:s)?|toward(?:s)?|курсом\s+на|у\s+напрямку|в\s+напрямку|(?:бпла|дрон[иів]?|ракет[аи]?|каб[иів]?|ціл[ьі])\s+на)\s+([^.,;—–|➡️()]+)/iu
  );
  if (destMatch) {
    const rawDest = destMatch[1].trim();
    const isSlashPair = /^[A-Za-z'’-]+\s*\/\s*[A-Za-z'’-]+/.test(rawDest);
    destinationIsOblast =
      (/\b(?:region|oblast)\b/i.test(rawDest) && !/\bin\s+(?:the\s+)?[A-Z][a-z'’-]+\s+(?:region|oblast)\b/i.test(rawDest)) ||
      /(?:ська\s+область|щина)\b/u.test(rawDest);
    // Exclude "in <Oblast> region" tail so "toward Pivdenne in Odesa region" resolves to Pivdenne, never Odesa
    const destClause = rawDest
      .replace(/\bthe city of\b/gi, " ")
      .replace(/\bin\s+(?:the\s+)?[A-Z][a-z'’-]+\s+(?:region|oblast)\b.*$/i, "")
      .replace(/\band\s+toward(?:s)?\b.*$/i, "")
      .trim();
    if (destClause && !isSlashPair) {
      const d = findSitrepPlace(destClause, hint);
      if (d) destination = d;
    }
  }

  return { origin, destination, destinationIsOblast };
}

const CROSS_BORDER_LAUNCH_COORDS: Array<{ re: RegExp; lat: number; lon: number }> = [
  { re: /\bbryansk|\bbriansk|брянськ/i, lat: 52.85, lon: 34.10 },
  { re: /\bkursk|курськ/i, lat: 51.73, lon: 36.19 },
  { re: /\bbelgorod|бєлгород|белгород/i, lat: 50.60, lon: 36.59 },
  { re: /\boryol|\borel|орлов/i, lat: 52.97, lon: 36.06 },
  { re: /\bmillerovo|міллеров/i, lat: 48.92, lon: 40.40 },
  { re: /\bprimorsko-akhtarsk|приморсько-ахтарськ/i, lat: 46.05, lon: 38.17 },
  { re: /\bcrimea|\bchauda|крим|чауда/i, lat: 45.15, lon: 35.80 }
];

function resolveSubregionCoords(clause: string): { lat: number; lon: number } | null {
  for (const cb of CROSS_BORDER_LAUNCH_COORDS) {
    if (cb.re.test(clause)) return { lat: cb.lat, lon: cb.lon };
  }
  const base = findSitrepPlace(clause);
  if (!base) return null;
  let dLat = 0;
  let dLon = 0;
  if (/\bnorth(?:-?east|-?west)?\s+of\b|\bnorthern\b|(?:^|[^а-яіїєґ'’])північ|півноч/i.test(clause)) dLat += 0.55;
  if (/\bsouth(?:-?east|-?west)?\s+of\b|\bsouthern\b|(?:^|[^а-яіїєґ'’])(?:півдн|півден(?!не(?=$|[^а-яіїєґ'’])))/i.test(clause)) dLat -= 0.55;
  if (/\beast\s+of\b|\beastern\b|(?:^|[^а-яіїєґ'’])(?:схід|сход)/i.test(clause)) dLon += 0.70;
  if (/\bwest\s+of\b|\bwestern\b|(?:^|[^а-яіїєґ'’])(?:захід|заход)/i.test(clause)) dLon -= 0.70;
  return { lat: base.lat + dLat, lon: base.lon + dLon };
}

/**
 * Extracts ordered place mentions in short Air Force waypoint dispatches such as:
 * "Vynohradar Pochaina", "Pochaina Podil", "Podil Darnytskyi Bridge", "Darnytskyi Bridge Poznyaky".
 */
function extractOrderedPlaces(text: string): GeoPoint[] {
  const hits: Array<{ idx: number; len: number; point: GeoPoint }> = [];
  for (const entry of ENGLISH_CITY_ENTRIES) {
    if (entry.point.isRegion) continue;
    const m = entry.pattern.exec(text);
    if (m) hits.push({ idx: m.index, len: entry.len, point: entry.point });
  }
  for (const alias of ENGLISH_TRANSLIT_ALIASES) {
    const pt = UKRAINE_CITIES[alias.key];
    if (!pt || pt.isRegion) continue;
    const m = alias.re.exec(text);
    if (m) hits.push({ idx: m.index, len: m[0].length, point: pt });
  }
  hits.sort((a, b) => a.idx - b.idx || b.len - a.len);
  const deduped: GeoPoint[] = [];
  let lastEnd = -1;
  for (const h of hits) {
    if (h.idx < lastEnd) continue;
    if (deduped.length === 0 || deduped[deduped.length - 1].nameUk !== h.point.nameUk) {
      deduped.push(h.point);
      lastEnd = h.idx + h.len;
    }
  }
  return deduped;
}

/**
 * Extracts the explicit flight heading (degrees 0..359) from Air Force phrasing (English & Ukrainian).
 * Never fabricates a default and never computes a backward bearing when `originPlace` is itself a destination.
 */
export function parseEnglishAirForceDirection(
  text: string,
  originPlace?: GeoPoint | null,
  oblastHint?: string
): number | undefined {
  for (const rule of DIRECTION_RULES) {
    if (rule.re.test(text)) return rule.heading;
  }

  // Subregion-to-subregion / cross-border corridor — English AND Ukrainian:
  // e.g. "from the north of Chernihiv region to the north of Kyiv region",
  //      "Реактивний БпЛА з півночі Київщини курсом на Житомирщину"
  const corridorMatches = [
    ...text.matchAll(
      /\bfrom\s+([^.;|➡️]+?)\s+(?:➡️\s*)?(?:heading\s+)?(?:toward(?:s)?|to)\s+([^.;|➡️]+)/gi
    ),
    ...text.matchAll(
      /(?:^|\s)(?:із|зі|з)\s+([^.;|➡️]+?)\s+(?:➡️\s*)?(?:курсом\s+на|[ву]\s+напрямку|на)\s+([^.;|➡️]+)/giu
    )
  ];
  if (corridorMatches.length > 0) {
    // Pick the most recent / specific corridor segment in multi-hop notes
    const lastSeg = corridorMatches[corridorMatches.length - 1];
    const fromPt = resolveSubregionCoords(lastSeg[1]);
    const toPt = resolveSubregionCoords(lastSeg[2]);
    if (
      fromPt &&
      toPt &&
      (Math.abs(fromPt.lat - toPt.lat) > 0.02 || Math.abs(fromPt.lon - toPt.lon) > 0.02)
    ) {
      return Math.round(calculateBearing(fromPt.lat, fromPt.lon, toPt.lat, toPt.lon)) % 360;
    }
  }

  if (!originPlace) return undefined;

  // Guard against multi-destination lists ("toward Balakliia and toward Zlatopil"):
  // if `originPlace` is itself only mentioned after "toward", it is a destination, not the launch/origin point!
  if (isPlaceMentionedOnlyAsDestination(text, originPlace)) {
    return undefined;
  }

  const { destination } = extractOriginAndDestination(text, oblastHint ?? originPlace.oblast?.toLowerCase());
  if (!destination || destination.nameUk === originPlace.nameUk) return undefined;
  if (Math.abs(destination.lat - originPlace.lat) < 0.005 && Math.abs(destination.lon - originPlace.lon) < 0.005) {
    return undefined;
  }
  return Math.round(calculateBearing(originPlace.lat, originPlace.lon, destination.lat, destination.lon)) % 360;
}

export function classifySitrepWeapon(text: string): { trackType: TrackType; modelUk: string } {
  const t = deobfuscateCyrillic(text).toLowerCase();
  if (/кинджал|kinzhal|х-47/i.test(t)) {
    return { trackType: "munition", modelUk: "Кинджал (аеробалістична ракета)" };
  }
  if (/циркон|zircon/i.test(t)) {
    return { trackType: "munition", modelUk: "Циркон (гіперзвукова ракета)" };
  }
  if (/іскандер-?м|iskander-?m|kn-23/i.test(t)) {
    return { trackType: "munition", modelUk: "Іскандер-М (балістична ракета)" };
  }
  if (/іскандер-?к|iskander-?k/i.test(t)) {
    return { trackType: "munition", modelUk: "Іскандер-К (крилата ракета)" };
  }
  if (/ballistic|iskander|aeroballistic|баліст|іскандер|(?:^|[^а-яіїєґa-z0-9])с-?300(?=$|[^а-яіїєґa-z0-9])|(?:^|[^а-яіїєґa-z0-9])с-?400(?=$|[^а-яіїєґa-z0-9])/i.test(t)) {
    return { trackType: "munition", modelUk: "Балістична ракета" };
  }
  if (/калібр|kalibr/i.test(t)) {
    return { trackType: "munition", modelUk: "Калібр (крилата ракета)" };
  }
  if (/х-101|х-555|kh-101|kh-555/i.test(t)) {
    return { trackType: "munition", modelUk: "Х-101 / Х-555 (крилата ракета)" };
  }
  if (/х-59|х-69|kh-59|kh-69/i.test(t)) {
    return { trackType: "munition", modelUk: "Х-59 / Х-69 (керована авіаракета)" };
  }
  if (/х-22|х-32|kh-22|kh-32/i.test(t)) {
    return { trackType: "munition", modelUk: "Х-22 / Х-32 (надзвукова ракета)" };
  }
  if (/онікс|onyx/i.test(t)) {
    return { trackType: "munition", modelUk: "Онікс (протикорабельна ракета)" };
  }
  if (/геран[ьі]?\s*-?\s*5(?!\d)|geran\s*-?\s*5(?!\d)/i.test(t)) {
    return { trackType: "uav", modelUk: "Герань-5 (реактивний БпЛА)" };
  }
  if (/геран[ьі]?\s*-?\s*4(?!\d)|geran\s*-?\s*4(?!\d)/i.test(t)) {
    return { trackType: "uav", modelUk: "Герань-4 (ударний БпЛА)" };
  }
  if (/геран[ьі]?\s*-?\s*3(?!\d)|geran\s*-?\s*3(?!\d)|shahed\s*-?\s*238|шахед\s*-?\s*238/i.test(t)) {
    return { trackType: "uav", modelUk: "Герань-3 / Shahed-238 (реактивний БпЛА)" };
  }
  if (/геран[ьі]?\s*-?\s*2(?!\d)|geran\s*-?\s*2(?!\d)|shahed\s*-?\s*136|шахед\s*-?\s*136/i.test(t)) {
    return { trackType: "uav", modelUk: "Герань-2 / Shahed-136 (ударний БпЛА)" };
  }
  if (text.includes("🚀") || /cruise missile|high-speed target|missile|ракет/i.test(t)) {
    return { trackType: "munition", modelUk: "Крилата ракета" };
  }
  if (text.includes("💣") || /guided aerial bomb|glide bomb|gliding bomb|\bkab\b|umpk|(?:^|[^а-яіїєґ'’])каб(?:а|у|и|ів|ом|ами|ах)?(?=$|[^а-яіїєґ'’])|умпк|авіабомб/i.test(t)) {
    return { trackType: "bomb", modelUk: "КАБ / УМПК" };
  }
  if (/гербер|gerbera/i.test(t)) {
    return { trackType: "uav", modelUk: "Гербера (БпЛА / імітатор)" };
  }
  if (/пароді|parodia/i.test(t)) {
    return { trackType: "uav", modelUk: "Пародія (БпЛА-імітатор)" };
  }
  if (/італмас|italmas/i.test(t)) {
    return { trackType: "uav", modelUk: "Італмас (ударний БпЛА)" };
  }
  if (/бм-?35|bm-?35/i.test(t)) {
    return { trackType: "uav", modelUk: "БМ-35 (ударний БпЛА)" };
  }
  if (/молні|молния|molniya/i.test(t)) {
    return { trackType: "uav", modelUk: "Молнія (ударний БпЛА)" };
  }
  if (/ланцет|lancet/i.test(t)) {
    return { trackType: "uav", modelUk: "Ланцет (баражуючий боєприпас)" };
  }
  if (text.includes("🏍") || /jet-powered|jet uav|jet drone|turbojet|реактив/i.test(t)) {
    return { trackType: "uav", modelUk: "Реактивний БпЛА" };
  }
  if (/орлан|orlan/i.test(t)) {
    return { trackType: "uav", modelUk: "Орлан-10 (розвідувальний БпЛА)" };
  }
  if (/supercam|суперкам/i.test(t)) {
    return { trackType: "uav", modelUk: "Supercam (розвідувальний БпЛА)" };
  }
  if (/zala/i.test(t)) {
    return { trackType: "uav", modelUk: "ZALA (розвідувальний БпЛА)" };
  }
  if (text.includes("🛸") || /reconnaissance|recon\s+uav|recon\s+drone|розвід/i.test(t)) {
    return { trackType: "uav", modelUk: "Розвідувальний БпЛА" };
  }
  if (/шахед|shahed|геран[ьі]?|geran/i.test(t)) {
    return { trackType: "uav", modelUk: "Ударний БпЛА типу Герань / Shahed" };
  }
  if (text.includes("🛵") || /attack drone|strike drone|\buav\b|drone|бпла|дрон/i.test(t)) {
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
const COURSE_CHANGE_RE =
  /(?:змінив|змінює|змінили|повернув|повернули|розвернув(?:ся|ся)?|changed\s+course|changing\s+course|altered\s+course|turned|turning)\s+(?:курс\s+)?(?:на|у\s+напрямку|в\s+напрямку|toward(?:s)?|to)\s+([^.;|➡️()]+)/iu;
const MANEUVER_OR_CIRCLING_RE =
  /кружляє|кружляють|маневрує|маневрують|нарізає\s+кола|змінює\s+напрямок|постійно\s+змінює|circling|maneuvering|manoeuvring|looping|weaving/iu;

function extractCourseChangeOutcome(
  text: string,
  originPlace: GeoPoint,
  oblastHint?: string
): { isManeuvering: boolean; isCircling: boolean; turnHeading?: number; turnDestination?: GeoPoint } {
  const clean = text.trim();
  const turnMatch = clean.match(COURSE_CHANGE_RE);
  const hasCirclingCue = MANEUVER_OR_CIRCLING_RE.test(clean);
  const isManeuvering = Boolean(turnMatch) || hasCirclingCue;
  if (!turnMatch) {
    return { isManeuvering, isCircling: hasCirclingCue };
  }
  const postTurnClause = turnMatch[1].trim();
  const turnHeading = parseEnglishAirForceDirection(`heading toward ${postTurnClause}`, originPlace, oblastHint);
  const { destination, destinationIsOblast } = extractOriginAndDestination(
    `heading toward ${postTurnClause}`,
    oblastHint ?? originPlace.oblast?.toLowerCase()
  );
  const turnDestination =
    !destinationIsOblast && destination && !destination.isRegion && destination.nameUk !== originPlace.nameUk
      ? destination
      : undefined;
  return {
    isManeuvering: true,
    isCircling: hasCirclingCue && typeof turnHeading !== "number" && !turnDestination,
    turnHeading,
    turnDestination
  };
}
function isApproachingPlaceDirectly(
  cleanText: string,
  place: GeoPoint,
  parsedOrigin: GeoPoint | undefined,
  parsedDest: GeoPoint | undefined,
  isSeaApproach: boolean
): boolean {
  if (isSeaApproach) return true;
  if (parsedOrigin || RECON_OR_LOITER_RE.test(cleanText)) return false;
  if (parsedDest && !parsedDest.isRegion && parsedDest.nameUk === place.nameUk) {
    return true;
  }
  if (
    /\b(?:approaching\s+(?:the\s+city|m\.)|toward(?:s)?\s+the\s+city)\b|(?:на|курсом\s+на|[ву]\s+напрямку)\s+міст[оа]|(?:бпла|дрон[иів]?|ракет[аи]?|каб[иів]?|ціл[ьі])\s+на\s+місто/iu.test(
      cleanText
    )
  ) {
    return true;
  }
  return isPlaceMentionedOnlyAsDestination(cleanText, place);
}

const INBOUND_APPROACH_RE =
  /(?:\b(?:heading\s+toward(?:s)?|approaching|toward(?:s)?\s+the\s+city|to\s+[A-Z][a-z'’-]+)|курсом\s+на|наближа|[ву]\s+напрямку|напрямок\s*[—–-]|вектор\s*[—–-]|(?:бпла|дрон[иів]?|ракет[аи]?|каб[иів]?|ціл[ьі])\s+на\s+[А-ЯІЇЄҐ])/iu;
const RECON_OR_LOITER_RE =
  /\bactivity\s+of\s+reconnaissance|\breconnaissance\s+uav\b|активність\s+розвід|\bover\s+the\s+city\b|над\s+містом/iu;
const BOILERPLATE_THREAT_SIREN_RE =
  /\b(?:the\s+threat\s+of\s+using\s+(?:uavs?|attack\s+drones?|strike\s+drones?|unmanned\s+aerial\s+vehicles?|guided\s+aerial\s+bombs?|aerial\s+bombs?|ballistic\s+weapons?|aviation\s+strike\s+assets?)|загроза\s+застосування\s+(?:бпла|ударних\s+бпла|каб|авіаційних\s+засобів|балістичного))(?:\s+in\s+(?:the\s+)?[a-z'’-]+(?:\s+(?:region|oblast|direction|sector|area))?)?\s*[.!]*\s*$/iu;
const LIFTED_NOTICE_RE =
  /\bhas\s+been\s+lifted\b|\bno\s+further\s+sightings\b|відбій|загроз[уа]\s+скасовано/i;
const ADVISORY_OR_AFTERMATH_RE =
  /\bhave\s+been\s+dropped\b|\bbombs\s+are\s+falling\b|\bbombers\s+are\s+heading\b|\bcontrolled\s+aerial\s+bombardment\b|\bincreased\s+activity\s+of\s+enemy\s+tactical\s+aviation\b|\bthreat\s+of\s+the\s+use\s+of\s+(?:aviation|ballistic)\b/i;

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
    stems.push(stem, `${stem}і`, `${stem}и`, `${stem}а`, `${stem}ова`, `${stem}ів`, `${stem}ка`);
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
  const unresolvedPlaces: UnresolvedSitrepPlace[] = [];
  const seenUnresolved = new Set<string>();

  if (!markdown || markdown.length < 100) {
    return { activeThreats, airForceMessages, incidents, unresolvedPlaces };
  }

  // 1. Section 6: LAST THREAT MESSAGES (parsed first for §4 enrichment, minute-by-minute urban waypoint chains & lift suppression)
  const sec6 = extractSection(markdown, "## 6. LAST THREAT MESSAGES");
  const sec6Bodies: Array<{ publishedAt: number; body: string }> = [];
  let ballisticLiftedAt = 0;
  // Section 6 is ordered newest-first; assign sub-minute sequence offsets so same-minute hops ("19:48 Vynohradar Pochaina" -> "19:48 Pochaina Podil") preserve exact flight order!
  const sec6Lines = coalesceBullets(sec6);
  let recentSec6JetAt = 0;
  for (const rawL of sec6Lines) {
    if (/jet-powered|jet drone|jet uav|🏍|реактив/i.test(rawL)) {
      const tm = rawL.replace(/\*\*/g, "").match(/(\d{1,2}:\d{2})/);
      if (tm) recentSec6JetAt = Math.max(recentSec6JetAt, parseKyivTimeToUtcMs(tm[1], now));
    }
  }

  for (let idx = 0; idx < sec6Lines.length; idx++) {
    const line = sec6Lines[idx];
    if (/\bNSTR\b/i.test(line)) continue;
    const clean = stripMarkdownLinks(line.slice(2)).replace(/\*\*/g, "");
    const m = clean.match(/^(\d{1,2}:\d{2})\s*[—–·-]\s*([^:]+):\s*(.+)$/);
    if (!m) continue;

    const timeStr = m[1];
    const isUnofficialMonitor = /\bunofficial\b/i.test(m[2]);
    const sourceRaw = m[2].replace(/,\s*official/i, "").replace(/,\s*unofficial.*$/i, "").trim();
    const fullBody = m[3].replace(/\s*\|\s*/g, " ").trim();
    const basePublishedAt = parseKyivTimeToUtcMs(timeStr, now);

    // Split concatenated multi-oblast §6 dispatches (e.g. "... з півночі Сумщина: ... Чернігівщина: ... Чернігівщина: ...")
    const splitBodies = fullBody
      .split(/(?=(?:^|\s)[А-ЯІЇЄҐ][а-яіїєґ'’-]+(?:щина|ччина)\s*:|\b[A-Z][a-z'’-]+\s+(?:region|oblast)\s*:)/gu)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6);

    for (let subIdx = 0; subIdx < splitBodies.length; subIdx++) {
      const body = splitBodies[subIdx];
      // Preserve sub-minute chronological order within same HH:MM bullet
      const publishedAt = Math.max(0, basePublishedAt - (idx * 10 + subIdx) * 200);

      if (/ballistic.*lifted|відбій.*баліст/i.test(body)) {
        ballisticLiftedAt = Math.max(ballisticLiftedAt, basePublishedAt);
        continue;
      }
      if (
        LIFTED_NOTICE_RE.test(body) ||
        ADVISORY_OR_AFTERMATH_RE.test(body) ||
        /explosions\s+(?:have\s+been\s+reported|in\s+the)/i.test(body)
      ) {
        continue;
      }

      sec6Bodies.push({ publishedAt: basePublishedAt, body });

      const oblastHintSec6 = inferOblastHint(body);
      const rawPlaceBody = stripRegionPrefix(body);
      const nonRegionBody = rawPlaceBody.replace(
        /\b(?:in\s+(?:the\s+)?|of\s+(?:the\s+)?)?(?:northern|southern|eastern|western|central)?\s*[A-Z][a-z'’-]+\s+(?:region|oblast)\b/gi,
        " "
      );
      const allowRegionalLaunchFallback = /\blaunches\s+of\s+guided\s+aerial\s+bombs\b/i.test(rawPlaceBody);
      const placeText =
        findSitrepPlace(nonRegionBody, oblastHintSec6) || !allowRegionalLaunchFallback
          ? nonRegionBody
          : rawPlaceBody;
      const orderedPlaces = extractOrderedPlaces(placeText);
      const { origin, destination, destinationIsOblast } = extractOriginAndDestination(rawPlaceBody, oblastHintSec6);

      // Compact waypoint pair ("Vynohradar Pochaina" or "Podil Darnytskyi Bridge") without explicit prepositions:
      // the drone just moved from orderedPlaces[0] -> orderedPlaces[1], so current position = orderedPlaces[1]!
      const isBareWaypointPair =
        !origin &&
        !destination &&
        orderedPlaces.length >= 2 &&
        placeText.trim().split(/\s+/).length <= 8 &&
        !/\b(?:heading|toward|towards|past|passed|approaching|from|over)\b/i.test(placeText);

      let primaryPlace = isBareWaypointPair
        ? orderedPlaces[orderedPlaces.length - 1]
        : (origin ?? findSitrepPlace(placeText, oblastHintSec6));
      let sec6SubregionFallback = false;
      const isGenericSeaApproach = primaryPlace?.name === "Black Sea Approach";
      if (!primaryPlace || primaryPlace.isRegion || isGenericSeaApproach) {
        const isCoastalOrSubregionEntry =
          /(?:з\s+акваторії\s+чорного\s+моря|з\s+моря|black\s+sea|на\s+(?:південь|північ|схід|захід)\s+області|(?:north|south|east|west)\s+of\s+[a-z]+)/iu.test(
            body
          );
        if (isCoastalOrSubregionEntry) {
          const headerRegionMatch = body.match(/^([А-ЯІЇЄҐ][а-яіїєґ'’-]+(?:щина|ччина|ська\s+область))\s*:/iu);
          const regionAnchor = headerRegionMatch
            ? findSitrepPlace(headerRegionMatch[1], oblastHintSec6)
            : findSitrepPlace(body, oblastHintSec6);
          const subCoords = regionAnchor?.isRegion
            ? resolveSubregionCoords(`${regionAnchor.nameUk} ${body.replace(/чорного\s+моря/giu, "")}`)
            : resolveSubregionCoords(body);
          if (subCoords && isControlledUkraineLocation(subCoords.lat, subCoords.lon)) {
            primaryPlace = {
              name: regionAnchor?.name || oblastHintSec6 || "Ukraine Coastal Sector",
              nameUk: regionAnchor?.nameUk || "Південь / Морський напрямок",
              lat: subCoords.lat,
              lon: subCoords.lon,
              oblast: regionAnchor?.oblast
            };
            sec6SubregionFallback = true;
          }
        }
      }
      if (!primaryPlace || primaryPlace.isRegion || !isControlledUkraineLocation(primaryPlace.lat, primaryPlace.lon)) continue;

      // Multi-city plural Air Force dispatches ("реактивні БпЛА на Конотоп, Тростянець", "курсом на Ніжин, Ічню, Парафіївку", "drones over Dnipro and Zaporizhzhia"):
      // when plural threats list 2+ distinct cities separated by commas or та/і/and, emit each city!
      const targetPlaces: GeoPoint[] = [primaryPlace];
      if (
        !isBareWaypointPair &&
        /(?:над|over|на|курсом\s+на|[ву]\s+напрямку|toward(?:s)?)\s+.+?(?:\s+(?:та|і|and)\s+|,\s*)/iu.test(placeText) &&
        /(?:реактивні|бпла|дрони|ракети|drones|uavs|missiles)/iu.test(body)
      ) {
        const clauses = placeText.split(/\s+(?:та|і|and)\s+|,\s*/iu).map((s) => s.trim()).filter(Boolean);
        for (const cl of clauses) {
          const extra = findSitrepPlace(cl, oblastHintSec6);
          if (
            extra &&
            !extra.isRegion &&
            isControlledUkraineLocation(extra.lat, extra.lon) &&
            !targetPlaces.some((p) => p.nameUk === extra.nameUk)
          ) {
            targetPlaces.push(extra);
          }
        }
      }

      let { trackType, modelUk } = classifySitrepWeapon(body);
      if (isBareWaypointPair && modelUk === "Повітряна ціль (ПС ЗСУ)") {
        // Inherit active jet-UAV or strike-UAV wave context within 12 minutes
        modelUk = recentSec6JetAt > 0 && Math.abs(recentSec6JetAt - basePublishedAt) <= 12 * 60_000
          ? "Реактивний БпЛА"
          : "Ударний БпЛА";
        trackType = "uav";
      }

      for (const place of targetPlaces) {
        const cleanSec6PlaceText = stripRegionPrefix(rawPlaceBody);
        const sec6Maneuver = !isBareWaypointPair
          ? extractCourseChangeOutcome(cleanSec6PlaceText, place, oblastHintSec6)
          : { isManeuvering: false, isCircling: false, turnHeading: undefined, turnDestination: undefined };
        const heading = isBareWaypointPair
          ? Math.round(
              calculateBearing(
                orderedPlaces[orderedPlaces.length - 2].lat,
                orderedPlaces[orderedPlaces.length - 2].lon,
                place.lat,
                place.lon
              )
            ) % 360
          : (sec6Maneuver.turnHeading ?? parseEnglishAirForceDirection(placeText, place, oblastHintSec6));

        const resolvedSec6Dest =
          sec6Maneuver.turnDestination ??
          (!isBareWaypointPair &&
          targetPlaces.length === 1 &&
          !destinationIsOblast &&
          destination &&
          !destination.isRegion &&
          destination.nameUk !== place.nameUk
            ? destination
            : undefined);
        const isCirclingSec6 = sec6Maneuver.isCircling && typeof heading !== "number" && !resolvedSec6Dest;
        const isInboundSec6 =
          !isBareWaypointPair &&
          !sec6SubregionFallback &&
          !isCirclingSec6 &&
          targetPlaces.length === 1 &&
          INBOUND_APPROACH_RE.test(cleanSec6PlaceText) &&
          isApproachingPlaceDirectly(
            cleanSec6PlaceText,
            place,
            origin,
            destinationIsOblast ? undefined : (sec6Maneuver.turnDestination ?? destination),
            false
          );

        airForceMessages.push({
          id: `sitrep-af-${slugOf(place)}-${Math.floor(basePublishedAt / 60000)}-${idx}-${subIdx}`,
          publishedAt,
          trackType,
          modelUk,
          place,
          destinationPlace: resolvedSec6Dest,
          heading,
          isTrackedTarget: true,
          isInboundApproach: isInboundSec6,
          isManeuvering: sec6Maneuver.isManeuvering,
          isCircling: isCirclingSec6,
          isSubregionFallback: sec6SubregionFallback,
          isUnofficialMonitor,
          rawText: `${timeStr} · ${sourceRaw}: ${body}`,
          sourceLabel: sourceRaw || "Повітряні сили ЗСУ",
          section: "air_force_dispatch"
        });
      }
    }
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

    const overPrimaryName = overClause.replace(/\([^)]*\)/g, " ").trim();
    const isForeignLaunchOblast =
      overPrimaryName && /брянськ|briansk|bryansk|курськ|kursk|бєлгород|belgorod/i.test(overPrimaryName);
    if (isForeignLaunchOblast) {
      continue;
    }
    const isOverOblastSummary = Boolean(overPrimaryName && /\b(?:oblast|region)\b|область/i.test(overPrimaryName));
    // Oblast-level summary duplicates are skipped UNLESS the row is a tracked city approach ("approaching Zaporizhzhia from the south")
    // that explicitly names a controlled city (not "<Name> region/oblast")!
    if (isOverOblastSummary) {
      const hasTrackedInRow = /\(\d+\s+tracked\)/i.test(clean);
      const isDirectApproach =
        /\bapproaching\s+[A-Z][a-z'’-]+/i.test(noteText) ||
        /\b(?:heading|moving|flying|on\s+a\s+course)\s+toward(?:s)?\s+(?:the\s+city|[A-Z][a-z'’-]+)/i.test(noteText) ||
        /[А-ЯІЇЄҐ][а-яіїєґ'’-]+\s*:\s*[^|]*?(?:[ву]\s+напрямку\s+міста|курсом\s+на\s+місто|на\s+місто)/iu.test(noteText) ||
        /(?:курсом\s+на|[ву]\s+напрямку|(?:бпла|дрон[иів]?|ракет[аи]?)\s+на)\s+[А-ЯІЇЄҐ][а-яіїєґ'’-]+/iu.test(noteText);
      if (!hasTrackedInRow || !isDirectApproach) {
        continue;
      }
    }

    const oblastHintSec4 = inferOblastHint(body);
    let place: GeoPoint | null = null;
    let isSeaApproach = false;
    if (isOverOblastSummary) {
      const cleanedApproach = stripRegionPrefix(noteText).replace(
        /\b(?:northern|southern|eastern|western|central)?\s*[A-Z][a-z'’-]+\s+(?:region|oblast)\b/gi,
        " "
      );
      place = findSitrepPlace(cleanedApproach, oblastHintSec4);
    } else if (overClause && /чорне море|chorne more|азовське море|azov sea/i.test(overClause)) {
      // Coastal sea approach: keep ONLY if the note names a specific controlled Ukrainian coastal town (e.g. "toward Pivdenne from the sea")
      const { destination: coastalTarget } = extractOriginAndDestination(stripRegionPrefix(noteText), oblastHintSec4);
      if (coastalTarget && !coastalTarget.isRegion && isControlledUkraineLocation(coastalTarget.lat, coastalTarget.lon)) {
        place = coastalTarget;
        isSeaApproach = true;
      } else {
        continue;
      }
    } else {
      // Frontline KAB border guard: "guided aerial bombs (KAB) to Donetsk region ... toward eastern Dnipropetrovsk region"
      // tagged as `over Dniprovskyi raion` belongs at the eastern Dnipropetrovsk border (Mezhova), NEVER Dnipro city center!
      if (
        overClause &&
        /dniprovskyi\s+raion|дніпровський\s+район/i.test(overClause) &&
        /eastern\s+dnipropetrovsk/i.test(noteText)
      ) {
        place = UKRAINE_CITIES.mezhova;
      } else {
        place = overClause
          ? findSitrepPlace(expandHromadaAndRaionStems(overClause), oblastHintSec4)
          : findSitrepPlace(stripRegionPrefix(body), oblastHintSec4);
      }

      // Raion header disambiguation: alerts.in.ua sometimes tags "Kharkiv region: jet-powered drones towards Balakliia, Izyum"
      // as `over Kharkivskyi raion` because of the "Kharkiv region:" prefix. If `overClause` is a raion and the stripped note
      // names a specific settlement in the same oblast while NOT mentioning `place`, anchor at that named settlement instead!
      if (place && overClause && /\braion\b|район/i.test(overClause)) {
        // Strip "<Name> region/oblast" phrases so "heading toward Chernihiv region" never relocates a raion-level
        // contact (e.g. Nizhynskyi raion) onto the oblast-capital city.
        const noteNoRegion = stripRegionPrefix(noteText).replace(
          /\b(?:in\s+(?:the\s+)?|of\s+(?:the\s+)?)?(?:northern|southern|eastern|western|central)?\s*[A-Z][a-z'’-]+\s+(?:region|oblast)\b/gi,
          " "
        );
        if (!textMentionsPlace(noteNoRegion, place)) {
          const explicitInNote = findSitrepPlace(noteNoRegion, oblastHintSec4);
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
    let isSubregionFallback = false;
    const hasTrackedInRow = /\(\d+\s+tracked\)/i.test(clean);
    if (!place && hasTrackedInRow && overClause && !isOverOblastSummary) {
      const nameEn = overPrimaryName.replace(/^(?:m\.|s\.|smt|c\.)\s+/i, "").trim();
      const ukMatchParen = overClause.match(/\((?:м\.|с\.|смт)\s*([^)]+)\)/i);
      const nameUk = ukMatchParen ? ukMatchParen[1].trim() : undefined;
      if (nameEn.length >= 3 || (nameUk && nameUk.length >= 3)) {
        const dedupKey = `${nameEn.toLowerCase()}|${(nameUk || "").toLowerCase()}`;
        if (!seenUnresolved.has(dedupKey)) {
          seenUnresolved.add(dedupKey);
          unresolvedPlaces.push({ nameEn, nameUk, oblastHint: oblastHintSec4 });
        }
      }

      // Non-dropping subregion fallback so live tracked targets over unindexed villages stay visible
      const noteClean = stripRegionPrefix(noteText);
      const originSubMatch = noteClean.match(
        /(?:^|\s)(?:from\s+|(?:із|зі|з|на|у|в)\s+)([^.;|➡️]+?)(?=\s+(?:toward(?:s)?|heading|курсом|на\s+|[ву]\s+напрямку)|[.;|➡️]|$)/iu
      );
      const subClause = originSubMatch?.[1] || noteClean;
      const baseRegion = findSitrepPlace(subClause, oblastHintSec4) ?? findSitrepPlace(noteClean, oblastHintSec4);
      const subCoords = resolveSubregionCoords(subClause) ?? resolveSubregionCoords(noteClean);
      if (
        subCoords &&
        isControlledUkraineLocation(subCoords.lat, subCoords.lon) &&
        (nameEn.length >= 3 || (nameUk && nameUk.length >= 3) || baseRegion)
      ) {
        place = {
          name: nameEn || baseRegion!.name,
          nameUk: nameUk || baseRegion!.nameUk,
          lat: subCoords.lat,
          lon: subCoords.lon,
          oblast: baseRegion?.oblast ?? (oblastHintSec4 ? oblastHintSec4.charAt(0).toUpperCase() + oblastHintSec4.slice(1) : undefined)
        };
        isSubregionFallback = true;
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

    // Prefer explicit weapon type in the Air Force note over alerts.in.ua's auto-header when note explicitly says KAB/💣,
    // EXCEPT when the row header is `attack drones` AND the note also contains an active jet/strike drone sub-clause
    // (e.g. "21:38 — attack drones (1 tracked) over Zaporizka oblast — 💣 guided aerial bombs on Zaporizhzhia | 🏍 Zaporizhzhia: jet-powered drone...")!
    const noteExplicitKab = noteText.includes("💣") || /\bguided aerial bomb|\bglide bomb|\bkab\b|каб|умпк/i.test(noteText);
    const droneSubs = subClauses.filter(
      (s) => s.includes("🏍") || s.includes("🛵") || /\bjet-powered|\bjet\s+(?:drone|uav)|\bstrike\s+drone|\battack\s+drone|\buav\b/i.test(s)
    );
    const headIsDrone = /\battack\s+drones?|\buavs?\b/i.test(headText);
    const preserveTrackedDroneOverKab = headIsDrone && droneSubs.length > 0;
    const weaponSourceText = preserveTrackedDroneOverKab ? `${headText} ${droneSubs.join(" | ")}` : `${headText} ${targetedNote}`;
    let { trackType, modelUk } = noteExplicitKab && !preserveTrackedDroneOverKab
      ? { trackType: "bomb" as TrackType, modelUk: "КАБ / УМПК" }
      : classifySitrepWeapon(weaponSourceText);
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

    const sec4Maneuver = extractCourseChangeOutcome(cleanTargetedNote, place, oblastHintSec4);
    let heading = sec4Maneuver.turnHeading ?? parseEnglishAirForceDirection(cleanTargetedNote, place, oblastHintSec4);
    if (typeof heading !== "number" && targetedNote !== noteText) {
      const fullManeuver = extractCourseChangeOutcome(stripRegionPrefix(noteText), place, oblastHintSec4);
      heading = fullManeuver.turnHeading ?? parseEnglishAirForceDirection(stripRegionPrefix(noteText), place, oblastHintSec4);
    }
    // Sea-to-shore approaches ("з акваторії Чорного моря, курсом на Одесу/Чорноморськ") fly inward from the sea (NW ~325°)
    if (isSeaApproach && typeof heading !== "number") {
      heading = /азов|azov/i.test(overClause) ? 315 : 325;
    }

    const { origin: parsedOrigin, destination: parsedDest, destinationIsOblast } =
      extractOriginAndDestination(cleanTargetedNote, oblastHintSec4);
    let destinationPlace: GeoPoint | undefined =
      sec4Maneuver.turnDestination ??
      (!isSeaApproach &&
      !destinationIsOblast &&
      parsedDest &&
      !parsedDest.isRegion &&
      parsedDest.nameUk !== place.nameUk &&
      (!parsedOrigin || parsedOrigin.nameUk === place.nameUk)
        ? parsedDest
        : undefined);

    const hasTrackedCount = /\(\d+\s+tracked\)/i.test(headText) || /\(\d+\s+tracked\)/i.test(clean);
    const isBoilerplateSiren = !hasTrackedCount && BOILERPLATE_THREAT_SIREN_RE.test(noteText);
    const isAdvisoryOnly = !hasTrackedCount && ADVISORY_OR_AFTERMATH_RE.test(noteText);
    // Confirmed tracked airborne target vs generic district threat siren ("The threat of using UAVs / guided aerial bombs")
    let isTrackedTarget =
      !isAdvisoryOnly &&
      (hasTrackedCount || isSeaApproach || !isBoilerplateSiren);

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

    const isCirclingSec4 = sec4Maneuver.isCircling && typeof heading !== "number" && !destinationPlace;
    const isInboundApproach =
      isTrackedTarget &&
      !isSubregionFallback &&
      !isCirclingSec4 &&
      (isSeaApproach ||
        (INBOUND_APPROACH_RE.test(cleanTargetedNote) &&
          isApproachingPlaceDirectly(
            cleanTargetedNote,
            place,
            parsedOrigin,
            destinationIsOblast ? undefined : (sec4Maneuver.turnDestination ?? parsedDest),
            isSeaApproach
          )));

    const threat: SitrepAirThreat = {
      id: `sitrep-active-${slugOf(place)}${trackType === "uav" ? "" : `-${trackType}`}`,
      publishedAt,
      trackType,
      modelUk,
      place,
      destinationPlace,
      heading,
      isTrackedTarget,
      isInboundApproach,
      isManeuvering: sec4Maneuver.isManeuvering,
      isCircling: isCirclingSec4,
      isSubregionFallback,
      rawText: `${timeMatch[1]} — ${body}`,
      sourceLabel: "ПС ЗСУ / alerts.in.ua",
      section: "threat_activity"
    };
    const richness = scoreThreatRichness(threat);
    // Key by place AND weapon class so a missile and a jet UAV reported at the same settlement never overwrite each other.
    // Freshness beats stale richness: a >= 3 min newer dispatch ALWAYS supersedes an older one at the same location.
    const placeKey = `${place.nameUk}|${trackType}`;
    const existing = bestByPlace.get(placeKey);
    const isMuchNewer = existing ? publishedAt > existing.threat.publishedAt + 180_000 : true;
    const isMuchOlder = existing ? existing.threat.publishedAt > publishedAt + 180_000 : false;
    if (
      !existing ||
      isMuchNewer ||
      (!isMuchOlder &&
        (richness > existing.score ||
          (richness === existing.score && publishedAt > existing.threat.publishedAt)))
    ) {
      bestByPlace.set(placeKey, { threat, score: richness });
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
    if (!place || place.isRegion || !isControlledUkraineLocation(place.lat, place.lon)) continue;

    incidents.push({
      id: `sitrep-inc-${slugOf(place)}-${Math.floor(publishedAt / 60000)}`,
      publishedAt,
      place,
      rawText: body
    });
  }

  return { activeThreats, airForceMessages, incidents, unresolvedPlaces };
}
