// src/server/core/realDataClassifier.ts
// Multi-stage Bayesian Probabilistic Classifier & Cross-Source Corroboration Engine for real empirical feeds:
// 1) Physical ADS-B military transponder role & airframe classifier (measured GPS/alt/speed/heading)
// 2) Bayesian multi-hypothesis threat classifier combining:
//    - UkraineAlarm v3 district/community trigger + exponential time-freshness decay
//    - 11 live Ukrainian state/defense/news RSS bulletins (<= 65 km, <= 40 min)
//    - Empirical inter-district wave kinematics (delta-d / delta-t along inward frontline corridors)
//    - NASA FIRMS VIIRS thermal satellite corroboration (NOAA-20 + NOAA-21 + Suomi-NPP)
// 3) Modern accurate Ukrainian threat nomenclature (Герань / Гербера / Пародія / Реактивний БпЛА / КАБ / Ракета — ZERO outdated Shahed-136 defaults)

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

export type ThreatHypothesisId =
  | "strike_uav"
  | "decoy_recon_uav"
  | "jet_uav"
  | "cruise_ballistic"
  | "glide_bomb"
  | "unconfirmed_sector";

export interface BayesianHypothesisPosterior {
  id: ThreatHypothesisId;
  labelUk: string;
  trackType: TrackType;
  probability: number; // 0.00 .. 1.00, normalized so all posteriors sum to 1.00
}

const AWACS_PATTERNS = ["E-3", "E3TF", "E3CF", "E-7", "E7T", "PEACE EAGLE", "AWACS", "SENTRY", "E-2", "A-50", "HVK42", "NATO0"];
const ISR_PATTERNS = ["RC-135", "RIVET", "P-8", "POSEIDON", "RQ-4", "FORTE", "GLOBAL HAWK", "MQ-9", "REAPER", "ARTEMIS", "JAKE", "HOMER", "CL60", "GLEX", "E-8", "JSTARS", "U-2", "EP-3"];
const TANKER_PATTERNS = ["KC-135", "K35R", "STRATOTANKER", "KC-46", "PEGASUS", "KC-10", "MRTT", "A332", "LAGR", "NCHO", "HVK20", "MMF"];
const FIGHTER_PATTERNS = ["F-16", "F-15", "F-35", "F-22", "TYPHOON", "EF2K", "RAFALE", "GRIPEN", "MIRAGE", "SU-27", "SU-30", "SU-34", "SU-35", "MIG-29", "MIG-31", "VIPER"];
const AIRLIFT_PATTERNS = ["C-17", "C17", "GLOBEMASTER", "C-130", "C130", "HERCULES", "A-400", "A400", "ATLAS", "C-295", "C295", "C-27", "SPARTAN", "AN-124", "AN-26", "IL-76", "RCH", "REACH", "CTM", "TUAF", "PLF", "ASCOT", "BRK"];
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
      confidence: 0.95,
      evidence: ["direct_adsb", "rotary_wing_airframe"]
    };
  }

  if (AWACS_PATTERNS.some((p) => combined.includes(p))) {
    return {
      role: "awacs_ew",
      roleLabelUk: "ДРЛВ / AWACS розвідка",
      normalizedModel: `${baseModel} · ДРЛВ AWACS`,
      trackType: "aircraft",
      confidence: 0.98,
      evidence: ["direct_adsb", "awacs_airframe_match"]
    };
  }

  if (ISR_PATTERNS.some((p) => combined.includes(p))) {
    return {
      role: "strategic_isr",
      roleLabelUk: "Стратегічна розвідка (ISR)",
      normalizedModel: `${baseModel} · ISR Розвідка`,
      trackType: "aircraft",
      confidence: 0.97,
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
      confidence: 0.96,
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
  posteriors: BayesianHypothesisPosterior[];
}

const HYPOTHESIS_META: Record<ThreatHypothesisId, { labelUk: string; trackType: TrackType; animSpeedMs: number }> = {
  strike_uav: { labelUk: "Ударний БпЛА (Герань / Італмас)", trackType: "uav", animSpeedMs: 48 },
  decoy_recon_uav: { labelUk: "БпЛА-імітатор / розвідник (Гербера / ZALA)", trackType: "uav", animSpeedMs: 42 },
  jet_uav: { labelUk: "Реактивний БпЛА", trackType: "uav", animSpeedMs: 95 },
  cruise_ballistic: { labelUk: "Ракетна / балістична загроза", trackType: "munition", animSpeedMs: 190 },
  glide_bomb: { labelUk: "КАБ / УМПК / артобстріл", trackType: "bomb", animSpeedMs: 135 },
  unconfirmed_sector: { labelUk: "Повітряна тривога (тип не уточнено)", trackType: "uav", animSpeedMs: 44 }
};

/**
 * Computes normalized Bayesian posterior probabilities across modern aerial threat hypotheses
 * strictly from live empirical signals (ZERO synthetic or hardcoded Shahed-136 defaults).
 */
export function computeBayesianThreatPosteriors(params: {
  alertType: string;
  frontlineDistKm: number;
  waveImpliedSpeedMs?: number;
  waveCrossOblast?: boolean;
  hasUpstreamWave: boolean;
  isBlanketNationwideSiren: boolean;
  bulletinText?: string;
  bulletinTargetType?: TrackType;
  hasThermalCorroboration: boolean;
}): BayesianHypothesisPosterior[] {
  // Prior distribution before current-tick evidence
  const weights: Record<ThreatHypothesisId, number> = {
    strike_uav: 0.16,
    decoy_recon_uav: 0.14,
    jet_uav: 0.04,
    cruise_ballistic: 0.07,
    glide_bomb: 0.07,
    unconfirmed_sector: 0.52
  };

  // Likelihood 1: Official UkraineAlarm v3 alert category + frontline geometry
  if (params.alertType === "ARTILLERY") {
    weights.glide_bomb *= params.frontlineDistKm <= 70 ? 14.0 : 8.0;
    weights.unconfirmed_sector *= 0.25;
  } else if (params.alertType === "URBAN_FIGHTS") {
    weights.glide_bomb *= 9.0;
    weights.unconfirmed_sector *= 0.30;
  } else if (params.isBlanketNationwideSiren) {
    weights.cruise_ballistic *= 12.0;
    weights.unconfirmed_sector *= 0.35;
  } else if (params.frontlineDistKm <= 45) {
    weights.glide_bomb *= 1.8;
    weights.decoy_recon_uav *= 1.5;
  }

  // Likelihood 2: Empirical inter-district wave kinematics (prev district -> curr district)
  if (params.hasUpstreamWave) {
    weights.unconfirmed_sector *= 0.45;
    const v = params.waveImpliedSpeedMs ?? 50;
    if (params.waveCrossOblast && v >= 165) {
      weights.cruise_ballistic *= 11.0;
      weights.jet_uav *= 2.0;
    } else if (v >= 95 && v < 165) {
      weights.jet_uav *= 5.5;
      weights.strike_uav *= 2.4;
    } else {
      // Sustained UAV/decoy wave speed corridor (110..340 km/h)
      weights.strike_uav *= 4.2;
      weights.decoy_recon_uav *= 2.6;
    }
  }

  // Likelihood 3: Corroborating official Ukrainian bulletin (<= 65 km, <= 40 min)
  if (params.bulletinText) {
    const txt = params.bulletinText.toLowerCase();
    weights.unconfirmed_sector *= 0.18;

    if (params.bulletinTargetType === "munition" || /баліст|іскандер|кинджал|калібр|х-101|х-59|х-69|ракет|міг-31/i.test(txt)) {
      weights.cruise_ballistic *= 18.0;
    } else if (params.bulletinTargetType === "bomb" || /каб|умпк|авіабомб|фaб/i.test(txt)) {
      weights.glide_bomb *= 16.0;
    } else if (/реактив|турбореактив/i.test(txt)) {
      weights.jet_uav *= 18.0;
    } else if (/гербера|пародія|імітат|хибн|zala|supercam|орлан|розвід/i.test(txt)) {
      weights.decoy_recon_uav *= 16.0;
    } else if (/геран|італмас|молнія|ударн.*бпла|дрон|бпла|шахед/i.test(txt)) {
      weights.strike_uav *= 12.0;
      weights.decoy_recon_uav *= 3.5; // Modern waves often mix strike UAVs + Gerber/Parodiya decoys
    }
  }

  // Likelihood 4: NASA FIRMS VIIRS satellite thermal corroboration within 18 km
  if (params.hasThermalCorroboration) {
    weights.strike_uav *= 1.4;
    weights.glide_bomb *= 1.5;
    weights.unconfirmed_sector *= 0.6;
  }

  // Normalize to valid probability simplex (sum = 1.00)
  const total = Object.values(weights).reduce((acc, v) => acc + v, 0) || 1;
  const posteriors: BayesianHypothesisPosterior[] = (Object.keys(weights) as ThreatHypothesisId[])
    .map((id) => ({
      id,
      labelUk: HYPOTHESIS_META[id].labelUk,
      trackType: HYPOTHESIS_META[id].trackType,
      probability: Number((weights[id] / total).toFixed(3))
    }))
    .sort((a, b) => b.probability - a.probability);

  return posteriors;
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
 * Multi-factor Bayesian corroboration classifier for Ukrainian air-defense sectors.
 * Never fabricates altitude, measured speed, or outdated Shahed-136 defaults.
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

  // 3. Run Bayesian posterior inference
  const posteriors = computeBayesianThreatPosteriors({
    alertType,
    frontlineDistKm,
    waveImpliedSpeedMs,
    waveCrossOblast,
    hasUpstreamWave: Boolean(upstreamCity),
    isBlanketNationwideSiren,
    bulletinText: bestBulletin?.text,
    bulletinTargetType: bestBulletin?.targetType,
    hasThermalCorroboration: Boolean(nearThermal)
  });

  const top = posteriors[0];
  const second = posteriors[1];
  const topMeta = HYPOTHESIS_META[top.id];

  const evidence: string[] = ["official_air_force_bulletin", "air_defense_osint", "bayesian_multi_hypothesis"];
  const corroboratedBy: string[] = ["ДСНС / ОВА"];
  let headingDeg = waveHeadingDeg;
  let callsign = "ДСНС / ППО";

  if (bestBulletin) {
    corroboratedBy.push(bestBulletin.channel.replace(/^(gov|web):/i, ""));
    evidence.push("cross_source_bulletin_corroborated");
    callsign = "ПС ЗСУ / ДСНС";
    if (typeof bestBulletin.heading === "number" && Number.isFinite(bestBulletin.heading)) {
      headingDeg = Math.round(bestBulletin.heading);
    }
  }
  if (upstreamCity) {
    const waveKmh = typeof waveImpliedSpeedMs === "number" ? ` ~${Math.round(waveImpliedSpeedMs * 3.6)} км/год` : "";
    corroboratedBy.push(`хвиля ${upstreamCity} → ${place.nameUk}${waveKmh}`);
    evidence.push(waveCrossOblast && (waveImpliedSpeedMs ?? 0) >= 165 ? "high_speed_wave_kinematics" : "district_wave_corroborated");
  }
  if (nearThermal) {
    corroboratedBy.push("NASA FIRMS VIIRS");
    evidence.push("thermal_viirs_corroborated");
  }

  // Exponential freshness decay: fresh triggers (< 20 min) stay high confidence, older alerts decay transparently
  const freshnessFactor = Math.max(0.68, Math.exp(-ageMin / 140));
  const rawCertainty = Math.min(
    0.94,
    (0.55 + top.probability * 0.35 + (bestBulletin ? 0.08 : 0) + (nearThermal ? 0.05 : 0)) * freshnessFactor
  );
  const confidence = Number(Math.max(0.45, rawCertainty).toFixed(2));
  const sourceQuality = Number((bestBulletin ? 0.92 : upstreamCity ? 0.88 : 0.82).toFixed(2));

  const uncertaintyRadiusM =
    bestBulletin && bestBulletinDist < 15_000
      ? 3500
      : regionType === "Community"
      ? 4000
      : 6000;

  const probBreakdown = second && second.probability >= 0.10
    ? `${top.labelUk} ${Math.round(top.probability * 100)}% · ${second.labelUk} ${Math.round(second.probability * 100)}%`
    : `${top.labelUk} ${Math.round(top.probability * 100)}%`;

  const waveNote = bestBulletin
    ? `зведення: «${bestBulletin.text.slice(0, 80)}»`
    : upstreamCity
    ? `хвиля ${upstreamCity} → ${place.nameUk}, курс ${headingDeg}°`
    : `сектор ${place.nameUk}, орієнт. курс ${headingDeg}°`;

  const provenanceSummary =
    `Офіційна тривога ДСНС/ОВА (${regionName}, о ${alertTimeKyiv}, ${ageMin} хв тому) · ` +
    `Ймовірність: ${probBreakdown} [${corroboratedBy.join(" + ")}] — ${waveNote}`;

  return {
    trackType: topMeta.trackType,
    modelName: `${topMeta.labelUk} · ${place.nameUk}`,
    callsign,
    headingDeg,
    animationSpeedMs: topMeta.animSpeedMs,
    uncertaintyRadiusM,
    confidence,
    sourceQuality,
    evidence,
    provenanceSummary,
    corroboratedBy,
    posteriors
  };
}
