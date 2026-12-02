// src/server/core/realDataClassifier.ts
// Multi-stage deterministic classifier & cross-source corroboration engine for real empirical feeds:
// 1) Physical ADS-B military transponder role & airframe classifier
// 2) Cross-source air-defense threat classifier (UkraineAlarm v3 + official Air Force/state RSS + NASA FIRMS VIIRS + frontline kinematics)
// 3) Blanket-siren anti-clutter detector (prevents MiG-31K/nationwide alarms from spawning false cloned UAVs)

import { haversineMeters } from "../domain/geo.js";
import type { TrackType } from "../domain/types.js";
import type { GeoPoint } from "../sources/ukraineGeo.js";

export type MilitaryAirRole =
  | "awacs_ew"
  | "strategic_isr"
  | "aerial_tanker"
  | "tactical_airlift"
  | "combat_fighter"
  | "military_helicopter"
  | "special_mission";

export interface TransponderClassification {
  role: MilitaryAirRole;
  roleLabelUk: string;
  normalizedModel: string;
  trackType: TrackType;
  confidence: number;
  evidence: string[];
}

const AWACS_PATTERNS = ["E-3", "E3TF", "E3CF", "E-7", "E7T", "PEACE EAGLE", "AWACS", "SENTRY", "E-2", "A-50", "HVK42", "NATO0"];
const ISR_PATTERNS = ["RC-135", "RIVET", "P-8", "POSEIDON", "RQ-4", "FORTE", "GLOBAL HAWK", "MQ-9", "REAPER", "ARTEMIS", "JAKE", "HOMER", "CL60", "GLEX", "E-8", "JSTARS", "U-2", "EP-3"];
const TANKER_PATTERNS = ["KC-135", "K35R", "STRATOTANKER", "KC-46", "PEGASUS", "KC-10", "MRTT", "A332", "LAGR", "NCHO", "HVK20", "MMF"];
const FIGHTER_PATTERNS = ["F-16", "F-15", "F-35", "F-22", "TYPHOON", "EF2K", "RAFALE", "GRIPEN", "MIRAGE", "SU-27", "SU-30", "SU-34", "SU-35", "MIG-29", "MIG-31", "VIPER"];
const AIRLIFT_PATTERNS = ["C-17", "C17", "GLOBEMASTER", "C-130", "C130", "HERCULES", "A-400", "A400", "ATLAS", "C-295", "C295", "C-27", "SPARTAN", "AN-124", "AN-26", "IL-76", "RCH", "REACH", "CTM", "TUAF", "PLF", "ASCOT"];
const HELI_PATTERNS = ["HELICOPTER", "ROTORCRAFT", "UH-60", "BLACK HAWK", "CH-47", "CHINOOK", "AH-64", "APACHE", "H145", "H135", "H125", "EC135", "EC145", "MI-8", "MI-24", "MI-2", "KA-52", "BELL", "SIKORSKY"];

export function classifyMilitaryTransponder(params: {
  callsign?: string;
  desc?: string;
  model?: string;
  speedMs?: number;
  altitudeM?: number;
}): TransponderClassification {
  const combined = `${params.callsign ?? ""} ${params.desc ?? ""} ${params.model ?? ""}`.toUpperCase();
  const baseModel = (params.desc || params.model || params.callsign || "Військовий борт").trim();
  const speedKmh = typeof params.speedMs === "number" ? params.speedMs * 3.6 : 0;

  if (HELI_PATTERNS.some((p) => combined.includes(p)) || (speedKmh > 0 && speedKmh < 260 && (params.altitudeM ?? 9999) < 3500)) {
    return {
      role: "military_helicopter",
      roleLabelUk: "Гелікоптер (ADS-B)",
      normalizedModel: `${baseModel} · Гелікоптер`,
      trackType: "helicopter",
      confidence: 0.94,
      evidence: ["direct_adsb", "rotary_wing_airframe"]
    };
  }

  if (AWACS_PATTERNS.some((p) => combined.includes(p))) {
    return {
      role: "awacs_ew",
      roleLabelUk: "ДРЛВ / AWACS розвідка",
      normalizedModel: `${baseModel} · ДРЛВ AWACS`,
      trackType: "aircraft",
      confidence: 0.97,
      evidence: ["direct_adsb", "awacs_airframe_match"]
    };
  }

  if (ISR_PATTERNS.some((p) => combined.includes(p))) {
    return {
      role: "strategic_isr",
      roleLabelUk: "Стратегічна розвідка (ISR)",
      normalizedModel: `${baseModel} · ISR Розвідка`,
      trackType: "aircraft",
      confidence: 0.96,
      evidence: ["direct_adsb", "isr_airframe_match"]
    };
  }

  if (TANKER_PATTERNS.some((p) => combined.includes(p))) {
    return {
      role: "aerial_tanker",
      roleLabelUk: "Повітряний танкер",
      normalizedModel: `${baseModel} · Танкер`,
      trackType: "aircraft",
      confidence: 0.96,
      evidence: ["direct_adsb", "tanker_airframe_match"]
    };
  }

  if (FIGHTER_PATTERNS.some((p) => combined.includes(p))) {
    return {
      role: "combat_fighter",
      roleLabelUk: "Тактична авіація",
      normalizedModel: `${baseModel} · Винищувач`,
      trackType: "aircraft",
      confidence: 0.95,
      evidence: ["direct_adsb", "fighter_airframe_match"]
    };
  }

  if (AIRLIFT_PATTERNS.some((p) => combined.includes(p))) {
    return {
      role: "tactical_airlift",
      roleLabelUk: "Військовий транспорт",
      normalizedModel: `${baseModel} · Транспорт`,
      trackType: "aircraft",
      confidence: 0.95,
      evidence: ["direct_adsb", "airlift_airframe_match"]
    };
  }

  return {
    role: "special_mission",
    roleLabelUk: "Спеціальний борт (ADS-B)",
    normalizedModel: baseModel,
    trackType: "aircraft",
    confidence: 0.92,
    evidence: ["direct_adsb", "military_transponder"]
  };
}

export interface CorroboratingBulletin {
  text: string;
  publishedAt: number;
  lat: number;
  lon: number;
  targetType: TrackType;
  model?: string;
  heading?: number;
  channel: string;
}

export interface ThermalCorroborationPoint {
  lat: number;
  lon: number;
  timestamp: number;
  confidence: number;
}

export interface SectorClassificationInput {
  place: GeoPoint;
  regionName: string;
  regionType: "State" | "District" | "Community";
  alertType: string;
  freshestTs: number;
  now: number;
  frontlineDistKm: number;
  inwardHeadingDeg: number;
  waveHeadingDeg: number;
  waveImpliedSpeedMs?: number;
  waveCrossOblast?: boolean;
  upstreamCity?: string;
  isBlanketNationwideSiren: boolean;
  recentBulletins: CorroboratingBulletin[];
  thermalHotspots: ThermalCorroborationPoint[];
}

export interface SectorClassificationResult {
  trackType: TrackType;
  modelName: string;
  callsign: string;
  headingDeg: number;
  animationSpeedMs: number;
  uncertaintyRadiusM: number;
  confidence: number;
  sourceQuality: number;
  evidence: string[];
  provenanceSummary: string;
  corroboratedBy: string[];
}

/**
 * Detects simultaneous nationwide blanket alarms (e.g., MiG-31K Kinzhal carrier takeoff)
 * where >= 12 distinct oblasts trigger within a tight 90-second burst.
 */
export function detectBlanketNationwideSiren(
  alerts: Array<{ oblast?: string; freshestTs: number; alertType: string }>,
  now: number
): boolean {
  const recentAir = alerts.filter(
    (a) => a.alertType === "AIR" && now - a.freshestTs <= 35 * 60 * 1000
  );
  if (recentAir.length < 12) return false;

  // Group into 90-second buckets to detect simultaneous all-Ukraine takeoff bursts
  const buckets = new Map<number, Set<string>>();
  for (const a of recentAir) {
    const bKey = Math.floor(a.freshestTs / 90_000);
    for (const k of [bKey - 1, bKey, bKey + 1]) {
      if (!buckets.has(k)) buckets.set(k, new Set());
      buckets.get(k)!.add((a.oblast || "unknown").toLowerCase());
    }
  }
  for (const oblastSet of buckets.values()) {
    if (oblastSet.size >= 12) return true;
  }
  return false;
}

/**
 * Multi-factor corroboration classifier for Ukrainian air-defense sectors.
 * Never fabricates altitude or measured speed; derives the most truthful threat class,
 * corroborated evidence chain, spatial precision, and confidence score from all live feeds.
 */
export function classifyAirThreatSector(input: SectorClassificationInput): SectorClassificationResult {
  const {
    place,
    regionName,
    regionType,
    alertType,
    freshestTs,
    now,
    frontlineDistKm,
    waveHeadingDeg,
    waveImpliedSpeedMs,
    waveCrossOblast,
    upstreamCity,
    isBlanketNationwideSiren,
    recentBulletins,
    thermalHotspots
  } = input;

  const isArtillery = alertType === "ARTILLERY";
  const isUrban = alertType === "URBAN_FIGHTS";
  const ageMin = Math.max(0, Math.round((now - freshestTs) / 60_000));
  const alertTimeKyiv = new Date(freshestTs).toLocaleTimeString("uk-UA", {
    timeZone: "Europe/Kyiv",
    hour: "2-digit",
    minute: "2-digit"
  });

  // 1. Cross-corroborate against live official bulletins within 65 km & 40 min
  let bestBulletin: CorroboratingBulletin | null = null;
  let bestBulletinDist = Infinity;
  for (const b of recentBulletins) {
    if (now - b.publishedAt > 40 * 60 * 1000) continue;
    const d = haversineMeters(place.lat, place.lon, b.lat, b.lon);
    if (d <= 65_000 && d < bestBulletinDist) {
      bestBulletinDist = d;
      bestBulletin = b;
    }
  }

  // 2. Cross-corroborate against fresh NASA FIRMS VIIRS thermal anomalies within 18 km
  const nearThermal = thermalHotspots.find(
    (h) => now - h.timestamp <= 3 * 3600 * 1000 && haversineMeters(place.lat, place.lon, h.lat, h.lon) <= 18_000
  );

  const evidence: string[] = ["official_air_force_bulletin", "air_defense_osint"];
  const corroboratedBy: string[] = ["ДСНС / ОВА"];
  let trackType: TrackType = "uav";
  let threatTitle = "Повітряна загроза";
  let headingDeg = waveHeadingDeg;
  let animationSpeedMs = 46;
  let confidence = 0.78;
  let sourceQuality = 0.86;
  let callsign = "ДСНС / ППО";

  if (bestBulletin) {
    corroboratedBy.push(bestBulletin.channel.replace(/^(gov|web):/i, ""));
    evidence.push("cross_source_bulletin_corroborated");
    trackType = bestBulletin.targetType;
    confidence = Math.min(0.93, confidence + 0.12);
    sourceQuality = 0.93;
    callsign = "ПС ЗСУ / ДСНС";

    const lowerTxt = bestBulletin.text.toLowerCase();
    if (trackType === "munition") {
      threatTitle = /баліст|іскандер|кинджал|міг-31/i.test(lowerTxt)
        ? "Балістична / ракетна загроза"
        : "Ракетна загроза";
      animationSpeedMs = 195;
      evidence.push("missile_corroborated");
    } else if (trackType === "bomb") {
      threatTitle = "Загроза КАБ / авіабомб";
      animationSpeedMs = 140;
      evidence.push("kab_corroborated");
    } else if (/реактив|238/i.test(lowerTxt)) {
      threatTitle = "Реактивний БпЛА";
      animationSpeedMs = 95;
      evidence.push("reactive_uav");
    } else if (/шахед|shahed|геран/i.test(lowerTxt)) {
      threatTitle = "Ударний БпЛА (Shahed)";
      animationSpeedMs = 50;
      evidence.push("shahed_bulletin_named");
    } else {
      threatTitle = "Ударний БпЛА";
      animationSpeedMs = 48;
    }

    if (typeof bestBulletin.heading === "number" && Number.isFinite(bestBulletin.heading)) {
      headingDeg = Math.round(bestBulletin.heading);
    }
  } else if (isArtillery) {
    trackType = "bomb";
    threatTitle = frontlineDistKm <= 65 ? "КАБ / Артобстріл" : "Авіаудар / Обстріл";
    animationSpeedMs = 135;
    confidence = 0.86;
    evidence.push("dsns_artillery_alert");
  } else if (isUrban) {
    trackType = "bomb";
    threatTitle = "Загроза бойових дій";
    animationSpeedMs = 40;
    confidence = 0.85;
    evidence.push("dsns_urban_alert");
  } else if (isBlanketNationwideSiren) {
    trackType = "munition";
    threatTitle = "Ракетна небезпека (загальна тривога)";
    animationSpeedMs = 180;
    confidence = 0.80;
    evidence.push("nationwide_blanket_siren_classifier");
  } else if (waveCrossOblast && typeof waveImpliedSpeedMs === "number" && waveImpliedSpeedMs >= 165) {
    trackType = "munition";
    threatTitle = "Швидкісна / ракетна загроза";
    animationSpeedMs = 190;
    confidence = 0.86;
    corroboratedBy.push("міжобласна швидкісна хвиля");
    evidence.push("high_speed_wave_kinematics");
  } else if (upstreamCity) {
    trackType = "uav";
    threatTitle = "Ударний БпЛА (хвиля тривог)";
    animationSpeedMs = 48;
    confidence = 0.86;
    corroboratedBy.push(`хвиля ${upstreamCity} → ${place.nameUk}`);
    evidence.push("district_wave_corroborated");
  } else {
    trackType = "uav";
    threatTitle = "Повітряна тривога / БпЛА";
    animationSpeedMs = 45;
    confidence = 0.76;
  }

  if (nearThermal) {
    corroboratedBy.push("NASA FIRMS VIIRS");
    evidence.push("thermal_viirs_corroborated");
    confidence = Math.min(0.95, confidence + 0.05);
  }

  // Spatial uncertainty matches real administrative geometry (never fake sub-2.5km precision)
  const uncertaintyRadiusM =
    bestBulletin && bestBulletinDist < 15_000
      ? 3500
      : regionType === "Community"
      ? 4000
      : 6000;

  const routeNote = bestBulletin
    ? `підтверджено: «${bestBulletin.text.slice(0, 95)}»`
    : upstreamCity
    ? `хвиля тривог ${upstreamCity} → ${place.nameUk}, орієнт. курс ${headingDeg}°`
    : `активний сектор ${place.nameUk}, орієнт. курс ${headingDeg}°`;

  const provenanceSummary = `Офіційна тривога ДСНС/ОВА (${regionName}, о ${alertTimeKyiv}, ${ageMin} хв тому) [${corroboratedBy.join(" + ")}]: ${routeNote}`;

  return {
    trackType,
    modelName: `${threatTitle} · ${place.nameUk}`,
    callsign,
    headingDeg,
    animationSpeedMs,
    uncertaintyRadiusM,
    confidence: Number(confidence.toFixed(2)),
    sourceQuality: Number(sourceQuality.toFixed(2)),
    evidence,
    provenanceSummary,
    corroboratedBy
  };
}
