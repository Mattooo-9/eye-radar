import type { TrackState } from "../domain/types.js";
import { backendAiEngine } from "../core/backendAiEngine.js";
import { timeCalibrationService } from "../core/timeCalibration.js";

export type SourceAuditState = "LIVE" | "AVAILABLE" | "DEGRADED" | "OFFLINE";

export interface SourceAuditDetail {
  name: string;
  state: SourceAuditState;
  status: "online" | "available" | "degraded" | "offline";
  configured: boolean;
  lastAttemptAt: number;
  lastSuccess: number;
  lastObservedAt: number;
  lastReceivedAt: number;
  lastEventTime: number;
  lastLatencyMs: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  updateFrequencyHz: number;
  lastRecordsCount: number;
  totalObservations: number;
  activeTracksHelped: number;
  errorCount: number;
  consecutiveErrors: number;
  successCount: number;
  trustScore: number;       // 0.0 to 1.0
  dynamicWeight: number;    // 0.1 to 1.0 for fusion weighting
  statusReason: string;
  lastError?: string;
}

export interface SourceAuditReport {
  timestamp: number;
  summary: {
    totalSources: number;
    liveSources: number;
    availableSources: number;
    degradedSources: number;
    staleSources?: number;
    offlineSources: number;
    overallHealth: "HEALTHY" | "DEGRADED" | "CRITICAL";
    livePositionalSources?: string[];
    liveContextualSources?: string[];
    testSources?: string[];
    offlineSourcesList?: string[];
  };
  sources: SourceAuditDetail[];
}

interface SourceInternalStats {
  name: string;
  configured: boolean;
  configReason?: string;
  maxStaleMs: number;
  maxLatencyMs: number;
  lastAttemptAt: number;
  lastSuccess: number;
  lastObservedAt: number;
  lastReceivedAt: number;
  lastLatencyMs: number;
  errorCount: number;
  consecutiveErrors: number;
  successCount: number;
  totalObservations: number;
  recentObservationsCount?: number;
  lastError?: string;
  latencies: number[]; // circular buffer of last 60 latencies
  updateTimestamps: number[]; // timestamps of last 30 updates to compute Hz
}

function calculatePercentile(samples: number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[index];
}

const DEFAULT_KNOWN_SOURCES = [
  "airplanes.live",
  "adsb.lol",
  "opensky.live",
  "sdr.receiver",
  "ground.sensor",
  "satellite.eo_coords",
  "alerts.in.ua",
  "open-meteo",
  "nasa-firms",
  "deepstate.frontline",
  "earth-observation",
  "simulator",
  "local.sdr",
  "public.osint",
  "private.intel"
];

export class SourceHealthTracker {
  private sources = new Map<string, SourceInternalStats>();

  constructor() {
    for (const name of DEFAULT_KNOWN_SOURCES) {
      this.registerSource(name);
    }
  }

  getSource(name: string): SourceInternalStats | undefined {
    return this.sources.get(name);
  }

  getSourceState(name: string, now = Date.now()): SourceAuditState {
    const s = this.sources.get(name);
    if (!s) return "OFFLINE";
    return this.calculateState(s, now);
  }

  registerSource(
    name: string,
    options?: { configured?: boolean; configReason?: string; maxStaleMs?: number; maxLatencyMs?: number }
  ): void {
    const existing = this.sources.get(name);
    if (!existing) {
      this.sources.set(name, {
        name,
        configured: options?.configured ?? true,
        configReason: options?.configReason,
        maxStaleMs: options?.maxStaleMs ?? 75_000,
        maxLatencyMs: options?.maxLatencyMs ?? 5_000,
        lastAttemptAt: 0,
        lastSuccess: 0,
        lastObservedAt: 0,
        lastReceivedAt: 0,
        lastLatencyMs: 0,
        errorCount: 0,
        consecutiveErrors: 0,
        successCount: 0,
        totalObservations: 0,
        recentObservationsCount: 0,
        latencies: [],
        updateTimestamps: []
      });
    } else if (options) {
      if (options.configured !== undefined) existing.configured = options.configured;
      if (options.configReason !== undefined) existing.configReason = options.configReason;
      if (options.maxStaleMs !== undefined) existing.maxStaleMs = options.maxStaleMs;
      if (options.maxLatencyMs !== undefined) existing.maxLatencyMs = options.maxLatencyMs;
    }
  }

  setSourceConfig(
    name: string,
    configured: boolean,
    configReason?: string,
    maxStaleMs?: number,
    maxLatencyMs?: number
  ): void {
    this.registerSource(name, { configured, configReason, maxStaleMs, maxLatencyMs });
  }

  recordSuccess(
    name: string,
    latencyMs: number,
    observationsCount = 1,
    observedAt?: number
  ): void {
    const now = Date.now();
    const s = this.sources.get(name) ?? {
      name,
      configured: true,
      maxStaleMs: 75_000,
      maxLatencyMs: 5_000,
      lastAttemptAt: 0,
      lastSuccess: 0,
      lastObservedAt: 0,
      lastReceivedAt: 0,
      lastLatencyMs: latencyMs,
      errorCount: 0,
      consecutiveErrors: 0,
      successCount: 0,
      totalObservations: 0,
      recentObservationsCount: 0,
      latencies: [],
      updateTimestamps: []
    };

    s.lastAttemptAt = now;
    s.lastSuccess = now;
    s.lastReceivedAt = now;
    s.recentObservationsCount = observationsCount;
    if (observationsCount > 0) {
      s.lastObservedAt = observedAt ?? (now - latencyMs);
    }
    s.lastLatencyMs = latencyMs;
    s.successCount += 1;
    s.totalObservations += observationsCount;
    s.consecutiveErrors = 0;
    s.lastError = undefined;

    s.latencies.push(latencyMs);
    if (s.latencies.length > 60) {
      s.latencies.shift();
    }

    s.updateTimestamps.push(now);
    if (s.updateTimestamps.length > 30) {
      s.updateTimestamps.shift();
    }

    if (s.errorCount > 0) {
      s.errorCount = Math.max(0, s.errorCount - 1);
    }

    this.sources.set(name, s);
  }

  recordError(name: string, err: Error | string): void {
    const now = Date.now();
    const s = this.sources.get(name) ?? {
      name,
      configured: true,
      maxStaleMs: 75_000,
      maxLatencyMs: 5_000,
      lastAttemptAt: 0,
      lastSuccess: 0,
      lastObservedAt: 0,
      lastReceivedAt: 0,
      lastLatencyMs: 0,
      errorCount: 0,
      consecutiveErrors: 0,
      successCount: 0,
      totalObservations: 0,
      recentObservationsCount: 0,
      latencies: [],
      updateTimestamps: []
    };

    s.lastAttemptAt = now;
    s.errorCount += 1;
    s.consecutiveErrors += 1;
    s.lastError = typeof err === "string" ? err : err.message;
    this.sources.set(name, s);
  }

  calculateState(s: SourceInternalStats, now = Date.now()): SourceAuditState {
    if (!s.configured) {
      return "OFFLINE";
    }

    // 1. Never successfully connected or last successful contact exceeded freshness window = OFFLINE
    if (s.successCount === 0 || s.lastSuccess === 0 || now - s.lastSuccess > s.maxStaleMs) {
      return "OFFLINE";
    }

    // 2. Any current failing poll (consecutiveErrors >= 1), accumulated errors, excessive latency, or timing drift = DEGRADED
    // Green LIVE status MUST NEVER appear while the latest poll is failing!
    if (
      s.consecutiveErrors >= 1 ||
      s.errorCount >= 3 ||
      s.lastLatencyMs > s.maxLatencyMs ||
      timeCalibrationService.isTimingDegraded(s.name)
    ) {
      return "DEGRADED";
    }

    // 3. LIVE vs AVAILABLE:
    // Real LIVE (green) status strictly requires an active stream with actual fresh records received (> 0)
    const obsWindowMs = Math.max(45_000, s.maxStaleMs);
    const hasRecentObs = s.lastObservedAt > 0 && now - s.lastObservedAt <= obsWindowMs;
    const hasObsCount = (s.recentObservationsCount !== undefined ? s.recentObservationsCount > 0 : s.totalObservations > 0);

    if (hasRecentObs && hasObsCount) {
      return "LIVE";
    }

    // Endpoint is reachable, healthy (HTTP 200), valid payload schema, but currently 0 matching records in monitored sector
    return "AVAILABLE";
  }

  describeStatusReason(s: SourceInternalStats, state: SourceAuditState, now = Date.now()): string {
    if (!s.configured) {
      return s.configReason || "Не налаштовано (опціональне джерело)";
    }
    if (state === "LIVE") {
      const cnt = s.recentObservationsCount ?? 0;
      return `Актуальні дані отримано (${cnt} зап. · ${s.lastLatencyMs} мс)`;
    }
    if (state === "AVAILABLE") {
      return "API доступний (HTTP 200), але 0 записів у секторі України";
    }
    if (state === "DEGRADED") {
      if (s.lastError) return `Помилка оновлення: ${s.lastError}`;
      if (s.lastLatencyMs > s.maxLatencyMs) return `Висока затримка відповіді (${s.lastLatencyMs} мс)`;
      return "Деградація синхронізації джерела";
    }
    if (s.lastError) {
      return `Недоступний: ${s.lastError}`;
    }
    if (s.lastSuccess === 0) {
      return s.configReason || "Ще не отримано жодної успішної відповіді";
    }
    const staleSec = Math.round((now - s.lastSuccess) / 1000);
    return `Немає свіжих даних уже ${staleSec} с`;
  }

  calculateTrustScore(s: SourceInternalStats, state: SourceAuditState): number {
    if (state === "OFFLINE") return 0.0;
    if (state === "DEGRADED") return 0.4;
    if (state === "AVAILABLE") return 0.85;
    const p95 = calculatePercentile(s.latencies, 95);
    return backendAiEngine.scoreSourceQuality(s.name, s.successCount, s.errorCount, p95);
  }

  getSourceWeight(name: string): number {
    const s = this.sources.get(name);
    if (!s) return 0.5;
    const state = this.calculateState(s);
    if (state === "OFFLINE") return 0.1;
    if (state === "DEGRADED") return 0.5;
    if (state === "AVAILABLE") return 0.75;

    const p95 = calculatePercentile(s.latencies, 95);
    if (p95 > 5000) return 0.6;
    if (p95 > 2500) return 0.8;
    return 1.0;
  }

  computeUpdateFrequencyHz(s: SourceInternalStats): number {
    if (s.updateTimestamps.length < 2) return 0;
    const oldest = s.updateTimestamps[0];
    const newest = s.updateTimestamps[s.updateTimestamps.length - 1];
    const durationSec = Math.max(0.5, (newest - oldest) / 1000);
    const hz = (s.updateTimestamps.length - 1) / durationSec;
    return Math.round(hz * 100) / 100;
  }

  countActiveTracksHelped(sourceName: string, tracks: TrackState[]): number {
    let count = 0;
    const lower = sourceName.toLowerCase();
    for (const t of tracks) {
      let helped = false;
      // Check direct source kinds
      for (const src of t.sources) {
        if (lower.includes(src) || src.includes(lower)) {
          helped = true;
          break;
        }
      }
      // Check provenance chain
      if (!helped && t.provenanceChain) {
        for (const p of t.provenanceChain) {
          if (p.source.toLowerCase().includes(lower) || lower.includes(p.source.toLowerCase())) {
            helped = true;
            break;
          }
        }
      }
      if (helped) count++;
    }
    return count;
  }

  getAuditReport(tracks: TrackState[] = []): SourceAuditReport {
    const now = Date.now();
    const details: SourceAuditDetail[] = [];

    let liveCount = 0;
    let availableCount = 0;
    let degradedCount = 0;
    let offlineCount = 0;

    for (const s of this.sources.values()) {
      const state = this.calculateState(s, now);
      const trustScore = this.calculateTrustScore(s, state);
      const dynamicWeight = this.getSourceWeight(s.name);
      const p50 = calculatePercentile(s.latencies, 50);
      const p95 = calculatePercentile(s.latencies, 95);
      const p99 = calculatePercentile(s.latencies, 99);
      const hz = this.computeUpdateFrequencyHz(s);
      const activeTracksHelped = this.countActiveTracksHelped(s.name, tracks);

      if (state === "LIVE") liveCount++;
      else if (state === "AVAILABLE") availableCount++;
      else if (state === "DEGRADED") degradedCount++;
      else if (state === "OFFLINE") offlineCount++;

      const status: "online" | "available" | "degraded" | "offline" =
        state === "LIVE" ? "online" : state === "AVAILABLE" ? "available" : state === "DEGRADED" ? "degraded" : "offline";

      details.push({
        name: s.name,
        state,
        status,
        configured: s.configured,
        lastAttemptAt: s.lastAttemptAt,
        lastSuccess: s.lastSuccess,
        lastObservedAt: s.lastObservedAt,
        lastReceivedAt: s.lastReceivedAt,
        lastEventTime: s.lastObservedAt || s.lastSuccess,
        lastLatencyMs: s.lastLatencyMs,
        p50LatencyMs: p50,
        p95LatencyMs: p95,
        p99LatencyMs: p99,
        updateFrequencyHz: hz,
        lastRecordsCount: s.recentObservationsCount ?? 0,
        totalObservations: s.totalObservations,
        activeTracksHelped,
        errorCount: s.errorCount,
        consecutiveErrors: s.consecutiveErrors,
        successCount: s.successCount,
        trustScore,
        dynamicWeight,
        statusReason: this.describeStatusReason(s, state, now),
        lastError: s.lastError
      });
    }

    const overallHealth =
      (liveCount + availableCount) >= 3 && degradedCount === 0
        ? "HEALTHY"
        : (liveCount > 0 || availableCount > 0)
        ? "DEGRADED"
        : "CRITICAL";

    return {
      timestamp: now,
      summary: {
        totalSources: this.sources.size,
        liveSources: liveCount,
        availableSources: availableCount,
        degradedSources: degradedCount,
        staleSources: 0,
        offlineSources: offlineCount,
        overallHealth
      },
      sources: details
    };
  }

  // Backward compatible method
  getStatuses(): SourceAuditDetail[] {
    return this.getAuditReport().sources;
  }
}
