import type { Observation } from "../domain/types.js";
import { shouldIngestAdsbContact } from "./adsbClassifier.js";
import { classifyMilitaryTransponder } from "../core/realDataClassifier.js";

interface AdsbFiAircraft {
  hex: string;
  type?: string;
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
  seen_pos?: number;
  seen?: number;
}

interface AdsbFiResponse {
  aircraft?: AdsbFiAircraft[];
  ac?: AdsbFiAircraft[];
  resultCount?: number;
  total?: number;
}

/**
 * Dedicated military ADS-B aggregator (`opendata.adsb.fi`).
 * Rotates 1 endpoint per poll cycle to stay strictly within adsb.fi rate limits
 * and throws explicit errors on HTTP failures (never hides 429/403/5xx as fake success).
 */
export class AirplanesLiveSource {
  private lastFetch = 0;
  private hasCachedResponse = false;
  private backoffUntil = 0;
  private pollCycle = 0;
  private inFlight: Promise<Observation[]> | null = null;
  private cache: Observation[] = [];

  async fetchBorderFlights(): Promise<Observation[]> {
    const now = Date.now();
    if (now < this.backoffUntil) {
      const waitSec = Math.max(1, Math.ceil((this.backoffUntil - now) / 1000));
      throw new Error(`adsb.fi HTTP 429 (пауза ліміту ${waitSec} с)`);
    }
    if (this.hasCachedResponse && now - this.lastFetch < 18_000) {
      return this.cache;
    }
    if (this.inFlight) return this.inFlight;
    this.inFlight = this._fetchBorderFlightsInner(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async _fetchBorderFlightsInner(now: number): Promise<Observation[]> {

    const obsMap = new Map<string, Observation>();

    // Rotate 1 opendata.adsb.fi endpoint per poll cycle (~280ms) so rate limits & poller timeouts never trip.
    const endpoints = [
      "https://opendata.adsb.fi/api/v2/mil",
      "https://opendata.adsb.fi/api/v2/lat/49.0/lon/31.5/dist/250"
    ];
    const url = endpoints[this.pollCycle % endpoints.length];
    this.pollCycle += 1;

    const aircraftList: AdsbFiAircraft[] = [];
    let succeededCount = 0;
    let lastErr: Error | null = null;

    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "EyeRadar/2.0 (Civil Airspace Monitor)",
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(6_000)
      });

      if (!res.ok) {
        if (res.status === 429) {
          const retryAfterSec = Number.parseInt(res.headers.get("retry-after") || "", 10);
          const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 15_000;
          this.backoffUntil = now + Math.min(waitMs, 45_000);
          throw new Error(`adsb.fi HTTP 429 (пауза ліміту ${Math.round(Math.min(waitMs, 45_000) / 1000)} с)`);
        }
        throw new Error(`adsb.fi HTTP ${res.status}`);
      }

      const rawText = await res.text();
      const parsed = JSON.parse(rawText) as AdsbFiResponse;
      succeededCount += 1;
      aircraftList.push(...(parsed.aircraft ?? parsed.ac ?? []));
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }

    if (succeededCount === 0) {
      throw lastErr || new Error("adsb.fi unreachable");
    }
    for (const a of aircraftList) {
      if (
        !a ||
        typeof a.hex !== "string" ||
        !a.hex.trim() ||
        a.alt_baro === "ground" ||
        typeof a.lat !== "number" ||
        !Number.isFinite(a.lat) ||
        typeof a.lon !== "number" ||
        !Number.isFinite(a.lon) ||
        typeof a.gs !== "number" ||
        !Number.isFinite(a.gs) ||
        a.gs <= 25
      ) {
        continue;
      }
      const hasSeenPos = typeof a.seen_pos === "number" && Number.isFinite(a.seen_pos);
      const hasSeen = typeof a.seen === "number" && Number.isFinite(a.seen);
      if (!hasSeenPos && !hasSeen) continue;
      const seenAgeSec = Math.max(0, hasSeenPos ? a.seen_pos! : a.seen!);
      if (seenAgeSec > 25) {
        continue;
      }
      if (a.lat < 41.0 || a.lat > 56.0 || a.lon < 17.0 || a.lon > 43.0) {
        continue;
      }

      const hex = a.hex.trim().toLowerCase();
      const flightCode = (a.flight ?? "").trim().replace(/\s+/g, "");
      const callsign = flightCode || a.t || hex.toUpperCase();
      const gate = shouldIngestAdsbContact(a.lat, a.lon, callsign, a.desc, a.t, hex);
      if (!gate.allowed) continue;

      const id = `adsb-${hex}`;
      const speedMs = a.gs * 0.514444;
      const altM = typeof a.alt_baro === "number" ? Math.round(a.alt_baro * 0.3048) : undefined;
      const classified = classifyMilitaryTransponder({
        callsign,
        desc: a.desc,
        model: a.t,
        speedMs,
        altitudeM: altM
      });

      obsMap.set(id, {
        id,
        type: classified.trackType,
        lat: Number(a.lat.toFixed(4)),
        lon: Number(a.lon.toFixed(4)),
        heading: typeof a.track === "number" ? Math.round(a.track) : undefined,
        speed: Number(speedMs.toFixed(1)),
        altitude: altM,
        timestamp: now - Math.max(0, seenAgeSec) * 1000,
        source: "airplanes.live",
        confidence: classified.confidence,
        meta: {
          source_id: "airplanes.live",
          callsign: callsign || a.hex,
          model: classified.normalizedModel,
          roleLabelUk: classified.roleLabelUk,
          evidence: classified.evidence,
          squawk: a.squawk ?? "none",
          provenance: `ADSB.fi · ${classified.roleLabelUk} (${callsign || a.hex})`
        }
      });
    }

    this.cache = Array.from(obsMap.values());
    this.hasCachedResponse = true;
    this.lastFetch = now;
    return this.cache;
  }
}
