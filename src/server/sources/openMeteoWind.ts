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
    // Cache for 10 minutes
    if (now - this.lastFetch < 600_000 && this.cache.size > 0) {
      return [...this.cache.values()];
    }

    const lats = UKRAINE_WIND_GRID.map((g) => g.lat.toFixed(2)).join(",");
    const lons = UKRAINE_WIND_GRID.map((g) => g.lon.toFixed(2)).join(",");
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=wind_speed_10m,wind_direction_10m`,
      { signal: AbortSignal.timeout(6000) }
    );

    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }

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

    if (samples.length === 0) {
      throw new Error("Open-Meteo: некоректна відповідь без поточних метеоданих");
    }

    this.lastFetch = now;
    return samples;
  }
}
