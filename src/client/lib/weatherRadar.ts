import { fetchWithTimeout } from "./compatFetch.js";

let cachedTileUrl: string | null = null;
let lastFetchTime = 0;

export const getLiveWeatherRadarTileUrl = async (isLowTier = false): Promise<string | null> => {
  const now = Date.now();
  // Cache for 5 minutes in low tier to conserve mobile data, 4 minutes otherwise
  const cacheTtl = isLowTier ? 300_000 : 240_000;
  if (cachedTileUrl && now - lastFetchTime < cacheTtl) {
    return cachedTileUrl;
  }

  try {
    const res = await fetchWithTimeout("https://api.rainviewer.com/public/weather-maps.json", 4500);
    if (res.ok) {
      const data = await res.json();
      const past = data?.radar?.past;
      const host = data?.host || "https://tilecache.rainviewer.com";
      if (Array.isArray(past) && past.length > 0) {
        const latest = past[past.length - 1];
        if (latest?.path) {
          // Color scheme 2 (Universal Blue/Green/Yellow/Orange/Red), smooth 1, snow 1
          cachedTileUrl = `${host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`;
          lastFetchTime = now;
          return cachedTileUrl;
        }
      }
    }
  } catch {
    // Fallback if offline or timeout
  }

  return cachedTileUrl;
};
