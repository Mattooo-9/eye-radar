import { destinationPoint, haversineMeters } from "../domain/geo.js";
import { fastFlatDistSqM } from "../../common/fastGeoKernel.js";
import type { Observation, TrackState } from "../domain/types.js";

export interface CorrelationMatch {
  matchedTrackId: string | null;
  confidenceBonus: number;
  mahalanobisDistance?: number;
}

export class TrackCorrelator {
  private readonly maxAssociationDistanceMeters: number;
  private readonly chiSquareGateThreshold = 9.21; // 99% confidence threshold for 2-DOF chi-square distribution

  constructor(maxAssociationDistanceMeters = 35_000) {
    this.maxAssociationDistanceMeters = maxAssociationDistanceMeters;
  }

  /**
   * Calculates Mahalanobis distance between track state and new observation
   */
  calculateMahalanobisDistance(
    track: TrackState,
    obs: Observation,
    refLat = track.lat,
    refLon = track.lon,
    timeDiffSec = 0
  ): number {
    const latMeters = (obs.lat - refLat) * 111_139;
    const lonMeters = (obs.lon - refLon) * 111_139 * Math.cos((refLat * Math.PI) / 180);

    // Track uncertainty in meters squared (grow gently with elapsed coast time)
    const coastGrowth = Math.max(0, Math.min(30, timeDiffSec)) * 25;
    const trackVarMetersSq = Math.max(200 ** 2, ((track.uncertaintyRadius || 500) + coastGrowth) ** 2);
    // Observation measurement accuracy in meters squared
    const obsAccuracy =
      typeof obs.meta?.measurement_accuracy === "number"
        ? (obs.meta.measurement_accuracy as number)
        : (obs.uncertaintyRadius || 500);
    const obsVarMetersSq = Math.max(50 ** 2, obsAccuracy ** 2);

    const totalVar = trackVarMetersSq + obsVarMetersSq;
    const dSq = (latMeters ** 2 + lonMeters ** 2) / totalVar;
    return Math.sqrt(dSq);
  }

  findBestMatch(
    observation: Observation,
    activeTracks: TrackState[]
  ): CorrelationMatch {
    const isTextualId = (id: string) =>
      id.startsWith("osint-") || id.startsWith("citizen-");
    const obsIsText =
      observation.source === "osint" ||
      observation.source === "manual" ||
      observation.source === "alerts" ||
      isTextualId(observation.id);

    if (
      !Number.isFinite(observation.lat) ||
      !Number.isFinite(observation.lon) ||
      observation.lat < -90 ||
      observation.lat > 90 ||
      observation.lon < -180 ||
      observation.lon > 180
    ) {
      return { matchedTrackId: null, confidenceBonus: 0 };
    }

    const isAdsbSource = (src: string) => {
      const low = src.toLowerCase();
      return low === "adsb" || low.startsWith("adsb.") || low === "airplanes.live" || low.startsWith("opensky");
    };
    const isAdsbTrack = (t: TrackState) =>
      t.id.startsWith("adsb-") ||
      (t.sources instanceof Set && Array.from(t.sources).some(isAdsbSource));
    const obsIsAdsb = observation.id.startsWith("adsb-") || isAdsbSource(observation.source);

    // 1. If observation explicitly specifies an existing ID, check compatibility first
    const directMatch = activeTracks.find((t) => t.id === observation.id);
    if (directMatch) {
      const trackIsText =
        directMatch.dataCategory === "osint_message" ||
        isTextualId(directMatch.id);
      if (!(obsIsText && isAdsbTrack(directMatch)) && !(obsIsAdsb && trackIsText)) {
        return { matchedTrackId: directMatch.id, confidenceBonus: 0.1, mahalanobisDistance: 0 };
      }
    }

    let bestTrack: TrackState | null = null;
    let minDistance = Infinity;
    let bestMahalanobis = Infinity;

    for (const track of activeTracks) {
      // Never collapse two distinct OSINT/citizen report IDs onto each other
      if (isTextualId(observation.id) && isTextualId(track.id)) {
        continue;
      }
      // Symmetrically isolate textual OSINT/manual/alert tracks from ADS-B transponders
      // (while allowing dedicated local SDR / acoustic sensors to corroborate OSINT contacts)
      const trackIsText =
        track.dataCategory === "osint_message" ||
        track.id.startsWith("osint-") ||
        track.id.startsWith("citizen-");
      if ((obsIsText && isAdsbTrack(track)) || (obsIsAdsb && trackIsText)) {
        continue;
      }
      // 2. Type compatibility gating: fundamentally different types cannot merge (e.g. aircraft vs munition)
      if (
        observation.type !== "unknown" &&
        track.type !== "unknown" &&
        observation.type !== track.type
      ) {
        continue;
      }

      const signedDtSec = (observation.timestamp - track.timestamp) / 1000;
      const timeDiffSec = Math.abs(signedDtSec);

      // 3. Speed compatibility gating: reject sudden impossible acceleration jumps
      if (
        typeof observation.speed === "number" &&
        Number.isFinite(observation.speed) &&
        typeof track.speed === "number" &&
        Number.isFinite(track.speed) &&
        timeDiffSec < 20
      ) {
        const speedDiff = Math.abs(observation.speed - track.speed);
        if (speedDiff > 80) {
          // > 288 km/h speed difference within 20s
          continue;
        }
      }

      // 4. Altitude compatibility gating: reject unrealistic altitude teleports
      if (
        typeof observation.altitude === "number" &&
        Number.isFinite(observation.altitude) &&
        typeof track.altitude === "number" &&
        Number.isFinite(track.altitude) &&
        timeDiffSec < 20
      ) {
        const altDiff = Math.abs(observation.altitude - track.altitude);
        if (altDiff > 2500) {
          // > 2500m altitude difference
          continue;
        }
      }

      // 5. Kinematic forward extrapolation: where was this track expected to be?
      let referenceLat = track.lat;
      let referenceLon = track.lon;
      if (
        track.speed > 2 &&
        typeof track.heading === "number" &&
        Number.isFinite(track.heading) &&
        track.heading >= 0 &&
        timeDiffSec > 0.4 &&
        timeDiffSec < 30
      ) {
        const bearing = signedDtSec >= 0 ? track.heading : (track.heading + 180) % 360;
        const extrapolated = destinationPoint(track.lat, track.lon, bearing, track.speed * timeDiffSec);
        referenceLat = extrapolated.lat;
        referenceLon = extrapolated.lon;
      }

      const cosLat = Math.cos((referenceLat * Math.PI) / 180) || 1;
      // Fast WebAssembly flat-earth squared-distance pre-filter (> 300 km rejected before trig Haversine)
      const trackUncertainty = track.uncertaintyRadius || 500;
      const obsAccuracy =
        typeof observation.meta?.measurement_accuracy === "number"
          ? (observation.meta.measurement_accuracy as number)
          : (observation.uncertaintyRadius || 500);
      const allowedGate = Math.max(
        this.maxAssociationDistanceMeters,
        (track.speed || 50) * timeDiffSec + trackUncertainty + obsAccuracy
      );
      if (fastFlatDistSqM(referenceLat, referenceLon, observation.lat, observation.lon, cosLat) > (allowedGate * 1.15) ** 2) {
        continue;
      }

      const distance = haversineMeters(referenceLat, referenceLon, observation.lat, observation.lon);

      if (distance > allowedGate) {
        continue;
      }

      // 6. Mahalanobis distance gating against extrapolated reference state
      const mahaDist = this.calculateMahalanobisDistance(track, observation, referenceLat, referenceLon, timeDiffSec);
      const mahaSq = mahaDist ** 2;

      // Reject if outside dynamic chi-square gate
      if (timeDiffSec < 10 && mahaSq > this.chiSquareGateThreshold * 2.5) {
        continue;
      }

      // 7. Directional compatibility gating: crossing tracks heading separation
      // Only apply heading gating if BOTH track and observation have directional vectors
      const effectiveTrackHeading = typeof track.measuredHeading === "number"
        ? track.measuredHeading
        : (track.measuredHeading === undefined && !track.evidenceFamilies?.includes("acoustic") ? track.heading : undefined);

      if (
        typeof observation.heading === "number" &&
        Number.isFinite(observation.heading) &&
        observation.heading >= 0 &&
        typeof effectiveTrackHeading === "number" &&
        Number.isFinite(effectiveTrackHeading) &&
        effectiveTrackHeading >= 0 &&
        (track.speed || 0) > 10
      ) {
        const normalizedDiff = Math.abs(((((observation.heading - effectiveTrackHeading) % 360) + 540) % 360) - 180);
        const isManeuveringUavTurn =
          (track.type === "uav" || observation.type === "uav") &&
          timeDiffSec >= 4 &&
          mahaDist < 1.8;
        const maxAllowedHeadingDiff = isManeuveringUavTurn ? 115 : 70;
        if (normalizedDiff > maxAllowedHeadingDiff) {
          // Divergent headings; likely separate crossing objects
          continue;
        }
      }

      if (distance < minDistance) {
        minDistance = distance;
        bestMahalanobis = mahaDist;
        bestTrack = track;
      }
    }

    if (bestTrack) {
      // Distinct independent source confirmation boosts confidence
      const isIndependentSource = !bestTrack.sources.has(observation.source);
      const confidenceBonus = isIndependentSource ? 0.2 : 0.05;

      return {
        matchedTrackId: bestTrack.id,
        confidenceBonus,
        mahalanobisDistance: Math.round(bestMahalanobis * 100) / 100
      };
    }

    return {
      matchedTrackId: null,
      confidenceBonus: 0
    };
  }
}

