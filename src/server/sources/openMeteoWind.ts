import { haversineMeters } from "../domain/geo.js";

export interface WindSample {
  city: string;
  lat: number;
  lon: number;
  speedKmh: number;
  directionDeg: number;
  timestamp: number;
}

const UKRAINE_WIND_GRID: Array<{ key: string; city: string; lat: number; lon: number }> = [
  { key: "kyiv", city: "Kyiv", lat: 50.45, lon: 30.52 },
  { key: "kharkiv", city: "Kharkiv", lat: 49.99, lon: 36.23 },
  { key: "dnipro", city: "Dnipro", lat: 48.46, lon: 35.05 },
  { key: "odesa", city: "Odesa", lat: 46.48, lon: 30.72 },
  { key: "lviv", city: "Lviv", lat: 49.84, lon: 24.03 }
];

export class OpenMeteoWindSource {
  private lastFetch = 0;
  private cache = new Map<string, WindSample>();

  getWindAt(lat: number, lon: number): WindSample | null {
    let nearest: WindSample | null = null;
    let minD = Infinity;
    for (const s of this.cache.values()) {
      const d = haversineMeters(lat, lon, s.lat, s.lon);
      if (d < minD) {
        minD = d;
        nearest = s;
      }
    }
    return nearest;
  }

  async fetchWind(): Promise<WindSample[]> {
    const now = Date.now();
    // Cache for 15 minutes to avoid rate-limiting on shared cloud egress IPs
    if (now - this.lastFetch < 900_000 && this.cache.size > 0) {
      return [...this.cache.values()];
    }

    const lats = UKRAINE_WIND_GRID.map((g) => g.lat.toFixed(2)).join(",");
    const lons = UKRAINE_WIND_GRID.map((g) => g.lon.toFixed(2)).join(",");

    let primaryError: string | null = null;
    try {
      const res = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=wind_speed_10m,wind_direction_10m`,
        { signal: AbortSignal.timeout(6000) }
      );

      if (res.ok) {
        const raw = (await res.json()) as
          | Array<{ current?: { wind_speed_10m?: number; wind_direction_10m?: number } }>
          | { current?: { wind_speed_10m?: number; wind_direction_10m?: number } };

        const entries = Array.isArray(raw) ? raw : [raw];
        const samples: WindSample[] = [];
        for (let i = 0; i < Math.min(entries.length, UKRAINE_WIND_GRID.length); i++) {
          const cur = entries[i]?.current;
          const g = UKRAINE_WIND_GRID[i];
          if (!cur || typeof cur.wind_speed_10m !== "number" || typeof cur.wind_direction_10m !== "number") {
            continue;
          }
          const sample: WindSample = {
            city: g.city,
            lat: g.lat,
            lon: g.lon,
            speedKmh: cur.wind_speed_10m,
            directionDeg: cur.wind_direction_10m,
            timestamp: now
          };
          this.cache.set(g.key, sample);
          samples.push(sample);
        }

        if (samples.length > 0) {
          this.lastFetch = now;
          return samples;
        }
        primaryError = "Open-Meteo: некоректна відповідь без поточних метеоданих";
      } else {
        primaryError = `Open-Meteo HTTP ${res.status}`;
      }
    } catch (err) {
      primaryError = err instanceof Error ? err.message : "Open-Meteo network error";
    }

    // Failover to Norwegian Meteorological Institute (MET Norway Locationforecast 2.0) when Open-Meteo 429s
    const metSamples: WindSample[] = [];
    await Promise.allSettled(
      UKRAINE_WIND_GRID.map(async (g) => {
        const res = await fetch(
          `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${g.lat.toFixed(2)}&lon=${g.lon.toFixed(2)}`,
          {
            headers: {
              "User-Agent": "EyeRadar/2.0 (https://eye-radar.vercel.app)"
            },
            signal: AbortSignal.timeout(6000)
          }
        );
        if (!res.ok) return;
        const body = (await res.json()) as {
          properties?: {
            timeseries?: Array<{
              data?: {
                instant?: {
                  details?: {
                    wind_speed?: number;
                    wind_from_direction?: number;
                  };
                };
              };
            }>;
          };
        };
        const details = body?.properties?.timeseries?.[0]?.data?.instant?.details;
        if (
          details &&
          typeof details.wind_speed === "number" &&
          typeof details.wind_from_direction === "number"
        ) {
          const sample: WindSample = {
            city: g.city,
            lat: g.lat,
            lon: g.lon,
            speedKmh: Math.round(details.wind_speed * 3.6 * 10) / 10,
            directionDeg: Math.round(details.wind_from_direction),
            timestamp: now
          };
          this.cache.set(g.key, sample);
          metSamples.push(sample);
        }
      })
    );

    if (metSamples.length > 0) {
      this.lastFetch = now;
      return metSamples;
    }

    if (this.cache.size > 0) {
      return [...this.cache.values()];
    }

    throw new Error(primaryError || "Open-Meteo & MET Norway unavailable");
  }
}
