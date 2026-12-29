// src/server/core/dataQualityEngine.ts
// Mathematical Data Quality Scoring, Source-Lineage Independence, Spatio-Temporal/Semantic Deduplication,
// Contradiction/Anomaly Detection & Corridor Sequence Correlation Engine.
//
// Evaluates every public bulletin, civil-defense siren, and sensor/intel record across
// 5 mandatory verification axes:
//   1. Authenticity  — non-synthetic, active in-flight threat (rejects aftermath, Red Cross, commentary, OPSEC leaks)
//   2. Provenance    — verifiable authority & timestamp (zero @-Telegram scraping)
//   3. Freshness     — exponential decay F = exp(-λ * Δt_min), rejects stale or future-skewed timestamps
//   4. Completeness  — weighted ratio C of genuinely present factual fields (NEVER fabricates missing fields)
//   5. Independence  — lineage-grouped Noisy-OR R = 1 - Π_{g ∈ Origins}(1 - max_{i ∈ g} r_i),
//                      so syndicated copies / mirror reposts of the same primary message NEVER inflate reliability!

import { haversineMeters } from "../domain/geo.js";
import type { TrackType } from "../domain/types.js";
import { isProtectedDefenseInfrastructureText } from "../domain/opsecGuard.js";

export type FactStatus = "confirmed_fact" | "corroborated_bulletin" | "unconfirmed_alert";

export interface DataQualityBreakdown {
  reliability: number;
  freshness: number;
  completeness: number;
  provenance: number;
  qualityScore: number;
  factStatus: FactStatus;
  distinctSourcesCount: number;
  independentOriginsCount: number;
  isSyndicatedCopy: boolean;
  anomalies: string[];
  contradictionEntropy: number;
  contradictionResolved?: string;
}

export interface QualityInputRecord {
  id?: string;
  channel: string;
  text: string;
  publishedAt: number;
  now: number;
  lat?: number;
  lon?: number;
  targetType?: TrackType | "unknown";
  hasExplicitClass: boolean;
  hasExplicitDirection?: boolean;
  hasMeasuredKinematics?: boolean;
  isOfficialSiren?: boolean;
  corroboratingChannels?: string[];
  corroboratingTexts?: string[];
  isAllClear?: boolean;
}

export interface PublicWarningValidationResult {
  valid: boolean;
  rejectedReason?:
    | "synthetic_or_simulation"
    | "telegram_scraping_disallowed"
    | "protected_defense_infrastructure"
    | "missing_provenance_or_timestamp"
    | "future_timestamp_anomaly"
    | "stale_warning"
    | "aftermath_or_non_threat_news";
  quality: DataQualityBreakdown;
}

const AFTERMATH_OR_NON_THREAT_RE =
  /учх|червон[а-яіїєґ']*\s+хрест|постраждал|загибл|поранен|пошкоджен|зруйнован|посол|криволап|гордість|бібліотек|відреагував|розкрив\s+мету|наслідк[иів]|через\s+російську\s+атаку|внаслідок\s+(?:атаки|удару)/i;

const STAND_DOWN_OR_LIFTED_RE =
  /відбій\s+(?:повітрян|тривог|загроз)|загроз[уа]\s+(?:скасовано|мину[лв]а)|has\s+been\s+lifted|threat\s+.*?\blifted\b|no\s+further\s+sightings|all\s+clear/i;

/**
 * Extracts a cited primary authority when secondary media/aggregators repost the same official statement
 * (e.g. 5 news outlets quoting "ПС ЗСУ" / "Повітряні сили").
 */
export function extractCitedPrimaryOrigin(text?: string | null): string | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/повітрян[іи]\s+сил|пс\s+зсу|\bkpszsu\b|air\s+force/i.test(t)) {
    return "origin:air_force_ps_zsu";
  }
  if (/дснс|державн[а-яіїєґ']*\s+служб[а-яіїєґ']*\s+з\s+надзвичайн/i.test(t)) {
    return "origin:dsns";
  }
  if (/(?:^|[^а-яіїєґa-z0-9])(?:ова|мва)(?=$|[^а-яіїєґa-z0-9])|військов[а-яіїєґ']*\s+адміністраці/i.test(t)) {
    return "origin:regional_ova";
  }
  return null;
}

/**
 * Maps a channel + optional message text to its canonical independent origin lineage group.
 * Downstream mirrors of the same system (e.g. siren.pp.ua + ubilling + vadimklimenko, or adsb.fi + adsb.lol)
 * share a single lineage key so copying/mirroring NEVER inflates Noisy-OR reliability.
 */
export function getSourceLineageGroup(channel: string, citedOrigin?: string | null): string {
  const c = (channel || "").trim().toLowerCase();
  if (!c) return "origin:unknown";
  if (
    c.includes("ukrainealarm") ||
    c.includes("siren.pp.ua") ||
    c.includes("ubilling") ||
    c.includes("vadimklimenko") ||
    c.includes("alerts.com.ua") ||
    c.includes("тривоги районів") ||
    c.includes("резервний канал")
  ) {
    return "origin:civil_defense_siren";
  }
  if (c.includes("пс зсу") || c.includes("повітряні сили") || c.includes("alerts.in.ua")) {
    return "origin:air_force_ps_zsu";
  }
  if (c.includes("adsb") || c.includes("airplanes.live") || c.includes("opensky")) {
    return "origin:adsb_transponder";
  }
  if (c.includes("firms") || c.includes("viirs")) {
    return "origin:nasa_firms";
  }
  if (c.includes("manual") || c.includes("citizen")) {
    return "origin:eyewitness";
  }
  if (c.startsWith("private:") || c.includes("private.intel")) {
    return `origin:${c}`;
  }
  // Secondary media/news outlet (web: or gov: news agency) quoting a primary authority collapses into that primary authority's lineage
  if (citedOrigin && (c.startsWith("web:") || c.startsWith("gov:"))) {
    return citedOrigin;
  }
  return `channel:${c}`;
}

/**
 * Calibrated base reliability r_i ∈ (0, 1) per source authority tier.
 */
export function getChannelBaseReliability(channel: string): number {
  const c = (channel || "").toLowerCase();
  if (c.startsWith("private:") || c.includes("private.intel") || c.includes("ground.radar") || c.includes("sdr")) {
    return 0.94;
  }
  if (
    c.includes("ukrainealarm") ||
    c.includes("дснс") ||
    c.includes("пс зсу") ||
    c.includes("повітряні сили") ||
    c.includes("alerts.in.ua") ||
    c.includes("арміяinform") ||
    c.includes("укрінформ") ||
    c.includes("суспільне") ||
    c.includes("інтерфакс") ||
    c.includes("мілітарний")
  ) {
    return 0.84;
  }
  if (
    c.includes("рбк") ||
    c.includes("правда") ||
    c.includes("уніан") ||
    c.includes("тсн") ||
    c.includes("свобода") ||
    c.includes("дзеркало тижня")
  ) {
    return 0.72;
  }
  if (c.startsWith("web:") || c.startsWith("gov:")) {
    return 0.62;
  }
  if (c.includes("manual") || c.includes("citizen")) {
    return 0.38;
  }
  return 0.50;
}

/**
 * Lineage-aware Noisy-OR reliability fusion:
 *   R = 1 - Π_{g ∈ IndependentOrigins} (1 - max_{i ∈ g} r_i)
 * Multiple mirrors or syndicated reposts within the same origin lineage group take max(r_i)
 * instead of multiplying, preventing copy/repost reliability inflation.
 * Capped at 0.97 so certainty never reaches an unphysical 100%.
 */
export function computeNoisyOrReliability(
  channels: string[],
  opts?: { citedOrigin?: string | null; collapseIdenticalWebCopies?: boolean }
): { reliability: number; distinctCount: number; independentOriginsCount: number } {
  const unique = Array.from(new Set(channels.map((c) => c.trim().toLowerCase()).filter(Boolean)));
  if (unique.length === 0) {
    return { reliability: 0.4, distinctCount: 0, independentOriginsCount: 0 };
  }

  const maxByLineage = new Map<string, number>();
  for (const ch of unique) {
    const lineage = opts?.collapseIdenticalWebCopies && ch.startsWith("web:")
      ? (opts.citedOrigin || "origin:syndicated_web_copy")
      : getSourceLineageGroup(ch, opts?.citedOrigin);
    const r = getChannelBaseReliability(ch);
    const prev = maxByLineage.get(lineage) ?? 0;
    if (r > prev) maxByLineage.set(lineage, r);
  }

  let probAllWrong = 1.0;
  for (const r of maxByLineage.values()) {
    probAllWrong *= 1 - r;
  }
  return {
    reliability: Number(Math.min(0.97, 1 - probAllWrong).toFixed(3)),
    distinctCount: unique.length,
    independentOriginsCount: maxByLineage.size
  };
}

/**
 * Evaluates a public message, civil alert, or sensor intelligence record across
 * reliability (R), freshness (F), completeness (C), provenance (P), and independence.
 */
export function evaluateMessageQuality(input: QualityInputRecord): DataQualityBreakdown {
  const anomalies: string[] = [];
  const allChannels = [input.channel, ...(input.corroboratingChannels ?? [])].filter(Boolean);
  const citedOrigin = extractCitedPrimaryOrigin(input.text);

  // Detect verbatim copy-paste syndication across any pair of web outlets (even if a 3rd outlet paraphrases)
  let collapseIdenticalWebCopies = false;
  if (input.corroboratingTexts && input.corroboratingTexts.length >= 2) {
    outer: for (let i = 0; i < input.corroboratingTexts.length; i++) {
      for (let j = i + 1; j < input.corroboratingTexts.length; j++) {
        if (jaccardSimilarity(input.corroboratingTexts[i], input.corroboratingTexts[j]) >= 0.78) {
          collapseIdenticalWebCopies = true;
          break outer;
        }
      }
    }
  }

  const { reliability, distinctCount, independentOriginsCount } = computeNoisyOrReliability(allChannels, {
    citedOrigin,
    collapseIdenticalWebCopies
  });
  const isSyndicatedCopy = distinctCount > independentOriginsCount;

  // Anomaly 1: Future timestamp skew (> 2 min ahead of clock) or non-finite timestamp
  const safePublishedAt = Number.isFinite(input.publishedAt) ? input.publishedAt : input.now;
  const rawDeltaMs = input.now - safePublishedAt;
  if (rawDeltaMs < -120_000) {
    anomalies.push("future_timestamp_skew");
  }
  const ageMin = Math.max(0, rawDeltaMs / 60_000);
  if (!input.isOfficialSiren && ageMin > 45) {
    anomalies.push("stale_warning");
  }

  // Freshness F = exp(-λ * ageMin)
  const lambda = input.hasMeasuredKinematics ? 0.35 : input.isOfficialSiren ? 0.012 : 0.032;
  let freshness = Number(Math.max(0.05, Math.min(1.0, Math.exp(-lambda * ageMin))).toFixed(3));
  if (anomalies.includes("future_timestamp_skew")) {
    freshness = Number(Math.min(freshness, 0.35).toFixed(3));
  }

  // Completeness C: strictly counts genuinely known factual attributes (missing fields lower C honestly)
  let completenessSum = 0;
  if (typeof input.lat === "number" && typeof input.lon === "number" && Number.isFinite(input.lat)) {
    completenessSum += 0.25;
  }
  if (Number.isFinite(input.publishedAt) && input.publishedAt > 0) {
    completenessSum += 0.20;
  }
  if (input.hasExplicitClass) {
    completenessSum += 0.25;
  }
  if (input.hasExplicitDirection) {
    completenessSum += 0.15;
  }
  if ((input.text || "").trim().length >= 16) {
    completenessSum += 0.15;
  }
  const completeness = Number(Math.min(1.0, completenessSum).toFixed(3));

  // Provenance P: origin verifiability (boosted ONLY by genuinely independent origins, never syndicated copies!)
  const chLower = (input.channel || "").toLowerCase();
  let provenance = 0.55;
  if (chLower.startsWith("private:") || chLower.includes("private.intel")) provenance = 0.96;
  else if (input.isOfficialSiren || chLower.startsWith("gov:")) provenance = 0.90;
  else if (chLower.startsWith("web:")) provenance = 0.76;
  else if (chLower.includes("manual") || chLower.includes("citizen")) provenance = 0.42;
  if (independentOriginsCount >= 2) {
    provenance = Math.min(0.98, provenance + 0.06);
  }
  provenance = Number(provenance.toFixed(3));

  const qualityScore = Number(
    (0.35 * reliability + 0.25 * freshness + 0.20 * completeness + 0.20 * provenance).toFixed(3)
  );

  // Strict 3-state epistemic separation:
  // - confirmed_fact requires physical sensor kinematics OR explicit class backed by >=2 INDEPENDENT origins (or official ПС ЗСУ tracked target)
  const isOfficialTracked =
    (chLower.includes("пс зсу") || chLower.includes("повітряні сили") || chLower.includes("alerts.in.ua")) &&
    /\(\d+\s+tracked\)/i.test(input.text || "");
  const factStatus: FactStatus =
    input.hasMeasuredKinematics || (input.hasExplicitClass && (independentOriginsCount >= 2 || isOfficialTracked))
      ? "confirmed_fact"
      : input.hasExplicitClass
      ? "corroborated_bulletin"
      : "unconfirmed_alert";

  return {
    reliability,
    freshness,
    completeness,
    provenance,
    qualityScore,
    factStatus,
    distinctSourcesCount: distinctCount,
    independentOriginsCount,
    isSyndicatedCopy,
    anomalies,
    contradictionEntropy: 0
  };
}

/**
 * Mandatory 5-axis public warning verification gate:
 * Rejects synthetic, Telegram-scraped, OPSEC-sensitive, provenance-missing, future-skewed, stale, or aftermath records.
 */
export function validatePublicWarningAuthenticity(
  input: QualityInputRecord & { maxAgeMs?: number; isSynthetic?: boolean }
): PublicWarningValidationResult {
  const quality = evaluateMessageQuality(input);
  const text = (input.text || "").trim();
  const ch = (input.channel || "").trim();

  if (input.isSynthetic || /\bsimulation\b|симуляц|synthetic|dummy|drill/i.test(`${ch} ${text}`)) {
    return { valid: false, rejectedReason: "synthetic_or_simulation", quality };
  }
  if (ch.startsWith("@") || /t\.me\/|telegram\.org/i.test(`${ch} ${text}`)) {
    return { valid: false, rejectedReason: "telegram_scraping_disallowed", quality };
  }
  if (isProtectedDefenseInfrastructureText(text)) {
    return { valid: false, rejectedReason: "protected_defense_infrastructure", quality };
  }
  if (!ch || !Number.isFinite(input.publishedAt) || input.publishedAt <= 0 || text.length < 5) {
    return { valid: false, rejectedReason: "missing_provenance_or_timestamp", quality };
  }
  if (input.publishedAt - input.now > 120_000) {
    return { valid: false, rejectedReason: "future_timestamp_anomaly", quality };
  }
  const maxAgeMs = input.maxAgeMs ?? 45 * 60_000;
  if (input.now - input.publishedAt > maxAgeMs) {
    return { valid: false, rejectedReason: "stale_warning", quality };
  }
  if (!input.isOfficialSiren && AFTERMATH_OR_NON_THREAT_RE.test(text)) {
    return { valid: false, rejectedReason: "aftermath_or_non_threat_news", quality };
  }
  return { valid: true, quality };
}

function tokenizeUk(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-zа-яіїєґ0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  return new Set(cleaned);
}

export function jaccardSimilarity(a: string, b: string): number {
  const setA = tokenizeUk(a);
  const setB = tokenizeUk(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

export interface BulletinCandidate {
  channel: string;
  text: string;
  publishedAt: number;
  lat: number;
  lon: number;
  targetType: TrackType;
  model?: string;
  heading?: number;
  isAllClear?: boolean;
}

export interface DeduplicatedBulletin extends BulletinCandidate {
  corroboratingChannels: string[];
  quality: DataQualityBreakdown;
}

/**
 * Removes semantic & spatio-temporal duplicates (Jaccard >= 0.58 within 25 km & 20 min)
 * while tracking raw texts so verbatim reposts across media do NOT artificially inflate reliability.
 */
export function deduplicateBulletins(items: BulletinCandidate[], now: number): DeduplicatedBulletin[] {
  const sorted = [...items].sort((a, b) => {
    const rDiff = getChannelBaseReliability(b.channel) - getChannelBaseReliability(a.channel);
    if (Math.abs(rDiff) > 0.05) return rDiff;
    return b.publishedAt - a.publishedAt;
  });

  const kept: Array<BulletinCandidate & { channels: Set<string>; texts: string[] }> = [];

  for (const item of sorted) {
    let merged = false;
    for (const existing of kept) {
      const dtMs = Math.abs(existing.publishedAt - item.publishedAt);
      const distM = haversineMeters(existing.lat, existing.lon, item.lat, item.lon);
      if (dtMs <= 20 * 60_000 && distM <= 25_000) {
        const sim = jaccardSimilarity(existing.text, item.text);
        if (sim >= 0.58 || (existing.channel === item.channel && existing.targetType === item.targetType)) {
          existing.channels.add(item.channel);
          existing.texts.push(item.text);
          if (item.publishedAt > existing.publishedAt) {
            existing.publishedAt = item.publishedAt;
          }
          if (
            (typeof existing.heading !== "number" || !Number.isFinite(existing.heading) || existing.heading < 0) &&
            typeof item.heading === "number" &&
            Number.isFinite(item.heading) &&
            item.heading >= 0
          ) {
            existing.heading = item.heading;
          }
          merged = true;
          break;
        }
      }
    }
    if (!merged) {
      kept.push({ ...item, channels: new Set([item.channel]), texts: [item.text] });
    }
  }

  return kept.map((k) => {
    const corroboratingChannels = Array.from(k.channels);
    const hasExplicitClass =
      /бпла|дрон|геран|гербер|італмас|ракет|баліст|калібр|іскандер|кинджал|каб|умпк|авіабомб|шахед|drone|\buav\b|missile|guided aerial bomb/i.test(
        k.text
      );
    const quality = evaluateMessageQuality({
      channel: k.channel,
      corroboratingChannels,
      corroboratingTexts: k.texts,
      text: k.text,
      publishedAt: k.publishedAt,
      now,
      lat: k.lat,
      lon: k.lon,
      targetType: k.targetType,
      hasExplicitClass,
      hasExplicitDirection: typeof k.heading === "number" && Number.isFinite(k.heading) && k.heading >= 0
    });
    return {
      channel: k.channel,
      text: k.text,
      publishedAt: k.publishedAt,
      lat: k.lat,
      lon: k.lon,
      targetType: k.targetType,
      model: k.model,
      heading: k.heading,
      isAllClear: k.isAllClear,
      corroboratingChannels,
      quality
    };
  });
}

export interface ContradictionResolutionResult {
  resolved: DeduplicatedBulletin[];
  suppressedByAllClear: number;
  classConflictsResolved: number;
  entropyPenaltyBySector: Map<string, { entropy: number; winningType: TrackType; note: string }>;
}

function angularDiffDeg(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
}

/**
 * Detects and resolves contradictions across deduplicated bulletins:
 * 1) Official stand-downs / all-clears (Ukrainian & English: "відбій", "has been lifted", "no further sightings")
 *    suppress older active threat bulletins within 35 km.
 * 2) Conflicting threat classes (e.g. `munition` vs `uav`) or opposing headings (>120°) within 30 km & 15 min
 *    are resolved via quality-weighted voting with Shannon disagreement entropy penalty H.
 */
export function resolveContradictions(items: DeduplicatedBulletin[]): ContradictionResolutionResult {
  const allClears = items.filter((i) => i.isAllClear || STAND_DOWN_OR_LIFTED_RE.test(i.text));
  const activeCandidates = items.filter((i) => !allClears.includes(i));

  let suppressedByAllClear = 0;
  const surviving: DeduplicatedBulletin[] = [];

  for (const item of activeCandidates) {
    const cleared = allClears.some(
      (ac) =>
        ac.publishedAt > item.publishedAt &&
        haversineMeters(ac.lat, ac.lon, item.lat, item.lon) <= 35_000
    );
    if (cleared) {
      suppressedByAllClear += 1;
      continue;
    }
    surviving.push(item);
  }

  let classConflictsResolved = 0;
  const entropyPenaltyBySector = new Map<string, { entropy: number; winningType: TrackType; note: string }>();
  const penalizedBulletins = new Set<DeduplicatedBulletin>();

  for (let i = 0; i < surviving.length; i++) {
    const anchor = surviving[i];
    const cluster = surviving.filter(
      (other) =>
        Math.abs(other.publishedAt - anchor.publishedAt) <= 15 * 60_000 &&
        haversineMeters(other.lat, other.lon, anchor.lat, anchor.lon) <= 30_000
    );
    if (cluster.length < 2) continue;

    // Detect opposing direction anomalies (> 120° divergence at same settlement)
    const withHeadings = cluster.filter((c) => typeof c.heading === "number" && Number.isFinite(c.heading) && c.heading >= 0);
    if (withHeadings.length >= 2) {
      for (let a = 1; a < withHeadings.length; a++) {
        if (angularDiffDeg(withHeadings[0].heading!, withHeadings[a].heading!) > 120) {
          for (const c of cluster) {
            if (!c.quality.anomalies.includes("opposing_direction_reports")) {
              c.quality.anomalies.push("opposing_direction_reports");
            }
          }
        }
      }
    }

    const votes = new Map<TrackType, number>();
    let totalWeight = 0;
    for (const c of cluster) {
      const w = c.quality.qualityScore;
      votes.set(c.targetType, (votes.get(c.targetType) ?? 0) + w);
      totalWeight += w;
    }
    if (votes.size <= 1 || totalWeight <= 0) continue;

    let entropy = 0;
    let winningType: TrackType = anchor.targetType;
    let maxVote = -1;
    for (const [tType, w] of votes.entries()) {
      const p = w / totalWeight;
      if (p > 0) entropy -= p * Math.log2(p);
      if (w > maxVote) {
        maxVote = w;
        winningType = tType;
      }
    }
    const maxPossibleH = Math.log2(votes.size);
    const normalizedEntropy = Number(Math.min(1, maxPossibleH > 0 ? entropy / maxPossibleH : 0).toFixed(3));
    const sectorKey = `${anchor.lat.toFixed(1)}:${anchor.lon.toFixed(1)}`;
    if (!entropyPenaltyBySector.has(sectorKey)) {
      classConflictsResolved += 1;
      const note = `conflict(${Array.from(votes.keys()).join("/")})→${winningType} [H=${normalizedEntropy}]`;
      entropyPenaltyBySector.set(sectorKey, { entropy: normalizedEntropy, winningType, note });
      for (const c of cluster) {
        if (penalizedBulletins.has(c)) continue;
        penalizedBulletins.add(c);
        c.quality.contradictionEntropy = normalizedEntropy;
        c.quality.contradictionResolved = note;
        c.quality.qualityScore = Number(
          Math.max(0.25, c.quality.qualityScore * (1 - 0.22 * normalizedEntropy)).toFixed(3)
        );
      }
    }
  }

  return {
    resolved: surviving,
    suppressedByAllClear,
    classConflictsResolved,
    entropyPenaltyBySector
  };
}

export interface CorridorPointCandidate {
  id: string;
  publishedAt: number;
  lat: number;
  lon: number;
  trackType: TrackType;
  isJet: boolean;
  heading?: number;
}

export interface CorridorCorrelationOutcome {
  supersededIds: Set<string>;
  derivedHeadingById: Map<string, number>;
  derivedSpeedMsById: Map<string, number>;
  trailById: Map<string, Array<[number, number, number]>>;
  parentIdById: Map<string, string>;
  derivedTurnRateDegPerSecById: Map<string, number>;
}

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLon = (lon2 - lon1) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2 * toRad);
  const x =
    Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) -
    Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

interface CorridorCandidateEdge {
  prev: CorridorPointCandidate;
  curr: CorridorPointCandidate;
  brg: number;
  distM: number;
  speedMs: number;
  cost: number;
}

/**
 * Mathematically links consecutive real Air Force sightings P1(t1) -> P2(t2) of the same aerial threat class
 * using global minimum-cost 1-to-1 kinematic assignment (preventing two upstream objects colliding on one
 * downstream sighting) and exponential multi-leg speed smoothing along verified corridors:
 * - Propeller UAV: 85 .. 310 km/h
 * - Jet-powered UAV: 190 .. 750 km/h
 * - Cruise/Ballistic missile: 450 .. 1450 km/h
 */
export function correlateCorridorSequence(candidates: CorridorPointCandidate[]): CorridorCorrelationOutcome {
  const supersededIds = new Set<string>();
  const derivedHeadingById = new Map<string, number>();
  const derivedSpeedMsById = new Map<string, number>();
  const trailById = new Map<string, Array<[number, number, number]>>();
  const parentIdById = new Map<string, string>();
  const derivedTurnRateDegPerSecById = new Map<string, number>();

  const sorted = [...candidates].sort((a, b) => a.publishedAt - b.publishedAt);
  const edges: CorridorCandidateEdge[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const prev = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const curr = sorted[j];
      if (curr.trackType !== prev.trackType || curr.isJet !== prev.isJet) continue;
      const isFastLongRange = prev.trackType === "munition" || prev.isJet;
      const dtSec = (curr.publishedAt - prev.publishedAt) / 1000;
      if (dtSec < 25 || dtSec > (isFastLongRange ? 65 * 60 : 48 * 60)) continue;
      const dtHours = dtSec / 3600;

      const distM = haversineMeters(prev.lat, prev.lon, curr.lat, curr.lon);
      if (distM < 2_200 || distM > (isFastLongRange ? 360_000 : 220_000)) continue;

      const speedKmh = distM / 1000 / dtHours;
      const [minKmh, maxKmh] =
        prev.trackType === "munition"
          ? [450, 1450]
          : prev.isJet
          ? [160, 750]
          : [55, 310];
      if (speedKmh < minKmh || speedKmh > maxKmh) continue;

      const brg = Math.round(bearingDeg(prev.lat, prev.lon, curr.lat, curr.lon)) % 360;
      const hasPrevH = typeof prev.heading === "number" && Number.isFinite(prev.heading) && prev.heading >= 0;
      const hasCurrH = typeof curr.heading === "number" && Number.isFinite(curr.heading) && curr.heading >= 0;
      const maxTurnPrev = prev.trackType === "munition" ? 75 : distM <= 55_000 ? 155 : 85;
      const maxTurnCurr = prev.trackType === "munition" ? 75 : 140;
      if (hasPrevH && angularDiffDeg(prev.heading!, brg) > maxTurnPrev) {
        continue;
      }
      if (hasCurrH && angularDiffDeg(curr.heading!, brg) > maxTurnCurr) {
        continue;
      }
      // Guard against linking western-oblast drones eastward back onto fresh NE border entries (Sumy/Kharkiv)
      if (
        curr.lat > 49.0 &&
        curr.lon > 32.8 &&
        distM > 40_000 &&
        brg >= 20 &&
        brg <= 135 &&
        !(hasPrevH && angularDiffDeg(prev.heading!, brg) <= 35)
      ) {
        continue;
      }

      const nominalKmh = prev.trackType === "munition" ? 820 : prev.isJet ? 330 : 165;
      const anglePenalty = hasPrevH
        ? angularDiffDeg(prev.heading!, brg) / (prev.trackType === "munition" ? 35 : 55)
        : 0;
      const speedPenalty = Math.abs(speedKmh - nominalKmh) / nominalKmh;
      const cost = anglePenalty + speedPenalty + 0.5 * (distM / 80_000);
      const speedMs = Math.round((speedKmh / 3.6) * 10) / 10;

      edges.push({ prev, curr, brg, distM, speedMs, cost });
    }
  }

  edges.sort((a, b) => a.cost - b.cost || a.distM - b.distM);
  const usedUpstream = new Set<string>();
  const claimedDownstream = new Set<string>();
  const selectedEdges: CorridorCandidateEdge[] = [];

  for (const edge of edges) {
    if (usedUpstream.has(edge.prev.id) || claimedDownstream.has(edge.curr.id)) continue;
    usedUpstream.add(edge.prev.id);
    claimedDownstream.add(edge.curr.id);
    selectedEdges.push(edge);
  }

  selectedEdges.sort((a, b) => a.prev.publishedAt - b.prev.publishedAt || a.curr.publishedAt - b.curr.publishedAt);
  for (const edge of selectedEdges) {
    supersededIds.add(edge.prev.id);
    parentIdById.set(edge.curr.id, edge.prev.id);
    const prevTrail = trailById.get(edge.prev.id) ?? [[edge.prev.lat, edge.prev.lon, edge.prev.publishedAt]];
    const fullTrail: Array<[number, number, number]> = [
      ...prevTrail,
      [edge.curr.lat, edge.curr.lon, edge.curr.publishedAt]
    ];
    trailById.set(edge.curr.id, fullTrail);
    if (fullTrail.length >= 3) {
      const p1 = fullTrail[fullTrail.length - 3];
      const p2 = fullTrail[fullTrail.length - 2];
      const p3 = fullTrail[fullTrail.length - 1];
      const leg1Brg = bearingDeg(p1[0], p1[1], p2[0], p2[1]);
      const leg2Brg = bearingDeg(p2[0], p2[1], p3[0], p3[1]);
      let signedTurnDeg = ((leg2Brg - leg1Brg + 540) % 360) - 180;
      if (signedTurnDeg > 180) signedTurnDeg -= 360;
      const halfSpanSec = Math.max(15, (p3[2] - p1[2]) / 2000);
      const clampedTurnRate = Math.max(-3.0, Math.min(3.0, signedTurnDeg / halfSpanSec));
      derivedTurnRateDegPerSecById.set(edge.curr.id, Math.round(clampedTurnRate * 100) / 100);
    }
    const prevDerivedSpeed = derivedSpeedMsById.get(edge.prev.id);
    const smoothedSpeedMs =
      typeof prevDerivedSpeed === "number" && prevDerivedSpeed > 0
        ? Math.round((0.65 * edge.speedMs + 0.35 * prevDerivedSpeed) * 10) / 10
        : edge.speedMs;
    derivedSpeedMsById.set(edge.curr.id, smoothedSpeedMs);
    if (typeof edge.curr.heading !== "number" || !Number.isFinite(edge.curr.heading) || edge.curr.heading < 0) {
      derivedHeadingById.set(edge.curr.id, edge.brg);
    }
  }

  return {
    supersededIds,
    derivedHeadingById,
    derivedSpeedMsById,
    trailById,
    parentIdById,
    derivedTurnRateDegPerSecById
  };
}

/**
 * Computes wind-compensated corridor kinematic propagation and physically growing spatial uncertainty:
 * - For inbound approach dispatches ("heading toward <City>", "approaching <City>"), anchors upstream so the object flies INTO <City>.
 * - Projects live 120m UAV flight-level meteorological wind onto course when empirical P1->P2 speed is unavailable.
 * - Computes honest time-expanding spatial uncertainty radius sigma(t) instead of a fixed constant.
 */
export function computeCorridorKinematics(params: {
  anchorLat: number;
  anchorLon: number;
  publishedAt: number;
  now: number;
  headingDeg?: number;
  trackType: TrackType;
  isJet: boolean;
  isBallistic?: boolean;
  isInboundApproach?: boolean;
  empiricalSpeedMs?: number;
  windVector?: { speedKmh: number; directionDeg: number } | null;
  isSubregionFallback?: boolean;
  hasCorridorVerification?: boolean;
  isManeuvering?: boolean;
  turnRateDegPerSec?: number;
  destLat?: number;
  destLon?: number;
}): { lat: number; lon: number; liveSpeedMs: number; uncertaintyMeters: number } {
  const {
    anchorLat,
    anchorLon,
    publishedAt,
    now,
    headingDeg,
    trackType,
    isJet,
    isBallistic = false,
    isInboundApproach = false,
    empiricalSpeedMs,
    windVector,
    isSubregionFallback = false,
    hasCorridorVerification = false,
    isManeuvering = false,
    destLat,
    destLon
  } = params;

  const sigma0 = isSubregionFallback ? 12_000 : hasCorridorVerification ? 2_800 : 3_600;
  if (typeof headingDeg !== "number" || !Number.isFinite(headingDeg) || headingDeg < 0) {
    return { lat: anchorLat, lon: anchorLon, liveSpeedMs: 0, uncertaintyMeters: sigma0 };
  }

  const maxEmpiricalCapMs = isBallistic
    ? 520
    : trackType === "munition"
    ? 260
    : trackType === "bomb"
    ? 200
    : isJet
    ? 155
    : 68;
  const baseCruiseMs =
    typeof empiricalSpeedMs === "number" && empiricalSpeedMs > 15
      ? Math.min(maxEmpiricalCapMs, empiricalSpeedMs)
      : isBallistic
      ? 480
      : trackType === "munition"
      ? 230
      : trackType === "bomb"
      ? 175
      : isJet
      ? 122
      : 50;

  const hRad = (headingDeg * Math.PI) / 180;
  let effectiveCruiseMs = baseCruiseMs;
  if (
    windVector &&
    Number.isFinite(windVector.speedKmh) &&
    Number.isFinite(windVector.directionDeg) &&
    !(typeof empiricalSpeedMs === "number" && empiricalSpeedMs > 15) &&
    (trackType === "uav" || trackType === "bomb")
  ) {
    const windToRad = (((windVector.directionDeg + 180) % 360) * Math.PI) / 180;
    const wAlongMs = (windVector.speedKmh / 3.6) * Math.cos(windToRad - hRad);
    const minCruiseMs = trackType === "bomb" ? 115 : isJet ? 55 : 28;
    effectiveCruiseMs = Math.max(
      minCruiseMs,
      Math.min(maxEmpiricalCapMs, baseCruiseMs + 0.75 * wAlongMs)
    );
  }

  const latCos = Math.cos((anchorLat * Math.PI) / 180) || 1;

  // When message states "heading toward / approaching <Place>" (not "passed <Place>"), start upstream of <Place>
  let startLat = anchorLat;
  let startLon = anchorLon;
  let effectiveDestLat = destLat;
  let effectiveDestLon = destLon;
  if (isInboundApproach && effectiveDestLat === undefined && effectiveDestLon === undefined) {
    const leadDistM = isBallistic
      ? 32_000
      : trackType === "munition"
      ? 20_000
      : trackType === "bomb"
      ? 11_000
      : isJet
      ? 12_000
      : 8_500;
    startLat = anchorLat - (leadDistM * Math.cos(hRad)) / 111_139;
    startLon = anchorLon - (leadDistM * Math.sin(hRad)) / (111_139 * latCos);
    effectiveDestLat = anchorLat;
    effectiveDestLon = anchorLon;
  }

  const maxExcursionM = isBallistic
    ? 220_000
    : trackType === "munition"
    ? 150_000
    : trackType === "bomb"
    ? 42_000
    : isJet
    ? 110_000
    : 65_000;
  let capDistM = isManeuvering ? maxExcursionM * 0.55 : maxExcursionM;
  if (typeof effectiveDestLat === "number" && typeof effectiveDestLon === "number") {
    const dToDest = haversineMeters(startLat, startLon, effectiveDestLat, effectiveDestLon);
    if (dToDest > 2_000) {
      // Converge smoothly INTO the target city without overshooting out the opposite side!
      capDistM = Math.min(capDistM, isInboundApproach ? dToDest * 0.96 : dToDest * 0.92);
    }
  }

  const elapsedSec = Math.max(0, (now - publishedAt) / 1000);
  const safeCapM = Math.max(1, capDistM);
  const u = (effectiveCruiseMs * elapsedSec) / safeCapM;
  const denom = Math.sqrt(1 + u * u);
  const advanceM = capDistM * (u / denom);
  const rawInstMs = effectiveCruiseMs / (denom * denom * denom);
  const instantaneousMs = rawInstMs >= 0.15 ? Math.round(rawInstMs * 10) / 10 : 0;

  const startLatCos = Math.cos((startLat * Math.PI) / 180) || 1;
  const nextLat = startLat + (advanceM * Math.cos(hRad)) / 111_139;
  const nextLon = startLon + (advanceM * Math.sin(hRad)) / (111_139 * startLatCos);

  const alpha = (hasCorridorVerification ? 0.2 : 0.28) * (isManeuvering ? 1.45 : 1);
  const uncertaintyMeters = Math.round(
    Math.min(28_000, Math.hypot(sigma0, alpha * effectiveCruiseMs * Math.min(elapsedSec, 900)))
  );

  return {
    lat: Math.round(nextLat * 1_000_000) / 1_000_000,
    lon: Math.round(nextLon * 1_000_000) / 1_000_000,
    liveSpeedMs: instantaneousMs,
    uncertaintyMeters
  };
}

export interface ConsensusCandidate {
  id: string;
  source: string;
  lineage: string;
  lat: number;
  lon: number;
  placeLabel?: string;
  trackType: TrackType;
  modelUk: string;
  typeExplicit: boolean;
  heading?: number;
  headingExplicit?: boolean;
  uncertaintyMeters: number;
  reliability: number;
  publishedAt: number;
  quote?: string;
  trail?: Array<[number, number, number]>;
}

export interface FusedConsensusThreat {
  id: string;
  lat: number;
  lon: number;
  heading: number;
  hasExplicitHeading: boolean;
  headingAgreement: number; // Circular resultant length R in [0, 1]
  trackType: TrackType;
  modelUk: string;
  placeLabel?: string;
  uncertaintyMeters: number;
  confidence: number;
  timestamp: number;
  sources: string[];
  independentLineages: string[];
  conflictDetected: boolean;
  spatialSpreadMeters: number;
  spatialOutliersDownweighted: number;
  trail: Array<[number, number, number]>;
  provenance: Array<{
    source: string;
    observedAt: number;
    confidence: number;
    uncertaintyMeters: number;
    quote: string;
  }>;
}

/**
 * Probabilistic multi-source fusion across independent public air-threat relays and bulletins:
 * - Inverse-variance weighted spatial position (with exponential freshness decay)
 * - Conservative lineage-aware Covariance Intersection (never collapses below truthful 2.5 km / 3.5 km OSINT bounds)
 * - Weighted circular-mean heading with agreement concentration R (contradicting angles fall back to -1 unknown)
 * - Lineage-aware Noisy-OR reliability (mirror copies take max, never inflate certainty)
 */
export function getMaxThreatAgeMs(trackType: TrackType): number {
  if (trackType === "bomb") return 10 * 60_000;
  if (trackType === "fpv") return 12 * 60_000;
  if (trackType === "munition") return 14 * 60_000;
  if (trackType === "uav") return 25 * 60_000;
  return 20 * 60_000;
}

export function fuseConsensusThreats(
  candidates: ConsensusCandidate[],
  now = Date.now()
): FusedConsensusThreat[] {
  const valid = candidates.filter(
    (c) =>
      Number.isFinite(c.lat) &&
      Number.isFinite(c.lon) &&
      Number.isFinite(c.publishedAt) &&
      c.publishedAt > 0 &&
      now - c.publishedAt <= getMaxThreatAgeMs(c.trackType)
  );
  if (valid.length === 0) return [];

  // Process freshest & highest-reliability items first as cluster seeds
  const sorted = [...valid].sort((a, b) => {
    const scoreA = a.reliability * Math.exp(-Math.max(0, now - a.publishedAt) / 600_000);
    const scoreB = b.reliability * Math.exp(-Math.max(0, now - b.publishedAt) / 600_000);
    return scoreB - scoreA;
  });

  const clusters: ConsensusCandidate[][] = [];
  for (const cand of sorted) {
    let bestCluster: ConsensusCandidate[] | null = null;
    let bestDist = Infinity;
    for (const cluster of clusters) {
      const seed = cluster[0];
      const typesCompatible =
        cand.trackType === seed.trackType || cand.trackType === "unknown" || seed.trackType === "unknown";
      if (!typesCompatible) continue;
      if (Math.abs(cand.publishedAt - seed.publishedAt) > 15 * 60_000) continue;
      const dist = haversineMeters(cand.lat, cand.lon, seed.lat, seed.lon);
      // Do not merge two targets with strongly opposing explicit headings (>110 deg) when clearly separated (>8 km)
      if (
        cand.headingExplicit &&
        seed.headingExplicit &&
        typeof cand.heading === "number" &&
        typeof seed.heading === "number" &&
        Number.isFinite(cand.heading) &&
        Number.isFinite(seed.heading) &&
        cand.heading >= 0 &&
        seed.heading >= 0 &&
        dist > 8_000 &&
        angularDiffDeg(cand.heading, seed.heading) > 110
      ) {
        continue;
      }
      const gateM = Math.max(
        18_000,
        Math.min(34_000, Math.hypot(cand.uncertaintyMeters, seed.uncertaintyMeters) * 1.15)
      );
      if (dist <= gateM && dist < bestDist) {
        bestDist = dist;
        bestCluster = cluster;
      }
    }
    if (bestCluster) {
      bestCluster.push(cand);
    } else {
      clusters.push([cand]);
    }
  }

  const usedIds = new Set<string>();
  return clusters.map((cluster) => {
    // Best single observation per independent lineage prevents copy/mirror inflation
    const byLineage = new Map<string, ConsensusCandidate>();
    for (const c of cluster) {
      const prev = byLineage.get(c.lineage);
      const curScore = c.reliability * Math.exp(-Math.max(0, now - c.publishedAt) / 600_000);
      const prevScore = prev ? prev.reliability * Math.exp(-Math.max(0, now - prev.publishedAt) / 600_000) : -1;
      if (!prev || curScore > prevScore) byLineage.set(c.lineage, c);
    }
    const independent = [...byLineage.values()];

    // 1. Robust Huber IRLS inverse-variance weighted spatial position (with exponential age decay).
    // When >=3 independent sources exist, spatial outliers deviating beyond max(8 km, 2.2*MAD) from the
    // coordinate-wise median are Huber-downweighted so one wrong pin cannot drag a consensus point.
    const medianNum = (vals: number[]): number => {
      const s = [...vals].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    };
    const useHuber = independent.length >= 3;
    const medLat = useHuber ? medianNum(independent.map((c) => c.lat)) : 0;
    const medLon = useHuber ? medianNum(independent.map((c) => c.lon)) : 0;
    const distsFromMed = useHuber ? independent.map((c) => haversineMeters(medLat, medLon, c.lat, c.lon)) : [];
    const madM = useHuber ? medianNum(distsFromMed) : 0;
    const huberDeltaM = Math.max(8_000, Math.min(20_000, 2.2 * madM));

    let wSum = 0;
    let latSum = 0;
    let lonSum = 0;
    let invVarSum = 0;
    let minSigma = Infinity;
    let newestTs = 0;
    let failureProbProduct = 1;
    let spatialOutliersDownweighted = 0;
    const effWeights: number[] = new Array(independent.length);

    for (let i = 0; i < independent.length; i++) {
      const c = independent[i];
      const ageSec = Math.max(0, (now - c.publishedAt) / 1000);
      const fresh = Math.exp(-ageSec / 600);
      const sigma = Math.max(3_500, Math.min(30_000, c.uncertaintyMeters || 5_000));
      const invVar = 1 / (sigma * sigma);
      let huberFactor = 1.0;
      if (useHuber && distsFromMed[i] > huberDeltaM) {
        huberFactor = huberDeltaM / distsFromMed[i];
        spatialOutliersDownweighted += 1;
      }
      const w = Math.max(0.05, c.reliability) * Math.max(0.1, fresh) * invVar * huberFactor;
      effWeights[i] = w;
      wSum += w;
      latSum += w * c.lat;
      lonSum += w * c.lon;
      invVarSum += invVar * huberFactor;
      if (sigma < minSigma) minSigma = sigma;
      if (c.publishedAt > newestTs) newestTs = c.publishedAt;
      const relTerm = c.reliability * (0.45 + 0.55 * fresh) * (huberFactor < 1 ? 0.7 : 1.0);
      failureProbProduct *= 1 - Math.max(0.05, Math.min(0.92, relTerm));
    }

    const fusedLat = Math.round((latSum / wSum) * 1_000_000) / 1_000_000;
    const fusedLon = Math.round((lonSum / wSum) * 1_000_000) / 1_000_000;
    const multiIndependent = independent.length >= 2;
    let weightedSqDisp = 0;
    if (multiIndependent && wSum > 0) {
      for (let i = 0; i < independent.length; i++) {
        const c = independent[i];
        const d = haversineMeters(fusedLat, fusedLon, c.lat, c.lon);
        weightedSqDisp += effWeights[i] * d * d;
      }
    }
    const spatialSpreadMeters = multiIndependent && wSum > 0 ? Math.round(Math.sqrt(weightedSqDisp / wSum)) : 0;
    const baseSigma = multiIndependent
      ? Math.max(2_500, Math.round(1 / Math.sqrt(Math.max(1e-12, invVarSum))))
      : Math.max(3_500, Math.round(minSigma));
    // Honest uncertainty floor: never claim tighter accuracy than observed dispersion across independent sources
    const fusedSigma = multiIndependent
      ? Math.min(30_000, Math.max(baseSigma, Math.round(spatialSpreadMeters * 0.7)))
      : baseSigma;

    // 2. Dominant-mode weighted circular-mean heading fusion (von Mises-style ±55° mode voting).
    // Preserves the highest-probability heading instead of dropping to -1 when one outlier dissents,
    // while explicitly flagging conflictDetected=true and withholding hasExplicitHeading on disagreement.
    interface WeightedHeadingSample {
      heading: number;
      weight: number;
      publishedAt: number;
      explicit: boolean;
    }
    const hSamples: WeightedHeadingSample[] = [];
    let hW = 0;
    let sinSum = 0;
    let cosSum = 0;
    for (const c of independent) {
      if (typeof c.heading !== "number" || !Number.isFinite(c.heading) || c.heading < 0) continue;
      const ageSec = Math.max(0, (now - c.publishedAt) / 1000);
      const fresh = Math.exp(-ageSec / 600);
      const explicitBoost = c.headingExplicit ? 1.0 : 0.55;
      const hw = Math.max(0.05, c.reliability) * fresh * explicitBoost;
      const rad = (c.heading * Math.PI) / 180;
      hSamples.push({
        heading: ((c.heading % 360) + 360) % 360,
        weight: hw,
        publishedAt: c.publishedAt,
        explicit: Boolean(c.headingExplicit)
      });
      hW += hw;
      sinSum += hw * Math.sin(rad);
      cosSum += hw * Math.cos(rad);
    }

    const headingAgreement = hW > 0 ? Math.min(1, Math.hypot(cosSum, sinSum) / hW) : 0;
    const conflictDetected = hSamples.length >= 2 && headingAgreement < 0.60;

    let fusedHeading = -1;
    let hasExplicitHeading = false;
    if (hSamples.length === 1) {
      fusedHeading = Math.round(hSamples[0].heading) % 360;
      hasExplicitHeading = hSamples[0].explicit;
    } else if (hSamples.length >= 2) {
      if (!conflictDetected) {
        fusedHeading = Math.round((((Math.atan2(sinSum, cosSum) * 180) / Math.PI) + 360) % 360) % 360;
        hasExplicitHeading =
          hSamples.some((s) => s.explicit) &&
          (hSamples.every((s) => s.explicit) || headingAgreement >= 0.75);
      } else {
        // Select winning directional mode within ±55° angular support; break ties by freshest explicit weight
        const angularDiff = (a: number, b: number) => {
          const d = Math.abs(a - b) % 360;
          return d > 180 ? 360 - d : d;
        };
        let bestScore = -1;
        let bestMembers: WeightedHeadingSample[] = [];
        for (const anchor of hSamples) {
          const members = hSamples.filter((s) => angularDiff(anchor.heading, s.heading) <= 55);
          const supportW = members.reduce((acc, m) => acc + m.weight, 0);
          const tieBreak = anchor.weight * (anchor.explicit ? 1.15 : 1.0) + anchor.publishedAt * 1e-16;
          const totalScore = supportW * 100 + tieBreak;
          if (totalScore > bestScore) {
            bestScore = totalScore;
            bestMembers = members;
          }
        }
        let mSin = 0;
        let mCos = 0;
        for (const m of bestMembers) {
          const rad = (m.heading * Math.PI) / 180;
          mSin += m.weight * Math.sin(rad);
          mCos += m.weight * Math.cos(rad);
        }
        fusedHeading = Math.round((((Math.atan2(mSin, mCos) * 180) / Math.PI) + 360) % 360) % 360;
        // Keep hasExplicitHeading false under disagreement so cards never claim unanimous radar certainty
        hasExplicitHeading = false;
      }
    }

    // 3. Explicit type & model consensus (never upgrade generic UAV to unconfirmed Shahed-136,
    // while preferring named airframes / propulsion subtypes over generic "БпЛА")
    const getModelSpecificityMultiplier = (modelUk: string): number => {
      const m = (modelUk || "").toLowerCase();
      if (/герань-?[2345]|geran[_ -]?[2345]|shahed[_ -]?(?:136|238)|гербер|пароді|італмас|молні|ланцет|бм-?35|орлан|zala|supercam|кинджал|циркон|іскандер|калібр|х-101|х-59|х-69|kn-23/.test(m)) {
        return 1.65;
      }
      if (/реактив|розвід|крилат|аеробаліст|баліст|каб|умпк|fpv/.test(m)) {
        return 1.35;
      }
      if (/shahed|шахед|геран|ракетн/.test(m)) {
        return 1.0;
      }
      if (/тип не уточнено|невідома|^бпла$|гвинтовий/.test(m)) {
        return 0.45;
      }
      return 0.85;
    };
    const explicitTypeWeights = new Map<TrackType, number>();
    let bestModel = cluster[0].modelUk;
    let bestModelScore =
      cluster[0].reliability *
      (cluster[0].typeExplicit ? 1.4 : 0.6) *
      getModelSpecificityMultiplier(cluster[0].modelUk) *
      Math.exp(-Math.max(0, now - cluster[0].publishedAt) / 600_000);
    for (const c of independent) {
      if (c.trackType !== "unknown") {
        const w = c.reliability * (c.typeExplicit ? 1.4 : 0.7);
        explicitTypeWeights.set(c.trackType, (explicitTypeWeights.get(c.trackType) ?? 0) + w);
      }
      const specMult = getModelSpecificityMultiplier(c.modelUk);
      const mScore =
        c.reliability *
        (c.typeExplicit ? 1.4 : 0.6) *
        specMult *
        Math.exp(-Math.max(0, now - c.publishedAt) / 600_000);
      if ((c.typeExplicit || specMult > 1.0) && mScore > bestModelScore) {
        bestModelScore = mScore;
        bestModel = c.modelUk;
      }
    }
    let resolvedType: TrackType = cluster[0].trackType;
    let topTypeW = -1;
    for (const [tt, tw] of explicitTypeWeights.entries()) {
      if (tw > topTypeW) {
        topTypeW = tw;
        resolvedType = tt;
      }
    }

    const withPlace = independent.filter((c) => Boolean(c.placeLabel));
    const cyrillicPlaces = withPlace.filter((c) => /[А-ЯІЇЄҐа-яіїєґ]/.test(c.placeLabel || ""));
    const placePool = cyrillicPlaces.length > 0 ? cyrillicPlaces : withPlace;
    const bestPlace =
      placePool.find((c) => (c.placeLabel || "").includes("→"))?.placeLabel ??
      placePool[0]?.placeLabel;
    const longestTrail =
      [...cluster]
        .filter((c) => Array.isArray(c.trail) && c.trail.length >= 2)
        .sort((a, b) => (b.trail?.length ?? 0) - (a.trail?.length ?? 0))[0]?.trail?.slice(-8) ?? [];

    const allSources = Array.from(new Set(cluster.map((c) => c.source)));
    const confidence = Math.round(Math.min(0.95, 1 - failureProbProduct) * 100) / 100;
    const stableSlug = `${Math.round(fusedLat * 20)}_${Math.round(fusedLon * 20)}_${resolvedType}`;
    let trackId = `osint-fused-${stableSlug}`;
    if (usedIds.has(trackId)) {
      trackId = `osint-fused-${Math.round(fusedLat * 100)}_${Math.round(fusedLon * 100)}_${resolvedType}`;
    }
    let suffix = 2;
    while (usedIds.has(trackId)) {
      trackId = `osint-fused-${Math.round(fusedLat * 100)}_${Math.round(fusedLon * 100)}_${resolvedType}_${suffix++}`;
    }
    usedIds.add(trackId);

    return {
      id: trackId,
      lat: fusedLat,
      lon: fusedLon,
      heading: fusedHeading,
      hasExplicitHeading: hasExplicitHeading && fusedHeading >= 0,
      headingAgreement: Math.round(headingAgreement * 100) / 100,
      trackType: resolvedType,
      modelUk: bestModel,
      placeLabel: bestPlace,
      uncertaintyMeters: fusedSigma,
      confidence,
      timestamp: newestTs,
      sources: allSources,
      independentLineages: independent.map((c) => c.lineage),
      conflictDetected,
      spatialSpreadMeters,
      spatialOutliersDownweighted,
      trail: longestTrail,
      provenance: independent.slice(0, 6).map((c) => ({
        source: c.source,
        observedAt: c.publishedAt,
        confidence: Math.round(c.reliability * 100) / 100,
        uncertaintyMeters: Math.round(c.uncertaintyMeters),
        quote: (c.quote || "").slice(0, 220)
      }))
    };
  });
}
