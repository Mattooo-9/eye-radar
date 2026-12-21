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

    // On Render (where shared cloud egress IPs are rate-limited 429 by api.adsb.lol),
    // query our fast 30s edge-cached Vercel ADS-B relay FIRST, with direct api.adsb.lol fallback.
    const relayUrl =
      (process.env.ADSB_RELAY_URL || "https://eye-radar.vercel.app/api/adsb/mil").trim();
    const isRenderCloud = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID);
    const endpoints = (
      isRenderCloud
        ? [relayUrl, "https://api.adsb.lol/v2/mil", "https://api.adsb.lol/v2/lat/49.0/lon/31.5/dist/250"]
        : ["https://api.adsb.lol/v2/mil", relayUrl, "https://api.adsb.lol/v2/lat/49.0/lon/31.5/dist/250"]
    ).filter(Boolean);

    let data: AdsbResponse | null = null;
    let lastErrorMsg = "adsb.lol unreachable";

    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "EyeRadar/2.0 (Civil Airspace Monitor)",
            Accept: "application/json"
          },
          signal: AbortSignal.timeout(10_000)
        });
        if (res.ok) {
          data = (await res.json()) as AdsbResponse;
          break;
        }
        if (res.status === 429) {
          const retrySec = Number(res.headers.get("retry-after") || 0);
          const boundedRetrySec = retrySec > 0 ? Math.min(Math.max(15, retrySec), 180) : 75;
          lastErrorMsg = `adsb.lol HTTP 429 (ліміт запитів, пауза ${boundedRetrySec} с)`;
          continue; // Try regional fallback bucket before backing off
        }
        lastErrorMsg = `adsb.lol HTTP ${res.status}`;
      } catch (err) {
        lastErrorMsg = err instanceof Error ? err.message : String(err);
      }
    }

    if (!data) {
      if (lastErrorMsg.includes("HTTP 429")) {
        const m = lastErrorMsg.match(/пауза\s+(\d+)\s*с/);
        const waitSec = m ? Number.parseInt(m[1], 10) : 75;
        this.backoffUntil = now + waitSec * 1000;
      }
      throw new Error(lastErrorMsg);
    }

    const aircraftList = [...(data.aircraft ?? data.ac ?? [])];

    // Supplemental best-effort concurrent fetch of LADD + PIA restricted/privacy transponders on adsb.lol.
    // Never blocks or fails primary /v2/mil observations if rate-limited or unreachable.
    const extraOutcomes = await Promise.allSettled(
      ["https://api.adsb.lol/v2/ladd", "https://api.adsb.lol/v2/pia"].map(async (extraUrl) => {
        const res = await fetch(extraUrl, {
          headers: {
            "User-Agent": "EyeRadar/2.0 (Civil Airspace Monitor)",
            Accept: "application/json"
          },
          signal: AbortSignal.timeout(4_000)
        });
        if (!res.ok) return [] as AdsbAircraft[];
        const j = (await res.json()) as AdsbResponse;
        return j.aircraft ?? j.ac ?? [];
      })
    );
    for (const outcome of extraOutcomes) {
      if (outcome.status === "fulfilled" && outcome.value.length > 0) {
        aircraftList.push(...outcome.value);
      }
    }
    for (const a of aircraftList) {
      if (
        !a ||
        typeof a.hex !== "string" ||
        !a.hex.trim() ||
        a.alt_baro === "ground" ||
        typeof a.lat !== "number" ||
        typeof a.lon !== "number" ||
        typeof a.gs !== "number" ||
        a.gs <= 20
      ) {
        continue;
      }
      const seenAgeSec =
        typeof a.seen_pos === "number" && Number.isFinite(a.seen_pos)
          ? a.seen_pos
          : typeof (a as any).seen === "number" && Number.isFinite((a as any).seen)
          ? (a as any).seen
          : 0;
      if (seenAgeSec > 25) {
        continue;
      }
      if (a.lat < 41.0 || a.lat > 56.0 || a.lon < 17.0 || a.lon > 43.0) {
        continue;
      }

      const hex = a.hex.trim().toLowerCase();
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
      const objectId = `adsb-${hex}`;

      obsMap.set(
        objectId,
        createUnifiedObservation({
          source_id: "adsb.lol",
          source_family: "adsb",
          event_id: `adsb-${hex}-${now}`,
          object_id: objectId,
          observed_at: now - Math.max(0, seenAgeSec) * 1000,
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
            Array.isArray(a.mlat) && a.mlat.length > 0 ? "mlat_triangulated" : "direct_adsb"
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
