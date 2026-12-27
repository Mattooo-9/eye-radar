// src/server/sources/adsbClassifier.ts
// Single Source of Truth for ADS-B / MLAT transponder classification across all feeds.
import { isInsideUkraineGeo } from "./ukraineGeo.js";

const MILITARY_SUBSTRING_KEYWORDS = [
  "C-17", "GLOBEMASTER", "C-5", "GALAXY", "C-27", "SPARTAN", "C-130", "HERCULES",
  "A400", "ATLAS", "KC-", "K35R", "STRATOTANKER", "PEGASUS", "P-8", "POSEIDON",
  "E-3", "E-7", "AWACS", "SENTRY", "RQ-", "MQ-", "GLOBAL HAWK", "REAPER",
  "C295", "C-295", "PERSUADER", "SKYTRUCK", "M-28", "C-37", "C-21", "C-26",
  "F-16", "F-15", "F-35", "FIGHTER", "TYPHOON", "RAFALE", "GRIPEN", "MIRAGE",
  "FORTE", "LAGR", "HOMER", "JAKE", "VIPER", "NATO", "REACH", "ASCOT", "TUAF",
  "USAF", "RAFR", "PAROL", "BRIO", "DRAGN", "NCHO", "HOIST", "MIL_", "MILITARY",
  "NAVY", "ARMY", "TANKER", "BOMBER"
];

// Short prefixes/codes matched ONLY on word boundaries or start-of-callsign so civil flights like
// "REDWINGS", "ALFRED", "FRED", "METROJET", or "PAN-..." never misclassify as military.
const MILITARY_TOKEN_RE =
  /(?:^|[\s_-])(?:M28|C37|C21|C26|SU-\d|MIG-\d|TU-\d|IL-\d|RED\d|RCH\d|ROF\d|BAF\d|GAF\d|IAM\d|RFR\d|PLF\d|HAF\d|CNV\d|DAF\d|SQF\d|CEF\d|HRZ\d|FAF\d|SVF\d|MMF\d|HVK\d|RCH|ROF|BAF|GAF|IAM|RFR|PLF|HAF|CNV|DAF|SQF|CEF|HRZ|FAF|SVF|MMF|HVK)(?=$|[\s_-]|\d)/;

const HELICOPTER_KEYWORDS = [
  "HELICOPTER", "ROTORCRAFT", "BELL ", "SIKORSKY", "EUROCOPTER",
  "H125", "H135", "H145", "MI-8", "MI-2", "MI-24", "KA-52", "R44", "R66"
];
const HELICOPTER_TOKEN_RE = /(?:^|[\s_-])(?:EC1\d{2}|EC2\d{2})(?=$|[\s_-])/;

export const CIVIL_AIRLINE_PREFIXES = [
  "RYR", "WZZ", "WMT", "WUK", "LOT", "DLH", "KLM", "AFR", "BAW", "THY", "AUA",
  "SXS", "PGT", "EZY", "EZS", "SAS", "FIN", "BTI", "ENT", "TOM", "FDB", "AAR",
  "ETH", "ROT", "CAI", "ISR", "PIA", "FDX", "UPS", "BOX", "CGF", "MNB", "VLG",
  "UTN", "LBT", "NMA", "GJT", "ASL", "EXS", "CCA", "SIA", "RYS", "NSZ", "UAE",
  "QTR", "ETD", "ELY", "AEE", "TVS", "CLX", "GEC", "BCS", "DHK", "NJE", "VJT",
  "MSC"
];

const CIVIL_AIRFRAME_MARKERS = [
  "B73", "B74", "B75", "B76", "B77", "B78",
  "A31", "A32", "A33", "A35", "A38", "A20N", "A21N", "A220", "BCS1", "BCS3",
  "B38M", "B39M", "E170", "E175", "E190", "E195", "CRJ", "DH8D", "AT72", "AT75", "AT76", "CIVIL"
];

export function isMilitaryAircraft(callsign?: string, desc?: string, model?: string): boolean {
  const text = `${callsign ?? ""} ${desc ?? ""} ${model ?? ""}`.toUpperCase();
  if (MILITARY_SUBSTRING_KEYWORDS.some((kw) => text.includes(kw))) return true;
  return MILITARY_TOKEN_RE.test(text);
}

export function isHelicopterAirframe(desc?: string, model?: string): boolean {
  const text = `${desc ?? ""} ${model ?? ""}`.toUpperCase();
  return HELICOPTER_KEYWORDS.some((kw) => text.includes(kw)) || HELICOPTER_TOKEN_RE.test(text);
}

export function isCivilAirliner(callsign?: string, desc?: string, model?: string): boolean {
  if (isMilitaryAircraft(callsign, desc, model)) return false;
  const upperCall = (callsign ?? "").trim().toUpperCase();
  if (CIVIL_AIRLINE_PREFIXES.some((prefix) => upperCall.startsWith(prefix))) {
    return true;
  }
  const text = `${upperCall} ${desc ?? ""} ${model ?? ""}`.toUpperCase();
  return CIVIL_AIRFRAME_MARKERS.some((m) => text.includes(m));
}

function isPassengerAirlinerAirframe(desc?: string, model?: string): boolean {
  const text = `${desc ?? ""} ${model ?? ""}`.toUpperCase();
  return CIVIL_AIRFRAME_MARKERS.some((m) => text.includes(m));
}

const UKRAINIAN_DEFENSE_CALLSIGN_PREFIXES = [
  "UKR", "UAF", "PSU", "SBGS", "DSNS", "NGU"
];

function isUkrainianIcaoHex(hex?: string): boolean {
  if (!hex) return false;
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(clean)) return false;
  const val = Number.parseInt(clean, 16);
  // Official ICAO24 allocation for Ukraine: 0x508000 – 0x50FFFF
  return val >= 0x508000 && val <= 0x50ffff;
}

function isFriendlyUkrainianDefenseFlight(
  callsign?: string,
  desc?: string,
  model?: string,
  hex?: string,
  originCountry?: string
): boolean {
  if (isUkrainianIcaoHex(hex)) return true;
  if (originCountry && /^ukraine$/i.test(originCountry.trim())) return true;
  const upperCall = (callsign ?? "").trim().toUpperCase();
  if (upperCall && UKRAINIAN_DEFENSE_CALLSIGN_PREFIXES.some((p) => upperCall.startsWith(p))) {
    return true;
  }
  const text = `${upperCall} ${desc ?? ""} ${model ?? ""}`.toUpperCase();
  return text.includes("UKRAINIAN AIR FORCE") || text.includes("UKRAINE AIR FORCE");
}

/**
 * Operational intake gate:
 * - Excludes all commercial airlines and passenger airliner airframes (even VIP government B738/A319/A321neo).
 * - Excludes friendly Ukrainian Air Force / defense aviation transponders (OPSEC, including UA ICAO24 508000-50FFFF).
 * - Admits non-civilian contacts STRICTLY inside Ukraine's national border polygon (`UKRAINE_BORDER_POLYGON`).
 */
export function shouldIngestAdsbContact(
  lat: number,
  lon: number,
  callsign?: string,
  desc?: string,
  model?: string,
  hex?: string,
  originCountry?: string
): { allowed: boolean; isMil: boolean; isInsideUkraine: boolean } {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return { allowed: false, isMil: false, isInsideUkraine: false };
  }
  if (isFriendlyUkrainianDefenseFlight(callsign, desc, model, hex, originCountry)) {
    return { allowed: false, isMil: true, isInsideUkraine: false };
  }
  const isMil = isMilitaryAircraft(callsign, desc, model);
  const isCivil = isCivilAirliner(callsign, desc, model);
  if (isCivil || isPassengerAirlinerAirframe(desc, model)) {
    return { allowed: false, isMil: false, isInsideUkraine: false };
  }
  const isInsideUkraine = isInsideUkraineGeo(lat, lon);
  if (!isInsideUkraine) {
    return { allowed: false, isMil, isInsideUkraine: false };
  }
  return { allowed: true, isMil, isInsideUkraine: true };
}
