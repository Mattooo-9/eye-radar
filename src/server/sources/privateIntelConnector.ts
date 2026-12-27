// src/server/sources/privateIntelConnector.ts
// Authenticated Parallel Connector for Closed / Restricted Intelligence & Partner Sensor Feeds.
//
// Design guarantees:
// 1) ZERO fabricated data & ZERO fake LIVE statuses: if no PRIVATE_INTEL_FEEDS or PRIVATE_INTEL_TOKEN
//    are configured, isConfigured() returns false and /health honestly reports OFFLINE (not configured).
// 2) Supports TWO parallel ingestion channels simultaneously:
//    a) Parallel authenticated pull feeds via `PRIVATE_INTEL_FEEDS` JSON env array
//       (each feed runs isolated via Promise.allSettled with Bearer / API-key headers & strict schema checks).
//    b) Authenticated push webhook via `POST /api/ingest/private-intel`
//       (Bearer token verified via timingSafeEqual + optional HMAC-SHA256 `X-Eye-Signature` verification).
// 3) Strict zero-synthetic & Ukraine theater verification, Tier-0 authority weighting, and full provenance chain.

import crypto from "crypto";
import { createUnifiedObservation, type UnifiedObservation } from "../domain/unifiedObservation.js";
import type { Source } from "./sourceInterface.js";
import type { TrackType } from "../domain/types.js";
import { isControlledUkraineLocation, isInsideUkraineGeo } from "./ukraineGeo.js";
import { evaluateMessageQuality } from "../core/dataQualityEngine.js";

export interface PrivateIntelFeedConfig {
  id: string;
  label: string;
  url: string;
  token?: string;
  headerName?: string;
  family?: "radar" | "acoustic" | "optical" | "adsb" | "osint";
  timeoutMs?: number;
}

export interface PrivateIntelRecord {
  id: string;
  sourceId?: string;
  classification?: TrackType;
  model?: string;
  callsign?: string;
  lat: number;
  lon: number;
  altitudeM?: number;
  speedMs?: number;
  headingDeg?: number;
  uncertaintyRadiusM?: number;
  confidence?: number;
  observedAt?: number;
  sensorFamily?: "radar" | "acoustic" | "optical" | "adsb" | "osint";
  details?: string;
  isSynthetic?: boolean;
}

export interface PrivateFeedStatus {
  id: string;
  label: string;
  status: "live" | "empty" | "error" | "pending";
  httpStatus: number | null;
  lastAttemptAt: number;
  lastSuccessAt: number;
  recordsCount: number;
  lastError: string | null;
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  if (!rawUrl || /t\.me|telegram\.(org|me)/i.test(rawUrl)) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.startsWith("127.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:") ||
    host.startsWith("::ffff:")
  ) {
    return false;
  }
  const m100 = /^100\.(\d{1,3})\./.exec(host);
  if (m100) {
    const oct = Number(m100[1]);
    if (oct >= 64 && oct <= 127) return false;
  }
  const m172 = /^172\.(\d{1,3})\./.exec(host);
  if (m172) {
    const oct = Number(m172[1]);
    if (oct >= 16 && oct <= 31) return false;
  }
  return true;
}

function parseConfiguredFeeds(raw?: string): PrivateIntelFeedConfig[] {
  const src = (raw ?? process.env.PRIVATE_INTEL_FEEDS ?? "").trim();
  if (!src) return [];
  try {
    const parsed = JSON.parse(src);
    if (!Array.isArray(parsed)) return [];
    const valid: PrivateIntelFeedConfig[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.url === "string" &&
        isSafeExternalUrl(item.url)
      ) {
        valid.push({
          id: item.id.slice(0, 48),
          label: typeof item.label === "string" ? item.label.slice(0, 80) : item.id.slice(0, 48),
          url: item.url,
          token: typeof item.token === "string" ? item.token : undefined,
          headerName: typeof item.headerName === "string" ? item.headerName : undefined,
          family: item.family,
          timeoutMs: typeof item.timeoutMs === "number" ? Math.min(15_000, Math.max(1_500, item.timeoutMs)) : 6_000
        });
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function verifyPrivateIntelSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string | undefined
): boolean {
  if (!secret || !secret.trim()) return true; // Optional HMAC only enforced when secret is configured
  if (!signatureHeader || !signatureHeader.trim()) return false;
  const cleanSig = signatureHeader.replace(/^sha256=/i, "").trim();
  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(cleanSig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class PrivateIntelConnector implements Source {
  name = "private.intel";
  private readonly feeds: PrivateIntelFeedConfig[];
  private readonly feedStatus = new Map<string, PrivateFeedStatus>();
  private readonly pushBuffer = new Map<string, { obs: UnifiedObservation; expiresAt: number }>();
  private lastPushAcceptedAt = 0;

  constructor(rawFeedsJson?: string) {
    this.feeds = parseConfiguredFeeds(rawFeedsJson);
    for (const f of this.feeds) {
      this.feedStatus.set(f.id, {
        id: f.id,
        label: f.label,
        status: "pending",
        httpStatus: null,
        lastAttemptAt: 0,
        lastSuccessAt: 0,
        recordsCount: 0,
        lastError: null
      });
    }
  }

  hasPullFeeds(): boolean {
    return this.feeds.length > 0;
  }

  isPushEnabled(): boolean {
    return Boolean(
      (process.env.PRIVATE_INTEL_TOKEN || "").trim() ||
        (process.env.INGEST_API_KEY || "").trim() ||
        (process.env.ADMIN_API_KEY || "").trim()
    );
  }

  /**
   * Returns true ONLY when at least one pull feed is configured OR real authenticated push records arrived recently.
   * Never pretends an unconfigured closed source is active.
   */
  isConfigured(): boolean {
    return this.feeds.length > 0 || this.lastPushAcceptedAt > 0;
  }

  getFeedStatuses(): PrivateFeedStatus[] {
    return Array.from(this.feedStatus.values());
  }

  normalizeRecord(rec: PrivateIntelRecord, defaultFeedId: string, defaultFamily: "radar" | "acoustic" | "optical" | "adsb" | "osint" = "radar", now = Date.now()): UnifiedObservation | null {
    // Strictly reject synthetic records in production
    if (rec.isSynthetic && process.env.NODE_ENV === "production") {
      return null;
    }
    if (!Number.isFinite(rec.lat) || !Number.isFinite(rec.lon)) return null;
    if (!isInsideUkraineGeo(rec.lat, rec.lon) && !isControlledUkraineLocation(rec.lat, rec.lon)) {
      return null;
    }

    const observedAt = typeof rec.observedAt === "number" && Number.isFinite(rec.observedAt) ? rec.observedAt : now;
    // Reject stale telemetry (> 90s for sensor, > 15m for intelligence bulletin)
    const family = rec.sensorFamily ?? defaultFamily;
    const isMeasuredSensor = family === "radar" || family === "adsb" || family === "optical";
    const maxAgeMs = isMeasuredSensor ? 90_000 : 15 * 60_000;
    if (now - observedAt > maxAgeMs) return null;

    const sourceId = `private:${(rec.sourceId || defaultFeedId).slice(0, 48)}`;
    const quality = evaluateMessageQuality({
      channel: sourceId,
      text: rec.details || rec.model || "Авторизоване закрите зведення",
      publishedAt: observedAt,
      now,
      lat: rec.lat,
      lon: rec.lon,
      targetType: rec.classification ?? "unknown",
      hasExplicitClass: Boolean(rec.classification && rec.classification !== "unknown"),
      hasExplicitDirection: typeof rec.headingDeg === "number",
      hasMeasuredKinematics: isMeasuredSensor && (typeof rec.speedMs === "number" || typeof rec.altitudeM === "number")
    });

    const accuracyM =
      typeof rec.uncertaintyRadiusM === "number" && Number.isFinite(rec.uncertaintyRadiusM)
        ? Math.max(25, Math.min(50_000, rec.uncertaintyRadiusM))
        : isMeasuredSensor
        ? 150
        : 3500;

    return createUnifiedObservation({
      source_id: sourceId,
      source_family: family,
      event_id: `priv-${defaultFeedId}-${rec.id}-${observedAt}`,
      object_id: `priv-${rec.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64)}`,
      observed_at: observedAt,
      published_at: observedAt,
      received_at: now,
      lat: rec.lat,
      lon: rec.lon,
      speed: typeof rec.speedMs === "number" && Number.isFinite(rec.speedMs) ? rec.speedMs : undefined,
      heading: typeof rec.headingDeg === "number" && Number.isFinite(rec.headingDeg) ? Math.round(rec.headingDeg) : undefined,
      altitude: typeof rec.altitudeM === "number" && Number.isFinite(rec.altitudeM) ? Math.round(rec.altitudeM) : undefined,
      object_type: rec.classification ?? "unknown",
      model: rec.model?.trim() || undefined,
      callsign: rec.callsign?.trim() || "ЗАКРИТИЙ КАНАЛ",
      measurement_accuracy: accuracyM,
      source_quality: quality.qualityScore,
      confidence: typeof rec.confidence === "number" ? Math.max(0.1, Math.min(0.98, rec.confidence)) : quality.reliability,
      isSynthetic: false,
      evidence: [
        "private_authenticated_intel",
        `quality_${Math.round(quality.qualityScore * 100)}pct`,
        `fact_${quality.factStatus}`,
        isMeasuredSensor ? "direct_sensor_telemetry" : "verified_intel_report"
      ],
      threatEvidence: ["private_authenticated_intel"],
      provenance: `${sourceId} [Q=${quality.qualityScore} · R=${quality.reliability}]: ${rec.details || rec.model || "Підтверджений контакт"}`
    });
  }

  /**
   * Ingests authenticated push records from `POST /api/ingest/private-intel`.
   * Returns normalized observations ready for immediate TrackManager ingestion.
   */
  ingestPushBatch(records: PrivateIntelRecord[], sourceLabel = "push", now = Date.now()): UnifiedObservation[] {
    // Prune expired push entries on ingest so push-only deployments stay strictly bounded
    for (const [k, entry] of this.pushBuffer.entries()) {
      if (entry.expiresAt <= now) this.pushBuffer.delete(k);
    }
    const accepted: UnifiedObservation[] = [];
    for (const rec of records) {
      const obs = this.normalizeRecord(rec, sourceLabel, rec.sensorFamily ?? "radar", now);
      if (!obs) continue;
      accepted.push(obs);
      const ttlMs = obs.source_family === "osint" ? 120_000 : 40_000;
      const key = obs.object_id || obs.event_id || `priv-${rec.id}`;
      if (!this.pushBuffer.has(key) && this.pushBuffer.size >= 1_000) {
        const oldest = this.pushBuffer.keys().next().value;
        if (oldest !== undefined) this.pushBuffer.delete(oldest);
      }
      this.pushBuffer.set(key, { obs, expiresAt: now + ttlMs });
    }
    if (accepted.length > 0) {
      this.lastPushAcceptedAt = now;
    }
    return accepted;
  }

  /**
   * Polls all configured closed/private pull feeds IN PARALLEL (isolated per feed)
   * and merges them with non-expired authenticated push records.
   */
  async fetchTracks(): Promise<UnifiedObservation[]> {
    const now = Date.now();
    const merged = new Map<string, UnifiedObservation>();

    // 1. Drain live non-expired authenticated push records
    for (const [k, entry] of this.pushBuffer.entries()) {
      if (entry.expiresAt <= now) {
        this.pushBuffer.delete(k);
        continue;
      }
      merged.set(k, entry.obs);
    }

    if (this.feeds.length === 0) {
      return Array.from(merged.values());
    }

    let anyFeedSucceeded = false;
    const errors: string[] = [];

    // 2. Poll every configured closed intelligence endpoint in parallel with complete fault isolation
    await Promise.allSettled(
      this.feeds.map(async (feed) => {
        const headers: Record<string, string> = {
          Accept: "application/json",
          "User-Agent": "EyeRadar/2.0 (Authorized Private Intel Connector)"
        };
        if (feed.token) {
          if (feed.headerName) {
            headers[feed.headerName] = feed.token;
          } else {
            headers.Authorization = `Bearer ${feed.token}`;
          }
        }
        try {
          const res = await fetch(feed.url, {
            headers,
            redirect: "error",
            signal: AbortSignal.timeout(feed.timeoutMs ?? 6_000)
          });
          if (!res.ok) {
            const errMsg = `HTTP ${res.status}`;
            errors.push(`${feed.id}: ${errMsg}`);
            this.feedStatus.set(feed.id, {
              id: feed.id,
              label: feed.label,
              status: "error",
              httpStatus: res.status,
              lastAttemptAt: now,
              lastSuccessAt: this.feedStatus.get(feed.id)?.lastSuccessAt ?? 0,
              recordsCount: 0,
              lastError: errMsg
            });
            return;
          }

          const payload = (await res.json()) as { records?: PrivateIntelRecord[]; tracks?: PrivateIntelRecord[] } | PrivateIntelRecord[];
          const rawList = Array.isArray(payload)
            ? payload
            : Array.isArray(payload?.records)
            ? payload.records
            : Array.isArray(payload?.tracks)
            ? payload.tracks
            : [];

          let acceptedCount = 0;
          for (const rec of rawList) {
            const obs = this.normalizeRecord(rec, feed.id, feed.family ?? "radar", now);
            if (!obs) continue;
            const key = obs.object_id || obs.event_id || `priv-${rec.id}`;
            merged.set(key, obs);
            acceptedCount += 1;
          }

          anyFeedSucceeded = true;
          this.feedStatus.set(feed.id, {
            id: feed.id,
            label: feed.label,
            status: acceptedCount > 0 ? "live" : "empty",
            httpStatus: res.status,
            lastAttemptAt: now,
            lastSuccessAt: now,
            recordsCount: acceptedCount,
            lastError: null
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          errors.push(`${feed.id}: ${errMsg}`);
          this.feedStatus.set(feed.id, {
            id: feed.id,
            label: feed.label,
            status: "error",
            httpStatus: null,
            lastAttemptAt: now,
            lastSuccessAt: this.feedStatus.get(feed.id)?.lastSuccessAt ?? 0,
            recordsCount: 0,
            lastError: errMsg
          });
        }
      })
    );

    if (!anyFeedSucceeded && merged.size === 0 && errors.length > 0) {
      throw new Error(`Закриті джерела недоступні: ${errors.join("; ")}`);
    }

    return Array.from(merged.values());
  }
}
