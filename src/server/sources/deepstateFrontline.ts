// src/server/sources/deepstateFrontline.ts
// Live official DeepStateMap UA frontline, occupied territory & gray combat zone GeoJSON feed.

export interface FrontlineSnapshot {
  source: string;
  updatedAt: number;
  revisionId: number | null;
  featureCount: number;
  geojson: {
    type: "FeatureCollection";
    features: Array<{
      type: "Feature";
      properties: { zone: "occupied" | "cadlr_crimea" | "contested"; name: string };
      geometry: { type: "Polygon" | "MultiPolygon"; coordinates: any };
    }>;
  };
}

const DEEPSTATE_LAST_URL = "https://deepstatemap.live/api/history/last";
const CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes

function roundCoords(coords: any): any {
  if (!Array.isArray(coords)) return coords;
  if (coords.length >= 2 && typeof coords[0] === "number" && typeof coords[1] === "number") {
    return [Math.round(coords[0] * 10000) / 10000, Math.round(coords[1] * 10000) / 10000];
  }
  return coords.map(roundCoords);
}

function getFirstPoint(coords: any): [number, number] | null {
  if (!Array.isArray(coords) || coords.length === 0) return null;
  if (typeof coords[0] === "number" && typeof coords[1] === "number") {
    return [coords[0], coords[1]];
  }
  return getFirstPoint(coords[0]);
}

function isInUkraineBox(lon: number, lat: number): boolean {
  return Number.isFinite(lon) && Number.isFinite(lat) && lat >= 44.0 && lat <= 52.8 && lon >= 22.0 && lon <= 40.6;
}

export class DeepStateFrontlineSource {
  private lastFetch = 0;
  private cache: FrontlineSnapshot | null = null;
  private inFlight: Promise<FrontlineSnapshot> | null = null;
  private failureBackoffUntil = 0;

  getCached(): FrontlineSnapshot | null {
    return this.cache;
  }

  /**
   * Extracts a decimated set of live boundary vertices (~240 points) from occupied/contested
   * DeepStateMap polygons so the threat classifier uses real-time frontline geometry.
   */
  extractBoundaryPoints(snapshot: FrontlineSnapshot | null = this.cache): Array<{ lat: number; lon: number }> {
    if (!snapshot) return [];
    const allPts: Array<{ lat: number; lon: number }> = [];
    const collectRing = (ring: unknown): void => {
      if (!Array.isArray(ring)) return;
      for (const item of ring) {
        if (Array.isArray(item) && item.length >= 2 && typeof item[0] === "number" && typeof item[1] === "number") {
          const lon = item[0];
          const lat = item[1];
          if (isInUkraineBox(lon, lat)) {
            allPts.push({ lat, lon });
          }
        } else if (Array.isArray(item)) {
          collectRing(item);
        }
      }
    };
    for (const f of snapshot.geojson.features) {
      if (f.properties.zone === "occupied" || f.properties.zone === "contested") {
        collectRing(f.geometry.coordinates);
      }
    }
    if (allPts.length <= 260) return allPts;
    const step = Math.max(1, Math.ceil(allPts.length / 260));
    const sampled: Array<{ lat: number; lon: number }> = [];
    for (let i = 0; i < allPts.length; i += step) {
      sampled.push(allPts[i]);
    }
    return sampled;
  }

  /**
   * Extracts outer polygon rings ([lon, lat][]) for all occupied, CADLR/Crimea, and contested zones
   * so real-time access control blocks coordinates inside live occupied territory polygons.
   */
  extractOccupiedRings(snapshot: FrontlineSnapshot | null = this.cache): Array<Array<[number, number]>> {
    if (!snapshot) return [];
    const rings: Array<Array<[number, number]>> = [];
    for (const f of snapshot.geojson.features) {
      const z = f.properties.zone;
      if (z !== "occupied" && z !== "cadlr_crimea" && z !== "contested") continue;
      if (f.geometry.type === "Polygon") {
        const outer = f.geometry.coordinates?.[0];
        if (Array.isArray(outer) && outer.length >= 4) {
          rings.push(outer as Array<[number, number]>);
        }
      } else if (f.geometry.type === "MultiPolygon") {
        for (const poly of f.geometry.coordinates || []) {
          const outer = poly?.[0];
          if (Array.isArray(outer) && outer.length >= 4) {
            rings.push(outer as Array<[number, number]>);
          }
        }
      }
    }
    return rings;
  }

  async fetchFrontline(force = false): Promise<FrontlineSnapshot> {
    const now = Date.now();
    if (!force && this.cache && now - this.lastFetch < CACHE_TTL_MS) {
      return this.cache;
    }
    if (!force && now < this.failureBackoffUntil) {
      if (this.cache) return this.cache;
      throw new Error("DeepStateMap backoff active");
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    this.inFlight = this.doFetchFrontline(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async doFetchFrontline(now: number): Promise<FrontlineSnapshot> {
    try {
      const res = await fetch(DEEPSTATE_LAST_URL, {
        headers: {
          "User-Agent": "EyeRadar/2.0 (Civil Airspace & Frontline Awareness)",
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(12_000)
      });

      if (!res.ok) {
        throw new Error(`DeepStateMap HTTP ${res.status}`);
      }
      const ct = res.headers.get("content-type") || "";
      if (ct && !ct.toLowerCase().includes("json")) {
        throw new Error(`DeepStateMap unexpected content-type: ${ct}`);
      }

      const raw = (await res.json()) as {
        id?: number;
        map?: { features?: Array<{ geometry?: { type?: string; coordinates?: any }; properties?: { fill?: string; name?: string } }> };
      };

      const rawFeatures = raw?.map?.features;
      if (!Array.isArray(rawFeatures) || rawFeatures.length === 0) {
        throw new Error("DeepStateMap: порожній або некоректний GeoJSON");
      }

      const compactFeatures: FrontlineSnapshot["geojson"]["features"] = [];

      for (const f of rawFeatures) {
        const gType = f?.geometry?.type;
        if (gType !== "Polygon" && gType !== "MultiPolygon") continue;

        const fill = String(f?.properties?.fill || "").toLowerCase();
        let zone: "occupied" | "cadlr_crimea" | "contested" | null = null;
        if (fill === "#a52714") zone = "occupied";
        else if (fill === "#880e4f") zone = "cadlr_crimea";
        else if (fill === "#bcaaa4") zone = "contested";
        if (!zone) continue;

        const pt = getFirstPoint(f.geometry?.coordinates);
        if (!pt || !isInUkraineBox(pt[0], pt[1])) continue;

        const rawName = String(f?.properties?.name || "");
        const ukName = rawName.split("///")[0].trim() || (zone === "contested" ? "Сіра зона" : "Окупована територія");

        compactFeatures.push({
          type: "Feature",
          properties: { zone, name: ukName },
          geometry: {
            type: gType,
            coordinates: roundCoords(f.geometry?.coordinates)
          }
        });
      }

      if (compactFeatures.length === 0) {
        throw new Error("DeepStateMap: не знайдено полігонів лінії фронту в межах України");
      }

      const snapshot: FrontlineSnapshot = {
        source: "deepstatemap.live",
        updatedAt: now,
        revisionId: typeof raw.id === "number" ? raw.id : null,
        featureCount: compactFeatures.length,
        geojson: {
          type: "FeatureCollection",
          features: compactFeatures
        }
      };

      this.cache = snapshot;
      this.lastFetch = now;
      this.failureBackoffUntil = 0;
      return snapshot;
    } catch (err) {
      this.failureBackoffUntil = Date.now() + 30_000;
      throw err;
    }
  }
}
