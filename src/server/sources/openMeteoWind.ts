import { haversineMeters } from "../domain/geo.js";

export interface WindSample {
  city: string;
  lat: number;
  lon: number;
  speedKmh: number;
  directionDeg: number;
  timestamp: number;
}

export interface WindVector {
  speedKmh: number;
  directionDeg: number;
}

const UKRAINE_WIND_GRID: Array<{ key: string; city: string; lat: number; lon: number }> = [
  { key: "kyiv", city: "Kyiv", lat: 50.45, lon: 30.52 },
  { key: "kharkiv", city: "Kharkiv", lat: 49.99, lon: 36.23 },
  { key: "dnipro", city: "Dnipro", lat: 48.46, lon: 35.05 },
  { key: "odesa", city: "Odesa", lat: 46.48, lon: 30.72 },
  { key: "lviv", city: "Lviv", lat: 49.84, lon: 24.03 },
  { key: "sumy", city: "Sumy", lat: 50.91, lon: 34.80 },
  { key: "chernihiv", city: "Chernihiv", lat: 51.49, lon: 31.29 },
  { key: "zaporizhzhia", city: "Zaporizhzhia", lat: 47.84, lon: 35.14 },
  { key: "mykolaiv", city: "Mykolaiv", lat: 46.97, lon: 32.00 },
  { key: "poltava", city: "Poltava", lat: 49.59, lon: 34.55 },
  { key: "vinnytsia", city: "Vinnytsia", lat: 49.23, lon: 28.47 }
];

/**
 * Inverse Distance Weighted (IDW, w = 1 / max(d_km, 5)^2) spatial interpolation of meteorological
 * wind vectors across Cartesian (u, v) components so UAV flight-level wind varies smoothly between stations.
 */
export function interpolateWindVectorIDW(
  lat: number,
  lon: number,
  samples: Array<{ lat: number; lon: number; speedKmh: number; directionDeg: number }>
): WindVector | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || samples.length === 0) return null;

  let sumW = 0;
  let sumU = 0;
  let sumV = 0;
  for (const s of samples) {
    if (!Number.isFinite(s.speedKmh) || !Number.isFinite(s.directionDeg)) continue;
    const distKm = Math.max(5, haversineMeters(lat, lon, s.lat, s.lon) / 1000);
    const w = 1 / (distKm * distKm);
    const rad = (s.directionDeg * Math.PI) / 180;
    sumW += w;
    sumU += w * s.speedKmh * Math.sin(rad);
    sumV += w * s.speedKmh * Math.cos(rad);
  }
  if (sumW <= 0) return null;

  const u = sumU / sumW;
  const v = sumV / sumW;
  const speedKmh = Math.round(Math.hypot(u, v) * 10) / 10;
  const directionDeg = ((Math.round((Math.atan2(u, v) * 180) / Math.PI) % 360) + 360) % 360;
  return { speedKmh, directionDeg };
}

export class OpenMeteoWindSource {
  private lastFetch = 0;
  private cache = new Map<string, WindSample>();
  private inFlight: Promise<WindSample[]> | null = null;
  private failureBackoffUntil = 0;

  getWindAt(lat: number, lon: number): WindSample | null {
    const samples = [...this.cache.values()];
    if (samples.length === 0) return null;
    const blended = interpolateWindVectorIDW(lat, lon, samples);
    let nearest: WindSample | null = null;
    let minD = Infinity;
    for (const s of samples) {
      const d = haversineMeters(lat, lon, s.lat, s.lon);
      if (d < minD) {
        minD = d;
        nearest = s;
      }
    }
    if (!nearest || !blended) return nearest;
    return {
      ...nearest,
      speedKmh: blended.speedKmh,
      directionDeg: blended.directionDeg
    };
  }

  async fetchWind(): Promise<WindSample[]> {
    const now = Date.now();
    // Cache for 15 minutes to avoid rate-limiting on shared cloud egress IPs
    if (now - this.lastFetch < 900_000 && this.cache.size > 0) {
      return [...this.cache.values()];
    }
    if (now < this.failureBackoffUntil) {
      if (this.cache.size > 0) return [...this.cache.values()];
      throw new Error("Open-Meteo/MET Norway backoff active");
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    this.inFlight = this.doFetchWind(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async doFetchWind(now: number): Promise<WindSample[]> {
    const lats = UKRAINE_WIND_GRID.map((g) => g.lat.toFixed(2)).join(",");
    const lons = UKRAINE_WIND_GRID.map((g) => g.lon.toFixed(2)).join(",");

    let primaryError: string | null = null;
    try {
      const res = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=wind_speed_120m,wind_direction_120m,wind_speed_10m,wind_direction_10m`,
        { signal: AbortSignal.timeout(6000) }
      );

      if (res.ok) {
        const ct = res.headers.get("content-type") || "";
        if (ct && !ct.toLowerCase().includes("json")) {
          throw new Error(`Open-Meteo unexpected content-type: ${ct}`);
        }
        const raw = (await res.json()) as
          | Array<{
              current?: {
                wind_speed_120m?: number;
                wind_direction_120m?: number;
                wind_speed_10m?: number;
                wind_direction_10m?: number;
              };
            }>
          | {
              current?: {
                wind_speed_120m?: number;
                wind_direction_120m?: number;
                wind_speed_10m?: number;
                wind_direction_10m?: number;
              };
            };

        const entries = Array.isArray(raw) ? raw : [raw];
        const samples: WindSample[] = [];
        for (let i = 0; i < Math.min(entries.length, UKRAINE_WIND_GRID.length); i++) {
          const cur = entries[i]?.current;
          const g = UKRAINE_WIND_GRID[i];
          const speed =
            typeof cur?.wind_speed_120m === "number"
              ? cur.wind_speed_120m
              : cur?.wind_speed_10m;
          const dir =
            typeof cur?.wind_direction_120m === "number"
              ? cur.wind_direction_120m
              : cur?.wind_direction_10m;
          if (
            !cur ||
            typeof speed !== "number" ||
            typeof dir !== "number" ||
            !Number.isFinite(speed) ||
            !Number.isFinite(dir) ||
            speed < 0 ||
            speed > 350 ||
            dir < 0 ||
            dir > 360
          ) {
            continue;
          }
          const sample: WindSample = {
            city: g.city,
            lat: g.lat,
            lon: g.lon,
            speedKmh: speed,
            directionDeg: dir,
            timestamp: now
          };
          this.cache.set(g.key, sample);
          samples.push(sample);
        }

        if (samples.length > 0) {
          this.lastFetch = now;
          this.failureBackoffUntil = 0;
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
        const ct = res.headers.get("content-type") || "";
        if (ct && !ct.toLowerCase().includes("json")) return;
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
        if (details && typeof details.wind_speed === "number" && typeof details.wind_from_direction === "number") {
          const speedKmh = Math.round(details.wind_speed * 3.6 * 10) / 10;
          const dir = details.wind_from_direction;
          if (!Number.isFinite(speedKmh) || !Number.isFinite(dir) || speedKmh < 0 || speedKmh > 350 || dir < 0 || dir > 360) {
            return;
          }
          const sample: WindSample = {
            city: g.city,
            lat: g.lat,
            lon: g.lon,
            speedKmh,
            directionDeg: Math.round(dir),
            timestamp: now
          };
          this.cache.set(g.key, sample);
          metSamples.push(sample);
        }
      })
    );

    if (metSamples.length > 0) {
      this.lastFetch = now;
      this.failureBackoffUntil = 0;
      return metSamples;
    }

    this.failureBackoffUntil = Date.now() + 30_000;
    throw new Error(primaryError || "Open-Meteo & MET Norway unavailable");
  }
}
