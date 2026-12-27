import { createUnifiedObservation, type UnifiedObservation } from "../domain/unifiedObservation.js";
import type { Source } from "./sourceInterface.js";
import { shouldIngestAdsbContact } from "./adsbClassifier.js";

export interface OpenSkyLiveState {
  icao24: string;
  callsign: string | null;
  originCountry: string;
  timePosition: number | null;
  lastContact: number;
  longitude: number | null;
  latitude: number | null;
  baroAltitude: number | null;
  onGround: boolean;
  velocity: number | null;
  trueTrack: number | null;
  verticalRate: number | null;
  sensors: number[] | null;
  geoAltitude: number | null;
  squawk: string | null;
  spi: boolean;
  positionSource: number;
}

export interface OpenSkyLivePayload {
  time: number;
  states: Array<[
    string,        // 0: icao24
    string | null, // 1: callsign
    string,        // 2: origin_country
    number | null, // 3: time_position
    number,        // 4: last_contact
    number | null, // 5: longitude
    number | null, // 6: latitude
    number | null, // 7: baro_altitude
    boolean,       // 8: on_ground
    number | null, // 9: velocity (m/s)
    number | null, // 10: true_track (deg)
    number | null, // 11: vertical_rate
    number[] | null,// 12: sensors
    number | null, // 13: geo_altitude
    string | null, // 14: squawk
    boolean,       // 15: spi
    number         // 16: position_source
  ]> | null;
}

/**
 * Validates whether a raw payload packet from OpenSky is genuine and contains valid coordinate data.
 */
export function validateOpenSkyPacket(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as OpenSkyLivePayload;
  if (typeof p.time !== "number" || p.time <= 0) return false;
  if (p.states === null) return true; // valid empty airspace response
  if (!Array.isArray(p.states)) return false;
  if (p.states.length === 0) return true; // valid empty response
  
  const sample = p.states[0];
  if (!Array.isArray(sample) || sample.length < 17) return false;
  const icao = sample[0];
  if (typeof icao !== "string" || icao.length < 4) return false;
  return true;
}

export class OpenSkyLiveSource implements Source {
  name = "opensky.live";
  private lastFetch = 0;
  private hasCachedResponse = false;
  private backoffUntil = 0;
  private inFlight: Promise<UnifiedObservation[]> | null = null;
  private cache: UnifiedObservation[] = [];
  private readonly endpoint: string;

  constructor(endpoint?: string) {
    this.endpoint =
      endpoint ||
      process.env.OPENSKY_ENDPOINT ||
      "https://opensky-network.org/api/states/all?lamin=44.0&lomin=22.0&lamax=54.0&lomax=42.0";
  }

  isConfigured(): boolean {
    return Boolean(
      (process.env.OPENSKY_USERNAME && process.env.OPENSKY_PASSWORD) ||
      process.env.OPENSKY_ENDPOINT
    );
  }

  async fetchTracks(): Promise<UnifiedObservation[]> {
    const now = Date.now();
    if (now < this.backoffUntil) {
      const remainSec = Math.ceil((this.backoffUntil - now) / 1000);
      throw new Error(`OpenSky HTTP 429: пауза ліміту запитів ще ${remainSec} с (потрібна авторизація OPENSKY_USERNAME/PASSWORD)`);
    }
    if (this.hasCachedResponse && now - this.lastFetch < 45_000) {
      return this.cache;
    }
    if (this.inFlight) return this.inFlight;
    this.inFlight = this._fetchTracksInner(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async _fetchTracksInner(now: number): Promise<UnifiedObservation[]> {

    const headers: Record<string, string> = {
      "User-Agent": "EyeRadar/2.0 (Civil Airspace Monitor)",
      Accept: "application/json"
    };
    const user = (process.env.OPENSKY_USERNAME || "").trim();
    const pass = (process.env.OPENSKY_PASSWORD || "").trim();
    if (user && pass) {
      headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
    }

    const res = await fetch(this.endpoint, {
      headers,
      signal: AbortSignal.timeout(9000)
    });

    if (!res.ok) {
      if (res.status === 429) {
        const retryHeader = Number(res.headers.get("x-rate-limit-retry-after-seconds") || res.headers.get("retry-after") || 0);
        const backoffMs = retryHeader > 0 ? Math.min(retryHeader * 1000, 15 * 60_000) : 180_000;
        this.backoffUntil = now + backoffMs;
        throw new Error(
          `OpenSky HTTP 429: перевищено анонімний ліміт IP (${Math.round(backoffMs / 1000)} с паузи; додайте OPENSKY_USERNAME/PASSWORD)`
        );
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`OpenSky HTTP ${res.status}: помилка авторизації API`);
      }
      throw new Error(`OpenSky HTTP ${res.status}`);
    }

    const payload = (await res.json()) as OpenSkyLivePayload;
    if (!validateOpenSkyPacket(payload)) {
      throw new Error("OpenSky: некоректна структура відповіді API");
    }

    const observations: UnifiedObservation[] = [];
    const pubTime = payload.time ? payload.time * 1000 : now;

    for (const st of payload.states ?? []) {
      const hex = st[0]?.toLowerCase();
      const lon = st[5];
      const lat = st[6];
      const onGround = st[8];
      const velocity = st[9];
      const track = st[10];
      const alt = st[7];
      const callsign = (st[1] ?? "").trim();
      const observedAt = st[3] ? st[3] * 1000 : pubTime;

      if (
        hex &&
        typeof lat === "number" &&
        Number.isFinite(lat) &&
        typeof lon === "number" &&
        Number.isFinite(lon) &&
        !onGround &&
        typeof velocity === "number" &&
        Number.isFinite(velocity) &&
        velocity > 20 &&
        now - observedAt <= 25_000 &&
        lat >= 43 && lat <= 54 && lon >= 22 && lon <= 42
      ) {
        const gate = shouldIngestAdsbContact(lat, lon, callsign, undefined, undefined, hex, st[2] ?? undefined);
        if (!gate.allowed) {
          continue;
        }

        const assignedModel = gate.isMil ? "Військовий борт (OpenSky)" : "Повітряне судно (OpenSky)";

        observations.push(
          createUnifiedObservation({
            source_id: "opensky.live",
            source_family: "adsb",
            event_id: `opensky-${hex}-${pubTime}`,
            object_id: `adsb-${hex}`,
            observed_at: observedAt,
            published_at: pubTime,
            received_at: now,
            lat,
            lon,
            speed: velocity,
            heading: typeof track === "number" && Number.isFinite(track) && track >= 0 ? Math.round(track) % 360 : undefined,
            altitude: alt !== null ? Math.round(alt) : undefined,
            object_type: "aircraft",
            measurement_accuracy: 150,
            source_quality: 0.92,
            confidence: 0.95,
            evidence: [`hex_${hex}`, `sensor_count_${st[12]?.length ?? 1}`, "opensky_adsb"],
            provenance: `OpenSky Network Live [${st[2] || "INTL"}]`,
            callsign: callsign || hex.toUpperCase(),
            model: assignedModel
          })
        );
      }
    }

    this.cache = observations;
    this.hasCachedResponse = true;
    this.lastFetch = now;
    return observations;
  }
}
