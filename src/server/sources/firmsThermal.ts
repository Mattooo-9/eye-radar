import type { Observation } from "../domain/types.js";
import { isInsideUkraineGeo } from "./ukraineGeo.js";

const PUBLIC_NASA_VIIRS_FEEDS: Array<{ name: string; url: string }> = [
  {
    name: "NOAA-20 VIIRS",
    url: "https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Europe_24h.csv"
  },
  {
    name: "NOAA-21 VIIRS",
    url: "https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-21-viirs-c2/csv/J2_VIIRS_C2_Europe_24h.csv"
  },
  {
    name: "Suomi-NPP VIIRS",
    url: "https://firms.modaps.eosdis.nasa.gov/data/active_fire/suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_Europe_24h.csv"
  }
];

export class FirmsThermalSource {
  private lastFetch = 0;
  private hasCachedResponse = false;
  private inFlight: Promise<Observation[]> | null = null;
  private readonly mapKey?: string;
  private cachedObservations: Observation[] = [];

  constructor(mapKey?: string) {
    this.mapKey = mapKey;
  }

  async fetchThermalObservations(): Promise<Observation[]> {
    const now = Date.now();
    // Return cached observations within 60 seconds (including legitimate empty airspace)
    if (this.hasCachedResponse && now - this.lastFetch < 60_000) {
      return this.cachedObservations;
    }
    if (this.inFlight) return this.inFlight;
    this.inFlight = this._fetchThermalInner(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async _fetchThermalInner(now: number): Promise<Observation[]> {

    const csvPayloads: Array<{ satellite: string; text: string }> = [];
    const errors: string[] = [];

    if (this.mapKey) {
      try {
        const areaUrl = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${this.mapKey}/VIIRS_NOAA20_NRT/22,44,40,52/1`;
        const res = await fetch(areaUrl, {
          headers: { "User-Agent": "EyeRadar/5.0 (Aviation Safety & Earth Observation)" },
          signal: AbortSignal.timeout(6000)
        });
        if (res.ok) {
          const text = await res.text();
          if (text.trim().startsWith("latitude,")) {
            csvPayloads.push({ satellite: "VIIRS API", text });
          } else {
            errors.push("FIRMS MAP_KEY API: invalid CSV response");
          }
        } else {
          errors.push(`FIRMS MAP_KEY API HTTP ${res.status}`);
        }
      } catch (err) {
        errors.push(`FIRMS MAP_KEY API: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Public open NASA FIRMS VIIRS C2 Europe 24h CSV feeds (NOAA-20, NOAA-21, Suomi-NPP)
    if (csvPayloads.length === 0) {
      await Promise.all(
        PUBLIC_NASA_VIIRS_FEEDS.map(async (feed) => {
          try {
            const res = await fetch(feed.url, {
              headers: {
                "User-Agent": "EyeRadar/5.0 (Civil Airspace & Earth Observation)",
                Accept: "text/csv,text/plain"
              },
              signal: AbortSignal.timeout(8000)
            });
            if (res.ok) {
              const text = await res.text();
              if (text.trim().startsWith("latitude,")) {
                csvPayloads.push({ satellite: feed.name, text });
              } else {
                errors.push(`${feed.name}: invalid CSV header`);
              }
            } else {
              errors.push(`${feed.name}: HTTP ${res.status}`);
            }
          } catch (err) {
            errors.push(`${feed.name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        })
      );
    }

    if (csvPayloads.length === 0) {
      throw new Error(`NASA FIRMS недоступний: ${errors.join("; ") || "немає відповіді"}`);
    }

    const dedup = new Map<string, Observation>();

    for (const payload of csvPayloads) {
      const lines = payload.text.trim().split("\n");
      for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].split(",");
        if (parts.length < 7) continue;

        const lat = parseFloat(parts[0]);
        const lon = parseFloat(parts[1]);
        const bright = parseFloat(parts[2]);
        const dateStr = parts[5];
        const timeStr = parts[6];
        const confStr = parts[8]?.toLowerCase() || "";
        const frp = parseFloat(parts[11]) || 0;

        // Real thermal anomalies inside Ukraine's border polygon (VIIRS I4 >= 295K in winter/night when corroborated by FRP >= 1.5 MW or high conf)
        if (
          Number.isFinite(lat) &&
          Number.isFinite(lon) &&
          Number.isFinite(bright) &&
          bright >= 295 &&
          (bright >= 315 || frp >= 1.5 || confStr === "high" || confStr === "h") &&
          isInsideUkraineGeo(lat, lon)
        ) {
          let observedAt: number | null = null;
          try {
            if (dateStr && timeStr && dateStr.includes("-")) {
              const [y, m, d] = dateStr.split("-").map(Number);
              const paddedTime = timeStr.trim().padStart(4, "0");
              const hh = parseInt(paddedTime.slice(0, 2), 10);
              const mm = parseInt(paddedTime.slice(2, 4), 10);
              const parsedTs = Date.UTC(y, m - 1, d, Number.isFinite(hh) ? hh : 0, Number.isFinite(mm) ? mm : 0);
              if (Number.isFinite(parsedTs) && parsedTs <= now + 3600_000 && now - parsedTs <= 26 * 3600_000) {
                observedAt = parsedTs;
              }
            }
          } catch {}
          if (observedAt === null) continue;

          const conf = confStr === "high" || confStr === "h" ? 0.95 : confStr === "nominal" || confStr === "n" ? 0.85 : 0.72;
          const cellKey = `${lat.toFixed(2)}:${lon.toFixed(2)}`;
          const existing = dedup.get(cellKey);
          const existingBright = typeof existing?.meta?.brightness === "number" ? existing.meta.brightness : 0;
          if (existing && existingBright >= bright) continue;

          dedup.set(cellKey, {
            id: `firms-${lat.toFixed(3)}-${lon.toFixed(3)}`,
            type: "thermal",
            lat,
            lon,
            heading: undefined,
            speed: 0,
            timestamp: observedAt,
            source: "firms",
            confidence: conf,
            uncertaintyRadius: 1500,
            threatEvidence: [`satellite_viirs_thermal_${bright.toFixed(0)}K`],
            meta: {
              brightness: bright,
              frp,
              satellite: payload.satellite,
              source_family: "thermal",
              source_id: "nasa-firms",
              observed_at: observedAt,
              model: `🔥 Теплова аномалія ${payload.satellite} (${bright.toFixed(0)}K${frp > 0 ? ` · ${frp.toFixed(1)} МВт` : ""})`,
              details: `Яскравість VIIRS: ${bright.toFixed(1)} K · Потужність (FRP): ${frp.toFixed(1)} МВт · Супутник: ${payload.satellite}`
            }
          });
        }
      }
    }

    const observations = Array.from(dedup.values());
    this.cachedObservations = observations;
    this.hasCachedResponse = true;
    this.lastFetch = now;
    return observations;
  }
}
