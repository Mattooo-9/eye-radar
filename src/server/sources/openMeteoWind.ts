export interface WindSample {
  city: string;
  speedKmh: number;
  directionDeg: number;
  timestamp: number;
}

export class OpenMeteoWindSource {
  private lastFetch = 0;
  private cache = new Map<string, WindSample>();

  async fetchWind(): Promise<WindSample[]> {
    const now = Date.now();
    // Cache for 10 minutes
    if (now - this.lastFetch < 600_000 && this.cache.size > 0) {
      return [...this.cache.values()];
    }

    const res = await fetch(
      "https://api.open-meteo.com/v1/forecast?latitude=49.44&longitude=32.06&current=wind_speed_10m,wind_direction_10m",
      { signal: AbortSignal.timeout(6000) }
    );

    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }

    const data = (await res.json()) as { current?: { wind_speed_10m: number; wind_direction_10m: number } };
    if (!data.current || typeof data.current.wind_speed_10m !== "number") {
      throw new Error("Open-Meteo: некоректна відповідь без поточних метеоданих");
    }

    const sample: WindSample = {
      city: "Central Ukraine",
      speedKmh: data.current.wind_speed_10m,
      directionDeg: data.current.wind_direction_10m,
      timestamp: now
    };
    this.cache.set("central", sample);
    this.lastFetch = now;
    return [sample];
  }
}
