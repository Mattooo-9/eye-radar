import { createUnifiedObservation, type UnifiedObservation } from "../domain/unifiedObservation.js";
import { shouldIngestAdsbContact } from "./adsbClassifier.js";
import { classifyMilitaryTransponder } from "../core/realDataClassifier.js";

interface AdsbAircraft {
  hex: string;
  flight?: string;
  r?: string;
  t?: string;
  desc?: string;
  alt_baro?: number | "ground";
  alt_geom?: number;
  gs?: number;
  track?: number;
  lat?: number;
  lon?: number;
  category?: string;
  squawk?: string;
  seen?: number;
  seen_pos?: number;
  mlat?: string[];
  tisb?: string[];
  nac_p?: number;
  sil?: number;
}

interface AdsbResponse {
  aircraft?: AdsbAircraft[];
  ac?: AdsbAircraft[];
  total?: number;
}

/**
 * Dedicated adsb.lol transponder feed adapter.
 * Owns adsb.lol endpoints exclusively (no duplicate polling of adsb.fi/opensky).
 */
export class OpenskyAdsbLolSource {
  private lastFetch = 0;
  private backoffUntil = 0;
  private cache: UnifiedObservation[] = [];

  async fetchFlightObservations(): Promise<UnifiedObservation[]> {
    const now = Date.now();
    if (now < this.backoffUntil) {
      const remainSec = Math.ceil((this.backoffUntil - now) / 1000);
      throw new Error(`adsb.lol HTTP 429 (пауза ліміту ${remainSec} с)`);
    }
    if (now - this.lastFetch < 55_000 && this.cache.length > 0) {
      return this.cache;
    }

    const obsMap = new Map<string, UnifiedObservation>();

    // Poll dedicated military/state transponder endpoint at conservative 45s cadence to respect adsb.lol rate limits
    const url = "https://api.adsb.lol/v2/mil";

    const res = await fetch(url, {
      headers: {
        "User-Agent": "EyeRadar/2.0 (Civil Airspace Monitor)",
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) {
      if (res.status === 429) {
        const retrySec = Number(res.headers.get("retry-after") || 0);
        const backoffMs = retrySec > 0 ? Math.min(retrySec * 1000, 180_000) : 75_000;
        this.backoffUntil = now + backoffMs;
        throw new Error(`adsb.lol HTTP 429 (ліміт запитів, пауза ${Math.round(backoffMs / 1000)} с)`);
      }
      throw new Error(`adsb.lol HTTP ${res.status}`);
    }

    const data = (await res.json()) as AdsbResponse;
    const aircraftList = data.aircraft ?? data.ac ?? [];
    for (const a of aircraftList) {
      if (
        typeof a.lat !== "number" ||
        typeof a.lon !== "number" ||
        typeof a.gs !== "number" ||
        a.gs <= 20
      ) {
        continue;
      }
      if (a.lat < 41.0 || a.lat > 56.0 || a.lon < 17.0 || a.lon > 43.0) {
        continue;
      }

      const hex = a.hex.toLowerCase();
      const flight = (a.flight ?? "").trim().replace(/\s+/g, "");
      const callsign = flight || a.t || a.hex.toUpperCase();
      const gate = shouldIngestAdsbContact(a.lat, a.lon, callsign, a.desc, a.t);
      if (!gate.allowed) continue;

      const speedMs = a.gs * 0.514444;
      const altM = typeof a.alt_baro === "number" ? Math.round(a.alt_baro * 0.3048) : undefined;
      const classified = classifyMilitaryTransponder({
        callsign,
        desc: a.desc,
        model: a.t,
        speedMs,
        altitudeM: altM
      });
      const accuracy = a.nac_p && a.nac_p >= 9 ? 30 : a.nac_p && a.nac_p >= 7 ? 100 : 350;
      const objectId = flight ? `adsb-${flight}` : `adsb-${hex}`;
      const seenAgeSec = Math.max(0, Math.min(2, a.seen_pos ?? 0));

      obsMap.set(
        objectId,
        createUnifiedObservation({
          source_id: "adsb.lol",
          source_family: "adsb",
          event_id: `adsb-${hex}-${now}`,
          object_id: objectId,
          observed_at: now - seenAgeSec * 1000,
          lat: a.lat,
          lon: a.lon,
          speed: speedMs,
          heading: typeof a.track === "number" ? Math.round(a.track) : undefined,
          altitude: altM,
          object_type: classified.trackType,
          measurement_accuracy: accuracy,
          source_quality: 0.95,
          confidence: classified.confidence,
          evidence: [
            `hex_${hex}`,
            `squawk_${a.squawk || "none"}`,
            ...classified.evidence,
            a.mlat ? "mlat_triangulated" : "direct_adsb"
          ],
          provenance: `ADS-B.lol · ${classified.roleLabelUk} (${callsign})`,
          model: classified.normalizedModel,
          callsign
        })
      );
    }

    this.cache = Array.from(obsMap.values());
    this.lastFetch = now;
    return this.cache;
  }
}
