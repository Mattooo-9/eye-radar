import { bearingDegrees, haversineMeters } from "../domain/geo.js";
import type { TrackState, UserAlertPreference } from "../domain/types.js";

export type ThreatState = "NEW" | "APPROACHING" | "CRITICAL" | "PASSED" | "CLEARED";

export interface TrackAlertEvaluation {
  trackId: string;
  chatId: number;
  state: ThreatState;
  previousState?: ThreatState;
  shouldNotify: boolean;
  reason: string;
  distanceKm: number;
  etaMinutes: number | null;
  bearingDeg: number;
  speedKmh: number;
  targetModel: string;
  targetType: string;
}

export interface TrackStateRecord {
  chatId: number;
  trackId: string;
  state: ThreatState;
  lastNotifiedState?: ThreatState;
  previousState?: ThreatState;
  lastNotifiedAt: number;
  lastStateChangeAt: number;
  lastDistanceKm: number;
  minDistanceKm: number;
  lastHeadingDeg: number;
  consecutiveDivergingCount: number;
  lastEvaluatedAt: number;
}

export const COOLDOWN_PER_TRACK_MS = 60_000; // 60s cooldown between notifications for same track

export class AlertStateMachine {
  private lifecycles = new Map<string, TrackStateRecord>();

  private getKey(chatId: number, trackId: string): string {
    return `${chatId}:${trackId}`;
  }

  evaluateTrack(
    pref: UserAlertPreference,
    track: TrackState,
    now = Date.now()
  ): TrackAlertEvaluation {
    const key = this.getKey(pref.chatId, track.id);
    const existing = this.lifecycles.get(key);

    if (
      !Number.isFinite(track.lat) ||
      !Number.isFinite(track.lon) ||
      !Number.isFinite(pref.lat) ||
      !Number.isFinite(pref.lon) ||
      !Number.isFinite(pref.radiusKm) ||
      pref.radiusKm <= 0
    ) {
      return {
        trackId: track.id,
        chatId: pref.chatId,
        state: existing?.state ?? "NEW",
        previousState: existing?.state,
        shouldNotify: false,
        reason: "invalid_coordinates",
        distanceKm: 0,
        etaMinutes: null,
        bearingDeg: 0,
        speedKmh: 0,
        targetModel: track.model || track.type.toUpperCase(),
        targetType: track.type
      };
    }

    const distMeters = haversineMeters(
      track.lat,
      track.lon,
      pref.lat,
      pref.lon
    );
    const distanceKm = Math.round((distMeters / 1000) * 10) / 10;
    const bearing = Math.round(bearingDegrees(track.lat, track.lon, pref.lat, pref.lon));
    const safeSpeed = Number.isFinite(track.speed) && track.speed >= 0 ? track.speed : 0;
    const speedKmh = Math.round(safeSpeed * 3.6);

    const hasKnownHeading = typeof track.heading === "number" && Number.isFinite(track.heading) && track.heading >= 0;
    const isOsint = track.dataCategory === "osint_message" || track.evidenceFamilies?.includes("osint");

    const isMissile = track.type === "munition";
    const criticalRadiusKm = isMissile ? 15.0 : 5.0;
    const criticalEtaMin = isMissile ? 3.0 : 2.0;
    const criticalEtaCapKm = isMissile ? 30.0 : 8.0;
    const approachingRadiusKm = isMissile ? Math.max(pref.radiusKm, 65.0) : pref.radiusKm;
    const approachingAreaCapKm = isMissile ? Math.max(pref.radiusKm, 55.0) : Math.min(pref.radiusKm, 30.0);
    const clearedMarginKm = isMissile ? Math.max(pref.radiusKm + 55, 90) : pref.radiusKm + 25;

    // Signed mod-360 angular divergence between track heading and bearing to user (only when heading is genuinely known)
    const angularDivergence = hasKnownHeading
      ? Math.abs(((((bearing - track.heading) % 360) + 540) % 360) - 180)
      : 0;
    const isClosing = hasKnownHeading && angularDivergence <= 65 && (safeSpeed > 5 || (isOsint && distanceKm <= approachingRadiusKm));

    // Calculate effective closing speed along user line-of-sight
    const closingSpeedMs = isClosing && safeSpeed > 3 ? safeSpeed * Math.cos((angularDivergence * Math.PI) / 180) : 0;
    const etaMinutes = closingSpeedMs > 3 ? Math.round((distMeters / closingSpeedMs / 60) * 10) / 10 : null;

    let previousState: ThreatState | undefined = existing?.state;
    const prevMinDist = existing?.minDistanceKm ?? distanceKm;
    const minDistanceKm = Math.min(prevMinDist, distanceKm);
    let consecutiveDiverging = existing?.consecutiveDivergingCount ?? 0;
    if (existing && distanceKm > prevMinDist + 1.0) {
      consecutiveDiverging++;
    } else if (existing && distanceKm <= prevMinDist + 0.2) {
      consecutiveDiverging = 0;
    }

    // Determine state transition based on geometry and kinematics
    // Missiles travel 800-3000+ km/h and cover 50-65 km in ~1.5-4 min -> wider protection envelope
    let nextState: ThreatState = "NEW";

    if (distanceKm > clearedMarginKm) {
      nextState = "CLEARED";
    } else if (
      distanceKm <= criticalRadiusKm ||
      (etaMinutes !== null && etaMinutes <= criticalEtaMin && distanceKm <= criticalEtaCapKm && isClosing)
    ) {
      nextState = "CRITICAL";
    } else if (
      (previousState === "CRITICAL" || previousState === "APPROACHING") &&
      ((hasKnownHeading && angularDivergence > 90) || consecutiveDiverging >= 2) &&
      distanceKm > Math.max(4.0, criticalRadiusKm - 1.0)
    ) {
      nextState = "PASSED";
    } else if (
      (distanceKm <= approachingRadiusKm && (isClosing || (etaMinutes !== null && etaMinutes <= 10.0))) ||
      (isMissile && distanceKm <= approachingAreaCapKm) ||
      (!hasKnownHeading && distanceKm <= approachingAreaCapKm)
    ) {
      nextState = "APPROACHING";
    } else if (distanceKm <= clearedMarginKm - 15) {
      nextState = "NEW";
    } else {
      nextState = "CLEARED";
    }

    // Evaluate notification decision
    let shouldNotify = false;
    let reason = "no_change";
    const lastNotified = existing?.lastNotifiedAt ?? 0;
    const cooldownElapsed = now - lastNotified >= COOLDOWN_PER_TRACK_MS;

    if (!existing) {
      // First time tracking this target for this user
      if (nextState === "CRITICAL" || nextState === "APPROACHING") {
        shouldNotify = true;
        reason = `initial_${nextState.toLowerCase()}`;
      } else {
        reason = "initial_new_silent";
      }
    } else if (nextState !== previousState || (nextState === "CRITICAL" && existing.lastNotifiedState !== "CRITICAL")) {
      // State transition occurred — escalation to CRITICAL always bypasses cooldown so imminent danger is never swallowed
      if (nextState === "CRITICAL") {
        shouldNotify = existing.lastNotifiedState !== "CRITICAL" || cooldownElapsed;
        reason = "transition_to_critical";
      } else if (nextState === "APPROACHING") {
        shouldNotify = cooldownElapsed;
        reason = "transition_to_approaching";
      } else if (nextState === "PASSED" && (previousState === "CRITICAL" || previousState === "APPROACHING")) {
        shouldNotify = cooldownElapsed;
        reason = "transition_to_passed";
      } else if (nextState === "CLEARED" && (previousState === "CRITICAL" || previousState === "APPROACHING" || previousState === "PASSED")) {
        shouldNotify = cooldownElapsed;
        reason = "transition_to_cleared";
      } else {
        reason = `silent_transition_${previousState}_to_${nextState}`;
      }
    } else if (nextState === "CRITICAL" && existing) {
      // Threshold crossing within CRITICAL (e.g. closed down from 5km to under 2km)
      if (existing.lastDistanceKm > 2.5 && distanceKm <= 2.0 && cooldownElapsed) {
        shouldNotify = true;
        reason = "critical_immediate_threshold_crossed";
      } else {
        reason = "dedup_critical_cooldown";
      }
    } else {
      reason = "dedup_state_unchanged";
    }

    const stateRecord: TrackStateRecord = {
      chatId: pref.chatId,
      trackId: track.id,
      state: nextState,
      lastNotifiedState: shouldNotify ? nextState : existing?.lastNotifiedState,
      previousState,
      lastNotifiedAt: shouldNotify ? now : lastNotified,
      lastStateChangeAt: nextState !== previousState ? now : (existing?.lastStateChangeAt ?? now),
      lastDistanceKm: distanceKm,
      minDistanceKm,
      lastHeadingDeg: track.heading,
      consecutiveDivergingCount: consecutiveDiverging,
      lastEvaluatedAt: now
    };

    this.lifecycles.set(key, stateRecord);

    return {
      trackId: track.id,
      chatId: pref.chatId,
      state: nextState,
      previousState,
      shouldNotify,
      reason,
      distanceKm,
      etaMinutes,
      bearingDeg: bearing,
      speedKmh,
      targetModel: track.model || track.type.toUpperCase(),
      targetType: track.type
    };
  }

  /**
   * Evaluates active tracks for all preferences, cleans up obsolete targets, and returns notifications
   */
  evaluateAll(
    preferences: UserAlertPreference[],
    activeTracks: TrackState[],
    now = Date.now()
  ): TrackAlertEvaluation[] {
    const notifications: TrackAlertEvaluation[] = [];
    const activeTrackIds = new Set(activeTracks.map((t) => t.id));

    for (const pref of preferences) {
      if (!pref.enabled) continue;

      for (const track of activeTracks) {
        // Evaluate only aerial threats or high-speed targets
        if (track.threatLevel === "critical" || track.threatLevel === "high" || track.type === "uav" || track.type === "munition") {
          const evalResult = this.evaluateTrack(pref, track, now);
          if (evalResult.shouldNotify) {
            notifications.push(evalResult);
          }
        }
      }
    }

    // Clean up stale lifecycle records older than 15 minutes or tracks that disappeared
    for (const [key, record] of this.lifecycles.entries()) {
      if (now - record.lastEvaluatedAt > 15 * 60_000 || (!activeTrackIds.has(record.trackId) && record.state === "CLEARED")) {
        this.lifecycles.delete(key);
      }
    }

    return notifications;
  }

  pruneStale(now = Date.now(), activeTrackIds?: Set<string>): number {
    let removed = 0;
    for (const [key, record] of this.lifecycles.entries()) {
      if (
        now - record.lastEvaluatedAt > 15 * 60_000 ||
        (activeTrackIds && !activeTrackIds.has(record.trackId) && record.state === "CLEARED")
      ) {
        this.lifecycles.delete(key);
        removed++;
      }
    }
    return removed;
  }

  getRecord(chatId: number, trackId: string): TrackStateRecord | undefined {
    return this.lifecycles.get(this.getKey(chatId, trackId));
  }

  reset(): void {
    this.lifecycles.clear();
  }
}

export const alertStateMachine = new AlertStateMachine();
