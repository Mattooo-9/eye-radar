// src/server/core/dataQualityEngine.ts
// Mathematical Data Quality Scoring, Spatio-Temporal/Semantic Deduplication & Contradiction Resolution Engine.
//
// Evaluates every public bulletin, civil-defense siren, and private intelligence record across
// 4 orthogonal mathematical dimensions in [0.00, 1.00]:
//   R (Reliability)  = Noisy-OR fusion across distinct independent source tiers: 1 - Π(1 - r_i)
//   F (Freshness)    = Exponential time decay exp(-λ * Δt_min) calibrated per source family
//   C (Completeness) = Weighted ratio of genuinely present factual fields (NEVER fabricates missing fields)
//   P (Provenance)   = Origin authority & timestamp verifiability score
//   Q (Composite)    = 0.35*R + 0.25*F + 0.20*C + 0.20*P
//
// Also performs:
// - Semantic Jaccard + spatio-temporal deduplication (merges duplicate dispatches cleanly)
// - Explicit contradiction resolution (all-clear supersedes stale threat; class conflicts resolved via
//   quality-weighted voting with Shannon disagreement entropy penalty)

import { haversineMeters } from "../domain/geo.js";
import type { TrackType } from "../domain/types.js";

export type FactStatus = "confirmed_fact" | "corroborated_bulletin" | "unconfirmed_alert";

export interface DataQualityBreakdown {
  reliability: number;
  freshness: number;
  completeness: number;
  provenance: number;
  qualityScore: number;
  factStatus: FactStatus;
  distinctSourcesCount: number;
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
  isAllClear?: boolean;
}

/**
 * Calibrated base reliability r_i ∈ (0, 1) per source authority tier.
 */
export function getChannelBaseReliability(channel: string): number {
  const c = (channel || "").toLowerCase();
  // Tier 0: Authorized private / closed intelligence or direct radar/ISR feeds
  if (c.startsWith("private:") || c.includes("private.intel") || c.includes("ground.radar") || c.includes("sdr")) {
    return 0.94;
  }
  // Tier 1: Official state / military / civil defense APIs & state news agencies
  if (
    c.includes("ukrainealarm") ||
    c.includes("дснс") ||
    c.includes("пс зсу") ||
    c.includes("alerts.in.ua") ||
    c.includes("арміяinform") ||
    c.includes("укрінформ") ||
    c.includes("суспільне") ||
    c.includes("інтерфакс") ||
    c.includes("мілітарний")
  ) {
    return 0.84;
  }
  // Tier 2: Fast verified Ukrainian operational breaking wires
  if (
    c.includes("рбк") ||
    c.includes("правда") ||
    c.includes("уніан") ||
    c.includes("тсн") ||
    c.includes("свобода")
  ) {
    return 0.72;
  }
  // Tier 3: Other verified public Ukrainian media
  if (c.startsWith("web:") || c.startsWith("gov:")) {
    return 0.62;
  }
  // Tier 4: Unverified eyewitness / manual spotter
  if (c.includes("manual") || c.includes("citizen")) {
    return 0.38;
  }
  return 0.50;
}

/**
 * Noisy-OR reliability fusion across distinct independent channels:
 *   R = 1 - Π_{i=1..k} (1 - r_i)
 * Capped at 0.97 so certainty never reaches an unphysical 100%.
 */
export function computeNoisyOrReliability(channels: string[]): { reliability: number; distinctCount: number } {
  const unique = Array.from(new Set(channels.map((c) => c.trim().toLowerCase()).filter(Boolean)));
  if (unique.length === 0) return { reliability: 0.4, distinctCount: 0 };
  let probAllWrong = 1.0;
  for (const ch of unique) {
    const r = getChannelBaseReliability(ch);
    probAllWrong *= 1 - r;
  }
  return {
    reliability: Number(Math.min(0.97, 1 - probAllWrong).toFixed(3)),
    distinctCount: unique.length
  };
}

/**
 * Evaluates a public message, civil alert, or private intelligence record across
 * reliability (R), freshness (F), completeness (C), and provenance (P).
 */
export function evaluateMessageQuality(input: QualityInputRecord): DataQualityBreakdown {
  const allChannels = [input.channel, ...(input.corroboratingChannels ?? [])];
  const { reliability, distinctCount } = computeNoisyOrReliability(allChannels);

  // Freshness F = exp(-λ * ageMin)
  const ageMin = Math.max(0, (input.now - input.publishedAt) / 60_000);
  const lambda = input.hasMeasuredKinematics ? 0.35 : input.isOfficialSiren ? 0.012 : 0.032;
  const freshness = Number(Math.max(0.05, Math.min(1.0, Math.exp(-lambda * ageMin))).toFixed(3));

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

  // Provenance P: origin verifiability
  const chLower = (input.channel || "").toLowerCase();
  let provenance = 0.55;
  if (chLower.startsWith("private:") || chLower.includes("private.intel")) provenance = 0.96;
  else if (input.isOfficialSiren || chLower.startsWith("gov:")) provenance = 0.90;
  else if (chLower.startsWith("web:")) provenance = 0.76;
  else if (chLower.includes("manual") || chLower.includes("citizen")) provenance = 0.42;
  if (distinctCount >= 2) {
    provenance = Math.min(0.98, provenance + 0.06);
  }
  provenance = Number(provenance.toFixed(3));

  const qualityScore = Number(
    (0.35 * reliability + 0.25 * freshness + 0.20 * completeness + 0.20 * provenance).toFixed(3)
  );

  const factStatus: FactStatus =
    input.hasMeasuredKinematics || (input.hasExplicitClass && distinctCount >= 2)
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
    contradictionEntropy: 0
  };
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
 * Removes semantic & spatio-temporal duplicates (Jaccard >= 0.60 within 25 km & 20 min)
 * and merges corroborating channels cleanly into the highest-authority surviving record.
 */
export function deduplicateBulletins(items: BulletinCandidate[], now: number): DeduplicatedBulletin[] {
  const sorted = [...items].sort((a, b) => {
    const rDiff = getChannelBaseReliability(b.channel) - getChannelBaseReliability(a.channel);
    if (Math.abs(rDiff) > 0.05) return rDiff;
    return b.publishedAt - a.publishedAt;
  });

  const kept: Array<BulletinCandidate & { channels: Set<string> }> = [];

  for (const item of sorted) {
    let merged = false;
    for (const existing of kept) {
      const dtMs = Math.abs(existing.publishedAt - item.publishedAt);
      const distM = haversineMeters(existing.lat, existing.lon, item.lat, item.lon);
      if (dtMs <= 20 * 60_000 && distM <= 25_000) {
        const sim = jaccardSimilarity(existing.text, item.text);
        if (sim >= 0.58 || (existing.channel === item.channel && existing.targetType === item.targetType)) {
          existing.channels.add(item.channel);
          if (item.publishedAt > existing.publishedAt) {
            existing.publishedAt = item.publishedAt;
          }
          if (existing.heading === undefined && item.heading !== undefined) {
            existing.heading = item.heading;
          }
          merged = true;
          break;
        }
      }
    }
    if (!merged) {
      kept.push({ ...item, channels: new Set([item.channel]) });
    }
  }

  return kept.map((k) => {
    const corroboratingChannels = Array.from(k.channels);
    const hasExplicitClass = /бпла|дрон|геран|гербер|італмас|ракет|баліст|калібр|іскандер|кинджал|каб|умпк|авіабомб|шахед/i.test(
      k.text
    );
    const quality = evaluateMessageQuality({
      channel: k.channel,
      corroboratingChannels,
      text: k.text,
      publishedAt: k.publishedAt,
      now,
      lat: k.lat,
      lon: k.lon,
      targetType: k.targetType,
      hasExplicitClass,
      hasExplicitDirection: typeof k.heading === "number"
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

/**
 * Detects and resolves contradictions across deduplicated bulletins:
 * 1) Official all-clear ("відбій тривоги") suppresses older active threat bulletins within 35 km.
 * 2) Conflicting threat types (e.g. `munition` vs `uav`) within 30 km & 15 min are resolved via
 *    quality-weighted authority voting, and Shannon disagreement entropy H is computed so callers
 *    honestly widen uncertainty / lower certainty rather than masking contradictions.
 */
export function resolveContradictions(items: DeduplicatedBulletin[]): ContradictionResolutionResult {
  const allClears = items.filter((i) => i.isAllClear || /відбій\s+(повітрян|тривог)/i.test(i.text));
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

  // Group overlapping reports within 30 km & 15 min to detect class contradictions
  let classConflictsResolved = 0;
  const entropyPenaltyBySector = new Map<string, { entropy: number; winningType: TrackType; note: string }>();

  for (let i = 0; i < surviving.length; i++) {
    const anchor = surviving[i];
    const cluster = surviving.filter(
      (other) =>
        Math.abs(other.publishedAt - anchor.publishedAt) <= 15 * 60_000 &&
        haversineMeters(other.lat, other.lon, anchor.lat, anchor.lon) <= 30_000
    );
    if (cluster.length < 2) continue;

    const votes = new Map<TrackType, number>();
    let totalWeight = 0;
    for (const c of cluster) {
      const w = c.quality.qualityScore;
      votes.set(c.targetType, (votes.get(c.targetType) ?? 0) + w);
      totalWeight += w;
    }
    if (votes.size <= 1 || totalWeight <= 0) continue;

    // Shannon entropy H = -Σ p_k log2(p_k) normalized to [0, 1]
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
        c.quality.contradictionEntropy = normalizedEntropy;
        c.quality.contradictionResolved = note;
        // Reduce composite quality honestly proportional to source disagreement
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
