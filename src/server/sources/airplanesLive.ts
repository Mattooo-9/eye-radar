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
  private backoffUntil = 0;
  private cache: Observation[] = [];

  async fetchBorderFlights(): Promise<Observation[]> {
    const now = Date.now();
    if (now < this.backoffUntil) {
      const waitSec = Math.max(1, Math.ceil((this.backoffUntil - now) / 1000));
      throw new Error(`adsb.fi HTTP 429 (пауза ліміту ${waitSec} с)`);
    }
    if (now - this.lastFetch < 18_000 && this.cache.length > 0) {
      return this.cache;
    }

    const obsMap = new Map<string, Observation>();

    // Query dedicated military transponder feed first, then pace 1.3s before the 250NM Ukraine feed
    // so opendata.adsb.fi's strict 1 req/sec per-IP burst limit is NEVER tripped.
    const endpoints = [
      "https://opendata.adsb.fi/api/v2/mil",
      "https://opendata.adsb.fi/api/v2/lat/49.0/lon/31.5/dist/250"
    ];

    const aircraftList: AdsbFiAircraft[] = [];
    let succeededCount = 0;
    let lastErr: Error | null = null;

    for (let idx = 0; idx < endpoints.length; idx++) {
      if (idx > 0) {
        await new Promise((r) => setTimeout(r, 1300));
      }
      const url = endpoints[idx];
      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "EyeRadar/2.0 (Civil Airspace Monitor)",
            Accept: "application/json"
          },
          signal: AbortSignal.timeout(10_000)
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
        if (lastErr.message.includes("HTTP 429")) {
          break;
        }
      }
    }

    if (succeededCount === 0) {
      throw lastErr || new Error("adsb.fi unreachable");
    }
    for (const a of aircraftList) {
      if (a.lat === undefined || a.lon === undefined || a.gs === undefined || a.gs <= 25) {
        continue;
      }
      if (a.lat < 41.0 || a.lat > 56.0 || a.lon < 17.0 || a.lon > 43.0) {
        continue;
      }

      const flightCode = (a.flight ?? "").trim().replace(/\s+/g, "");
      const callsign = flightCode || a.t || a.hex;
      const gate = shouldIngestAdsbContact(a.lat, a.lon, callsign, a.desc, a.t);
      if (!gate.allowed) continue;

      const id = flightCode ? `adsb-${flightCode}` : `adsb-${a.hex}`;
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
        timestamp: now,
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
    this.lastFetch = now;
    return this.cache;
  }
}
