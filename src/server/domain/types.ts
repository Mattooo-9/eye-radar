export type TrackType =
  | "unknown"
  | "aircraft"
  | "helicopter"
  | "uav"
  | "munition"
  | "bomb"
  | "fpv"
  | "thermal";

export type SourceKind =
  | "osint"
  | "sdr"
  | "alerts"
  | "firms"
  | "weather"
  | "manual"
  | "simulation"
  | "adsb"
  | "radar"
  | "acoustic"
  | "optical"
  | "satellite"
  | "airplanes.live"
  | "adsb.lol"
  | "opensky.live"
  | "sdr.receiver"
  | "ground.sensor"
  | "ground.radar"
  | "ground.acoustic"
  | "satellite.eo_coords";

export type ThreatLevel = "low" | "medium" | "high" | "critical";

export interface ImpactEvent {
  id: string;
  type: "impact" | "intercept"; // "приліт" | "збиття"
  lat: number;
  lon: number;
  timestamp: number;
  targetModel: string;
  targetType: TrackType;
  region: string;
  details?: string;
}

// Compact packet: [id, type, lat, lon, heading, speed, timestamp, confidence, uncertaintyRadius, threatLevel, altitude, model, callsign]
export type CompactTrackPacket = [
  id: string,
  type: TrackType,
  lat: number,
  lon: number,
  heading: number,
  speed: number,
  timestamp: number,
  confidence?: number,
  uncertaintyRadius?: number,
  threatLevel?: ThreatLevel,
  altitude?: number,
  model?: string,
  callsign?: string
];

export interface Observation {
  id: string;
  type: TrackType;
  lat: number;
  lon: number;
  heading?: number;
  speed?: number;
  timestamp: number;
  source: SourceKind;
  confidence: number;
  altitude?: number;
  uncertaintyRadius?: number;
  meta?: Record<string, any>;
  threatEvidence?: string[] | string;
  isSynthetic?: boolean;
}

export type TrackLifecycle = "TENTATIVE" | "CONFIRMED" | "COASTING" | "STALE" | "EXPIRED";

/**
 * Strict separation of data provenance categories:
 * - official_alert: Official civil defense sirens (alerts.in.ua)
 * - osint_message: Textual air-defense monitoring reports / eyewitness reports (no radar-measured alt/speed)
 * - sensor_observation: Physical transponder / radar / satellite observations with measured telemetry
 */
export type DataCategory = "official_alert" | "osint_message" | "sensor_observation";

export interface TrackState {
  id: string;
  type: TrackType;
  dataCategory?: DataCategory;
  lat: number;
  lon: number;
  heading: number;
  speed: number;
  timestamp: number;
  firstSeen?: number;
  confidence: number;
  positionConfidence?: number;
  classConfidence?: number;
  classEvidence?: string[];
  threatEvidence?: string[];
  sources: Set<SourceKind>;
  altitude?: number;
  covLat?: number;
  covLon?: number;
  uncertaintyRadius?: number;
  threatLevel?: ThreatLevel;
  lastUpdated?: number;
  model?: string;
  alternativeType?: TrackType;
  alternativeModel?: string;
  alternativeConfidence?: number;
  callsign?: string;
  lifecycle?: TrackLifecycle;
  measuredSpeed?: number;
  measuredAltitude?: number;
  measuredLat?: number;
  measuredLon?: number;
  measuredHeading?: number;
  measuredHistory?: Array<[lat: number, lon: number, timestamp: number]>;
  evidence?: string[];
  evidenceFamilies?: string[];
  propulsion?: string;
  turnRateDegPerSec?: number;
  immActiveModel?: "CV" | "CT";
  isSynthetic?: boolean;
  isDegraded?: boolean;
  ewFlags?: string[];
  provenanceChain?: Array<{
    source: string;
    sourceFamily: string;
    observedAt: number;
    receivedAt: number;
    processedAt: number;
    latencyMs: number;
    confidence: number;
    evidence: string[];
    provenanceStr?: string;
    isSynthetic?: boolean;
  }>;
  syntheticScenario?: string;
}

export interface TrackDiagnosticReport {
  id: string;
  lifecycle: TrackLifecycle;
  hitsCount: number;
  firstSeen: number;
  lastMeasurementTime: number;
  ageSec: number;
  isSynthetic: boolean;
  classification: {
    type: TrackType;
    model?: string;
    propulsion?: string;
    confidence: number;
    positionConfidence?: number;
    classConfidence?: number;
    classEvidence?: string[];
    threatEvidence?: string[];
    evidence: string[];
    evidenceFamilies: string[];
  };
  kinematics: {
    estimated: {
      lat: number;
      lon: number;
      speedKmh: number;
      speedMs: number;
      heading: number;
      altitudeM?: number;
    };
    measured: {
      lat?: number;
      lon?: number;
      speedKmh: number | null;
      altitudeM?: number;
      heading?: number;
      deltaFromEstimatedMeters: number;
    };
    uncertaintyRadiusMeters?: number;
  };
  filter: {
    immActiveModel: string;
    cvProbability: number;
    ctProbability: number;
    covLat?: number;
    covLon?: number;
    lastMahalanobisDistance?: number;
  };
  measuredHistory: Array<[lat: number, lon: number, timestamp: number]>;
  provenanceChain: Array<{
    source: string;
    sourceFamily: string;
    observedAt: number;
    receivedAt: number;
    processedAt: number;
    latencyMs: number;
    confidence: number;
    evidence: string[];
    provenanceStr?: string;
    isSynthetic?: boolean;
  }>;
}

export interface UserLocation {
  lat: number;
  lon: number;
  accuracy: number;
  timestamp: number;
}

export interface ClientSession {
  userId: string;
  location?: UserLocation;
  trustScore: number;
  anomalyFlags: string[];
}

export type AlertFeedStatus = "fresh" | "stale" | "unavailable";

export interface AlertFeedMetadata {
  status: AlertFeedStatus;
  source: string;
  sourceAvailable: boolean;
  stale: boolean;
  lastConfirmedAt: number | null;
  updatedAt: number;
  lastAttemptAt: number | null;
  consecutiveFailures: number;
  lastError: string | null;
}

export interface AlertRegion {
  id: string;
  name: string;
  active: boolean;
  type: "oblast" | "raion" | "city";
  updatedAt: number;
  changedAt?: string;
  startedAt?: number;
  alertLevel?: "red" | "yellow";
  threatKind?: "missile" | "drone" | "artillery" | "air_raid";
  activeDistricts?: string[];
}

export interface UserAlertPreference {
  chatId: number;
  lat: number;
  lon: number;
  radiusKm: number;
  enabled: boolean;
  lastNotified?: number;
  cityName?: string;
  lastAlertState?: boolean;
  lastAlertLevel?: "none" | "air_raid" | "missile";
  soundEnabled?: boolean;
  updatedAt?: number;
}

export * from "./uncertaintyEvent.js";

