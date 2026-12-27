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
import {
  deduplicateBulletins,
  evaluateMessageQuality,
  resolveContradictions,
  type DataQualityBreakdown
} from "./dataQualityEngine.js";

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

const RETROSPECTIVE_OR_NON_THREAT_RE =
  /постраждал|загиб|поранен|травмован|жертв|завал|допомага|допомог|учх|червон[а-яіїєґ]*\s+хрест|волонтер|благодійн|евакуац|рятувальн|пошкоджен|зруйнован|понівечен|вибит|ліквід|відновл|збитк|наслідк|через\s+[^.,;]{0,40}(?:атак|удар)|внаслідок|унаслідок|після\s+(?:атак|удар)|на\s+місц[яі][а-яіїєґ]*\s+атак|посол|відреагував|розкрив|пояснив|заявив|заявила|розповів|розповіла|прокоментував|попередив|відповість|гордість|бібліотек|музе|театр|посольств|дипустанов|криволап|експерт|аналітик|\(відео\)|\(фото\)|—\s*головне|\(оновлено\)|\(уточнено\)|вночі|минулої|вчора|підсумк|відбій|збили\s+\d+|знищили\s+\d+|відключен|графік|укренерго|дтек|атакували|атакував|вдарили|ударили|вдарила|ударила|обстріляли|обстріляв|приліт|прильот|була|було|були|працював/i;

const EXPLICIT_AIR_WEAPON_RE =
  /бпла|дрон|шахед|shahed|геран|гербер|пароді|італмас|ракет|баліст|кинджал|калібр|іскандер|х-101|х-59|х-69|каб|умпк|авіабомб|фаб|міг-31|ту-95|ту-22|реактив[а-яіїєґ]*\s+бпла|ударн[а-яіїєґ]*\s+бпла|розвід[а-яіїєґ]*\s+бпла|zala|supercam|орлан|молнія|\buav\b|drone|missile|ballistic|guided aerial bomb|glide bomb|jet-powered/i;

const ACTIVE_FLIGHT_OR_ENGAGEMENT_RE =
  /летять|летить|прямує|прямують|курсом|напрямк|рухається|рухаються|фіксуєт|фіксують|загроз|пуск|злетів|зліт|працює\s+ппо|ппо\s+працює|лунають\s+вибух|вибухи\s+[ув]\s|тривог|атакують|атакує|наближа|на\s+підльот|у\s+небі|повітрян[а-яіїєґ]*\s+ціл|швидкісн|heading toward|approaching|threat of using|attack drones|launches of|course to|westward|eastward|southward|northward|from the (east|west|north|south)/i;

/**
 * Strict empirical provenance gate for news/OSINT bulletins:
 * Returns true ONLY for genuinely active in-flight aerial threat or live air-defense reports.
 * Strictly rejects humanitarian aid (УЧХ), post-strike damage/casualty recaps, diplomatic
 * reactions, expert commentary, past-tense summaries, and all-clear notices.
 */
export function isActiveAirThreatBulletin(text: string): boolean {
  if (!text || text.trim().length < 10) return false;
  if (RETROSPECTIVE_OR_NON_THREAT_RE.test(text)) return false;
  return EXPLICIT_AIR_WEAPON_RE.test(text) && ACTIVE_FLIGHT_OR_ENGAGEMENT_RE.test(text);
}

export function hasExplicitWeaponMention(text: string): boolean {
  return Boolean(text && EXPLICIT_AIR_WEAPON_RE.test(text));
}

export interface SectorClassificationInput {
  sectorKey?: string;
  sourceOrigin?: "ukrainealarm_v3" | "multi_source_rss_consensus";
  place: GeoPoint;
  regionName: string;
  regionType: "State" | "District" | "Community";
  alertType: string;
  alertLevel?: "Yellow" | "Red" | string;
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
  windVector?: { speedKmh: number; directionDeg: number } | null;
}

/**
 * Source authority priority weights for cross-source Bayesian synchronization:
 * Tier 1 (1.35): Official state / defense agencies (ДСНС, ПС ЗСУ, АрміяInform, Укрінформ, Суспільне, Інтерфакс, Мілітарний)
 * Tier 2 (1.12): Fast operational breaking wires (РБК-Україна, УП, УНІАН, ТСН, Радіо Свобода)
 * Tier 3 (0.92): Verified Ukrainian media feeds (Цензор, Еспресо, LIGA, NV, LB, Главком, ZAXID, 24)
 */
export function getSourcePriorityWeight(channel: string): number {
  const c = (channel || "").toLowerCase();
  if (
    c.includes("ukrainealarm") ||
    c.includes("дснс") ||
    c.includes("пс зсу") ||
    c.includes("арміяinform") ||
    c.includes("укрінформ") ||
    c.includes("суспільне") ||
    c.includes("інтерфакс") ||
    c.includes("мілітарний")
  ) {
    return 1.35;
  }
  if (
    c.includes("рбк") ||
    c.includes("правда") ||
    c.includes("уніан") ||
    c.includes("тсн") ||
    c.includes("свобода")
  ) {
    return 1.12;
  }
  return 0.92;
}

interface SectorPosteriorState {
  probs: Record<ThreatHypothesisId, number>;
  lockedId: ThreatHypothesisId;
  updatedAt: number;
}

const sectorPosteriorMemory = new Map<string, SectorPosteriorState>();

export function resetSectorPosteriorMemory(): void {
  sectorPosteriorMemory.clear();
}

/**
 * Applies temporal EMA smoothing + switch hysteresis (+0.08 margin) per sector
 * so live classifications never flicker back and forth between consecutive polls.
 */
function applyTemporalPosteriorHysteresis(
  sectorKey: string | undefined,
  instantPosteriors: BayesianHypothesisPosterior[],
  now: number
): BayesianHypothesisPosterior[] {
  if (!sectorKey) return instantPosteriors;

  // Prune stale sector memory (> 6 min) and enforce hard LRU cap so burst traffic cannot grow unbounded
  if (sectorPosteriorMemory.size > 120) {
    for (const [k, v] of sectorPosteriorMemory.entries()) {
      if (now - v.updatedAt > 6 * 60 * 1000) sectorPosteriorMemory.delete(k);
    }
    while (sectorPosteriorMemory.size > 240) {
      const oldestKey = sectorPosteriorMemory.keys().next().value;
      if (oldestKey === undefined) break;
      sectorPosteriorMemory.delete(oldestKey);
    }
  }

  const instantMap = {} as Record<ThreatHypothesisId, number>;
  for (const p of instantPosteriors) {
    instantMap[p.id] = p.probability;
  }

  const prev = sectorPosteriorMemory.get(sectorKey);
  if (!prev || now - prev.updatedAt > 6 * 60 * 1000) {
    sectorPosteriorMemory.set(sectorKey, {
      probs: instantMap,
      lockedId: instantPosteriors[0].id,
      updatedAt: now
    });
    return instantPosteriors;
  }

  const alpha = 0.45;
  const blended = {} as Record<ThreatHypothesisId, number>;
  let sum = 0;
  for (const p of instantPosteriors) {
    const val = alpha * p.probability + (1 - alpha) * (prev.probs[p.id] ?? 0);
    blended[p.id] = val;
    sum += val;
  }
  const norm = sum || 1;
  const smoothed: BayesianHypothesisPosterior[] = instantPosteriors
    .map((p) => ({
      ...p,
      probability: Number((blended[p.id] / norm).toFixed(3))
    }))
    .sort((a, b) => b.probability - a.probability);

  // Hysteresis lock: keep previous winning hypothesis unless challenger beats it by >= 0.08
  const challenger = smoothed[0];
  const prevLockedEntry = smoothed.find((p) => p.id === prev.lockedId);
  let winnerId = challenger.id;
  if (prevLockedEntry && challenger.id !== prev.lockedId) {
    if (challenger.probability - prevLockedEntry.probability < 0.08) {
      winnerId = prev.lockedId;
    }
  }

  // Ensure winning hypothesis sits at index 0
  smoothed.sort((a, b) => {
    if (a.id === winnerId) return -1;
    if (b.id === winnerId) return 1;
    return b.probability - a.probability;
  });

  const savedProbs = {} as Record<ThreatHypothesisId, number>;
  for (const p of smoothed) savedProbs[p.id] = p.probability;
  sectorPosteriorMemory.set(sectorKey, {
    probs: savedProbs,
    lockedId: winnerId,
    updatedAt: now
  });

  return smoothed;
}

/**
 * Computes wind-corrected true airspeed (m/s) from empirical ground wave velocity
 * and Open-Meteo meteorological wind direction ("blowing FROM" degrees).
 */
export function computeWindAdjustedAirspeedMs(
  groundSpeedMs: number | undefined,
  headingDeg: number,
  windVector?: { speedKmh: number; directionDeg: number } | null
): number | undefined {
  if (typeof groundSpeedMs !== "number" || !Number.isFinite(groundSpeedMs)) return undefined;
  if (!windVector || !Number.isFinite(windVector.speedKmh) || !Number.isFinite(windVector.directionDeg)) {
    return groundSpeedMs;
  }
  // Meteorological directionDeg is where wind blows FROM -> add 180° for wind vector TO
  const windToDeg = (windVector.directionDeg + 180) % 360;
  const diffRad = ((headingDeg - windToDeg) * Math.PI) / 180;
  const tailwindMs = (windVector.speedKmh / 3.6) * Math.cos(diffRad);
  return Math.max(15, groundSpeedMs - tailwindMs);
}

export interface SectorClassificationResult {
  trackType: TrackType;
  modelName: string;
  inferredHypothesis?: string;
  callsign: string;
  headingDeg?: number;
  hasExplicitHeading: boolean;
  animationSpeedMs: number;
  uncertaintyRadiusM: number;
  confidence: number;
  sourceQuality: number;
  quality: DataQualityBreakdown;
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
  alertLevel?: string;
  frontlineDistKm: number;
  waveImpliedSpeedMs?: number;
  waveCrossOblast?: boolean;
  hasUpstreamWave: boolean;
  isBlanketNationwideSiren: boolean;
  bulletinText?: string;
  bulletinTargetType?: TrackType;
  corroboratingBulletins?: Array<{ text: string; targetType?: TrackType; weight: number }>;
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

  // Likelihood 1: Official UkraineAlarm v3 alert category + official Yellow (UAV) / Red (Missile) level + frontline geometry
  const lvl = (params.alertLevel || "").toLowerCase();
  if (params.alertType === "ARTILLERY") {
    weights.glide_bomb *= params.frontlineDistKm <= 70 ? 14.0 : 8.0;
    weights.unconfirmed_sector *= 0.25;
  } else if (params.alertType === "URBAN_FIGHTS") {
    weights.glide_bomb *= 9.0;
    weights.unconfirmed_sector *= 0.30;
  } else if (params.isBlanketNationwideSiren || (params.alertType === "AIR" && lvl === "red")) {
    weights.cruise_ballistic *= params.isBlanketNationwideSiren ? 12.0 : 8.5;
    weights.unconfirmed_sector *= 0.22;
  } else if (params.alertType === "AIR" && lvl === "yellow") {
    // Official Ukrainian Yellow civil-defense level = active drone attack (БпЛА)
    weights.strike_uav *= 6.5;
    weights.decoy_recon_uav *= 3.2;
    weights.unconfirmed_sector *= 0.18;
  } else if (params.frontlineDistKm <= 45) {
    weights.glide_bomb *= 1.8;
    weights.decoy_recon_uav *= 1.5;
  }

  // Likelihood 2: Empirical inter-district wave kinematics (wind-adjusted airspeed along inward corridors)
  if (params.hasUpstreamWave) {
    weights.unconfirmed_sector *= 0.45;
    const v = params.waveImpliedSpeedMs ?? 50;
    if (params.waveCrossOblast && v >= 165) {
      weights.cruise_ballistic *= 11.0;
      weights.jet_uav *= 2.0;
    } else if (v >= 105 && v < 165) {
      weights.jet_uav *= 4.8;
      weights.strike_uav *= 2.4;
    } else {
      // Sustained UAV/decoy wave speed corridor (110..360 km/h)
      weights.strike_uav *= 4.2;
      weights.decoy_recon_uav *= 2.6;
    }
  }

  // Likelihood 3: Multi-source priority-weighted Ukrainian bulletins (supports single or multi-channel consensus)
  const bulletinSignals =
    params.corroboratingBulletins && params.corroboratingBulletins.length > 0
      ? params.corroboratingBulletins
      : params.bulletinText
      ? [{ text: params.bulletinText, targetType: params.bulletinTargetType, weight: 1.0 }]
      : [];

  for (const sig of bulletinSignals) {
    const txt = sig.text.toLowerCase();
    // Strictly ignore any retrospective/humanitarian/non-weapon text — NEVER boost weapon posteriors from fallback targetType!
    if (RETROSPECTIVE_OR_NON_THREAT_RE.test(txt) || !EXPLICIT_AIR_WEAPON_RE.test(txt)) {
      continue;
    }
    const w = Math.max(0.35, Math.min(1.6, sig.weight));
    let matchedWeapon = false;

    if (/баліст|іскандер|кинджал|калібр|х-101|х-59|х-69|ракет|міг-31|ballistic|iskander|kinzhal|cruise missile|missile/i.test(txt)) {
      weights.cruise_ballistic *= Math.pow(14.0, w);
      matchedWeapon = true;
    } else if (/(?:^|[^а-яіїєґ'’])(?:каб(?:а|у|и|ів|ом|ами|ах)?|умпк|фаб)(?=$|[^а-яіїєґ'’])|авіабомб|guided aerial bomb|glide bomb|\bkab\b|umpk/i.test(txt)) {
      weights.glide_bomb *= Math.pow(13.0, w);
      matchedWeapon = true;
    } else if (/реактив|турбореактив|jet-powered|jet uav|jet drone/i.test(txt)) {
      weights.jet_uav *= Math.pow(14.0, w);
      matchedWeapon = true;
    } else if (/гербера|пародія|імітат|хибн|zala|supercam|орлан|розвід|reconnaissance|recon uav/i.test(txt)) {
      weights.decoy_recon_uav *= Math.pow(13.0, w);
      matchedWeapon = true;
    } else if (/геран|італмас|молнія|ударн.*бпла|шахед|attack drone|shahed|geran/i.test(txt)) {
      weights.strike_uav *= Math.pow(10.0, w);
      weights.decoy_recon_uav *= Math.pow(3.2, w);
      matchedWeapon = true;
    } else if (/(?:^|[^а-яіїєґ'’])(?:дрон|бпла)(?=$|[^а-яіїєґ'’])|\buav\b|\bdrone\b/i.test(txt)) {
      // Generic UAV mention without strike/Geran marker — spread mass softly instead of forcing strike_uav
      weights.strike_uav *= Math.pow(3.8, w);
      weights.decoy_recon_uav *= Math.pow(3.6, w);
      matchedWeapon = true;
    }

    if (matchedWeapon) {
      weights.unconfirmed_sector *= Math.pow(0.24, Math.min(1.2, w));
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
    (a) =>
      a.alertType === "AIR" &&
      Number.isFinite(a.freshestTs) &&
      a.freshestTs <= now + 120_000 &&
      now - a.freshestTs <= 35 * 60 * 1000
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
    sectorKey,
    sourceOrigin = "ukrainealarm_v3",
    place,
    regionName,
    regionType,
    alertType,
    alertLevel,
    freshestTs,
    now,
    frontlineDistKm,
    inwardHeadingDeg,
    waveHeadingDeg,
    waveImpliedSpeedMs,
    waveCrossOblast,
    upstreamCity,
    isBlanketNationwideSiren,
    recentBulletins,
    thermalHotspots,
    windVector
  } = input;

  const ageMin = Math.max(0, Math.round((now - freshestTs) / 60_000));
  const alertTimeKyiv = new Date(freshestTs).toLocaleTimeString("uk-UA", {
    timeZone: "Europe/Kyiv",
    hour: "2-digit",
    minute: "2-digit"
  });

  // 1. Strict provenance & spatial gate (<= 25 min, <= 25 km, active in-flight threat ONLY)
  //    Prevents aftermath news (Red Cross / damaged buildings) and distant cities (55 km away)
  //    from contaminating or upgrading unrelated district air-raid sirens.
  const nearbyRaw = recentBulletins.filter(
    (b) =>
      isActiveAirThreatBulletin(b.text) &&
      Math.max(0, (now - b.publishedAt) / 60_000) <= 25 &&
      haversineMeters(place.lat, place.lon, b.lat, b.lon) <= 25_000
  );
  const deduped = deduplicateBulletins(nearbyRaw, now);
  const contradictionResult = resolveContradictions(deduped);
  const cleanBulletins = contradictionResult.resolved;

  const perChannelBest = new Map<
    string,
    { bulletin: CorroboratingBulletin; distM: number; weight: number; qualityScore: number; entropy: number; conflictNote?: string }
  >();
  for (const b of cleanBulletins) {
    const bAgeMin = Math.max(0, (now - b.publishedAt) / 60_000);
    const distM = haversineMeters(place.lat, place.lon, b.lat, b.lon);
    const priority = getSourcePriorityWeight(b.channel);
    const freshness = Math.exp(-bAgeMin / 22);
    const proximity = Math.exp(-(distM / 1000) / 45);
    const score = priority * freshness * proximity * Math.max(0.5, b.quality.qualityScore);
    const chKey = b.channel.toLowerCase();
    const prev = perChannelBest.get(chKey);
    if (!prev || score > prev.weight) {
      perChannelBest.set(chKey, {
        bulletin: b,
        distM,
        weight: score,
        qualityScore: b.quality.qualityScore,
        entropy: b.quality.contradictionEntropy,
        conflictNote: b.quality.contradictionResolved
      });
    }
  }

  const matchedChannels = Array.from(perChannelBest.values()).sort((a, b) => b.weight - a.weight);
  const topChannelMatch = matchedChannels[0] ?? null;
  const bestBulletin = topChannelMatch?.bulletin ?? null;
  const bestBulletinDist = topChannelMatch?.distM ?? Infinity;
  const maxConflictEntropy = matchedChannels.reduce((acc, m) => Math.max(acc, m.entropy), 0);
  const conflictNote = matchedChannels.find((m) => m.conflictNote)?.conflictNote;

  // 2. Cross-corroborate against fresh NASA FIRMS VIIRS thermal anomalies within 18 km
  const nearThermal = thermalHotspots.find(
    (h) => now - h.timestamp <= 3 * 3600 * 1000 && haversineMeters(place.lat, place.lon, h.lat, h.lon) <= 18_000
  );

  // 3. Wind-adjusted empirical wave airspeed (Open-Meteo meteorological correction)
  const effectiveWaveSpeedMs = computeWindAdjustedAirspeedMs(waveImpliedSpeedMs, waveHeadingDeg, windVector);

  // 4. Run multi-source Bayesian posterior inference + temporal EMA hysteresis
  const instantPosteriors = computeBayesianThreatPosteriors({
    alertType,
    alertLevel,
    frontlineDistKm,
    waveImpliedSpeedMs: effectiveWaveSpeedMs,
    waveCrossOblast,
    hasUpstreamWave: Boolean(upstreamCity),
    isBlanketNationwideSiren,
    corroboratingBulletins: matchedChannels.slice(0, 5).map((m) => ({
      text: m.bulletin.text,
      targetType: m.bulletin.targetType,
      weight: Math.min(1.35, 0.55 + m.weight * 0.85)
    })),
    hasThermalCorroboration: Boolean(nearThermal)
  });

  const posteriors = applyTemporalPosteriorHysteresis(sectorKey, instantPosteriors, now);
  const top = posteriors[0];
  const second = posteriors[1];
  const topMeta = HYPOTHESIS_META[top.id];

  // STRICT FACT-VS-INFERENCE SEPARATION:
  // Uncorroborated AIR district sirens (where alertLevel Red/Yellow comes from generic regional alarm fallback
  // with NO explicit Air Force / OSINT weapon bulletin within <= 25 km and <= 25 min) MUST remain strictly
  // `unknown` ("Повітряна тривога (тип не підтверджено)") — NEVER confirmed missiles or confirmed UAVs!
  // Specific confirmed classes require explicit weapon corroboration, ARTILLERY, URBAN_FIGHTS, or >=12-oblast blanket alarm.
  const hasExplicitBulletinWeapon = matchedChannels.some((m) => hasExplicitWeaponMention(m.bulletin.text));
  const hasExplicitFactualClass =
    alertType === "ARTILLERY" ||
    alertType === "URBAN_FIGHTS" ||
    isBlanketNationwideSiren ||
    (hasExplicitBulletinWeapon && top.id !== "unconfirmed_sector");

  const hasExplicitGlideBombBulletin = matchedChannels.some((m) =>
    /(?:^|[^а-яіїєґ'’])(?:каб(?:а|у|и|ів|ом|ами|ах)?|умпк|фаб)(?=$|[^а-яіїєґ'’])|авіабомб|guided aerial bomb|glide bomb/i.test(m.bulletin.text)
  );
  const factualTrackType: TrackType =
    alertType === "ARTILLERY"
      ? "bomb"
      : alertType === "URBAN_FIGHTS"
      ? "unknown"
      : hasExplicitBulletinWeapon && top.id !== "unconfirmed_sector"
      ? topMeta.trackType
      : isBlanketNationwideSiren
      ? "munition"
      : "unknown";

  const factualLabelUk =
    alertType === "ARTILLERY" && !hasExplicitGlideBombBulletin
      ? "Загроза артобстрілу"
      : alertType === "URBAN_FIGHTS"
      ? "Загроза вуличних боїв"
      : hasExplicitBulletinWeapon && top.id !== "unconfirmed_sector"
      ? topMeta.labelUk
      : isBlanketNationwideSiren
      ? "Загальнонаціональна ракетна загроза"
      : "Повітряна тривога (тип не підтверджено)";
  const inferredHypothesis =
    !hasExplicitFactualClass && top.id !== "unconfirmed_sector"
      ? `${top.labelUk} (${Math.round(top.probability * 100)}% гіпотеза)`
      : undefined;

  // Mathematical 4-dimensional data quality score (R, F, C, P -> Q)
  const isOfficialSiren = sourceOrigin === "ukrainealarm_v3";
  const explicitHeadingMatch = matchedChannels.find(
    (m) => typeof m.bulletin.heading === "number" && Number.isFinite(m.bulletin.heading) && m.bulletin.heading >= 0
  );
  const quality = evaluateMessageQuality({
    channel: isOfficialSiren ? "gov:ukrainealarm_v3" : (bestBulletin?.channel || "web:consensus"),
    corroboratingChannels: matchedChannels.map((m) => m.bulletin.channel),
    corroboratingTexts: matchedChannels.map((m) => m.bulletin.text),
    text: bestBulletin?.text || `Офіційна тривога ДСНС/ОВА (${regionName})`,
    publishedAt: freshestTs,
    now,
    lat: place.lat,
    lon: place.lon,
    targetType: factualTrackType,
    hasExplicitClass: hasExplicitFactualClass,
    hasExplicitDirection: Boolean(explicitHeadingMatch),
    isOfficialSiren
  });
  if (maxConflictEntropy > 0) {
    quality.contradictionEntropy = maxConflictEntropy;
    quality.contradictionResolved = conflictNote;
    quality.qualityScore = Number(
      Math.max(0.25, quality.qualityScore * (1 - 0.20 * maxConflictEntropy)).toFixed(3)
    );
  }

  const evidence: string[] = [
    isOfficialSiren ? "official_air_force_bulletin" : "multi_source_rss_consensus",
    "air_defense_osint",
    "bayesian_multi_hypothesis",
    `quality_${Math.round(quality.qualityScore * 100)}pct`,
    `fact_${quality.factStatus}`
  ];
  const corroboratedBy: string[] = isOfficialSiren ? ["ДСНС / ОВА"] : [];
  // Never fabricate an inward frontline heading when no explicit course or verified wave vector exists
  let headingDeg: number | undefined =
    hasExplicitFactualClass && factualTrackType !== "unknown" && upstreamCity
      ? waveHeadingDeg
      : undefined;
  let hasExplicitHeading = Boolean(upstreamCity && hasExplicitFactualClass && factualTrackType !== "unknown");
  let callsign = isOfficialSiren ? "ДСНС / ППО" : "Консенсус ППО";

  if (matchedChannels.length > 0) {
    const channelLabels = matchedChannels
      .slice(0, 3)
      .map((m) => m.bulletin.channel.replace(/^(gov|web):/i, ""));
    corroboratedBy.push(...channelLabels);
    if (matchedChannels.length > 3) {
      corroboratedBy.push(`+${matchedChannels.length - 3} джерел`);
    }
    evidence.push("cross_source_bulletin_corroborated");
    if (quality.independentOriginsCount >= 2) {
      evidence.push("multi_source_consensus");
    }
    callsign = isOfficialSiren ? "ДСНС / Зведення ППО" : `Консенсус (${quality.independentOriginsCount} дж.)`;
    if (explicitHeadingMatch && typeof explicitHeadingMatch.bulletin.heading === "number") {
      headingDeg = Math.round(explicitHeadingMatch.bulletin.heading);
      hasExplicitHeading = true;
    }
  }
  if (upstreamCity && alertType === "AIR") {
    corroboratedBy.push(`суміжна тривога ${upstreamCity} → ${place.nameUk}`);
    evidence.push(waveCrossOblast && (effectiveWaveSpeedMs ?? 0) >= 165 ? "high_speed_wave_kinematics" : "district_wave_corroborated");
  }
  if (nearThermal) {
    corroboratedBy.push("NASA FIRMS VIIRS");
    evidence.push("thermal_viirs_corroborated");
  }
  if (windVector && typeof waveImpliedSpeedMs === "number") {
    evidence.push("open_meteo_wind_compensated");
  }
  if (maxConflictEntropy > 0) {
    evidence.push("contradiction_resolved");
  }

  // Confidence strictly grounded in independent origin count (syndicated copies do not boost certainty!)
  const freshnessFactor = Math.max(0.68, Math.exp(-ageMin / 140));
  const multiSourceBoost =
    quality.independentOriginsCount > 0
      ? Math.min(0.16, 0.05 + Math.max(0, quality.independentOriginsCount - 1) * 0.045)
      : 0;
  const rawCertainty = Math.min(
    0.95,
    (0.42 + quality.qualityScore * 0.30 + top.probability * 0.22 + multiSourceBoost + (nearThermal ? 0.05 : 0)) *
      freshnessFactor *
      (1 - 0.20 * maxConflictEntropy)
  );
  const confidence = Number(Math.max(0.35, rawCertainty).toFixed(2));
  const sourceQuality = Number(Math.max(0.45, Math.min(0.97, quality.qualityScore)).toFixed(2));

  const baseUncertaintyM =
    bestBulletin && bestBulletinDist < 15_000
      ? 3500
      : regionType === "Community"
      ? 4000
      : 6000;
  const uncertaintyRadiusM = Math.round(baseUncertaintyM * (1 + 0.35 * maxConflictEntropy));

  const probBreakdown = second && second.probability >= 0.10
    ? `${top.labelUk} ${Math.round(top.probability * 100)}% · ${second.labelUk} ${Math.round(second.probability * 100)}%`
    : `${top.labelUk} ${Math.round(top.probability * 100)}%`;

  const qualityNote = `Якість Q=${Math.round(quality.qualityScore * 100)}% (R=${Math.round(quality.reliability * 100)}%, F=${Math.round(quality.freshness * 100)}%, C=${Math.round(quality.completeness * 100)}%)`;
  const waveNote = bestBulletin
    ? `зведення: «${bestBulletin.text.slice(0, 90)}»`
    : inferredHypothesis
    ? `фактично: тип цілі не підтверджено (гіпотеза: ${inferredHypothesis})`
    : `сектор ${place.nameUk} · координати за офіційною тривогою району (швидкість і курс не вимірюються)`;

  const originHeader = isOfficialSiren
    ? `Офіційна тривога ДСНС/ОВА (${regionName}, о ${alertTimeKyiv}, ${ageMin} хв тому)`
    : `Консенсус оперативних зведень (${regionName}, о ${alertTimeKyiv}, ${ageMin} хв тому)`;

  const provenanceSummary = !hasExplicitFactualClass
    ? `Офіційна тривога ДСНС/ОВА (${regionName}, о ${alertTimeKyiv}, ${ageMin} хв тому) · Активна сирена цивільного захисту — конкретний тип повітряної цілі в цьому районі не підтверджено.`
    : `${originHeader} · ` +
      `${qualityNote} · Ймовірність: ${probBreakdown} [${corroboratedBy.join(" + ")}] — ${waveNote}`;

  return {
    trackType: factualTrackType,
    modelName: `${factualLabelUk} · ${place.nameUk}`,
    inferredHypothesis,
    callsign,
    headingDeg,
    hasExplicitHeading,
    // Strictly 0 m/s for textual/siren OSINT records (AGENTS.md: zero fake speed or coordinate drift)
    animationSpeedMs: 0,
    uncertaintyRadiusM,
    confidence,
    sourceQuality,
    quality,
    evidence,
    provenanceSummary,
    corroboratedBy,
    posteriors
  };
}
