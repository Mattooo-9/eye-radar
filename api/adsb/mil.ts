// api/adsb/mil.ts
// Edge-cached (30s) theater-filtered military ADS-B relay on Vercel's serverless egress pool.
// Queries api.adsb.lol/v2/mil + OpenSky Ukraine bounding box IN PARALLEL with tight 4s budgets
// so Vercel Hobby serverless functions ALWAYS complete in < 4.5s (zero 10s timeouts).

interface RelayAircraft {
  hex: string;
  flight?: string;
  r?: string;
  t?: string;
  desc?: string;
  alt_baro?: number | "ground";
  gs?: number;
  track?: number;
  lat: number;
  lon: number;
  squawk?: string;
  seen_pos?: number;
  nac_p?: number;
  mlat?: string[];
}

function inTheaterBox(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= 41.0 &&
    lat <= 56.0 &&
    lon >= 17.0 &&
    lon <= 43.0
  );
}

async function fetchAdsbLolMil(): Promise<{ upstream: string; totalGlobal: number; ac: RelayAircraft[] }> {
  const r = await fetch("https://api.adsb.lol/v2/mil", {
    headers: {
      "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness; Cached Relay)",
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(4_200)
  });
  if (!r.ok) throw new Error(`adsb.lol HTTP ${r.status}`);
  const data = (await r.json()) as { ac?: any[]; aircraft?: any[] };
  const raw = data.ac ?? data.aircraft ?? [];
  const ac: RelayAircraft[] = [];
  for (const a of raw) {
    if (!inTheaterBox(a?.lat, a?.lon)) continue;
    if (typeof a.gs !== "number" || a.gs <= 20) continue;
    ac.push({
      hex: String(a.hex || "").toLowerCase(),
      flight: typeof a.flight === "string" ? a.flight.trim() : undefined,
      r: typeof a.r === "string" ? a.r : undefined,
      t: typeof a.t === "string" ? a.t : undefined,
      desc: typeof a.desc === "string" ? a.desc : undefined,
      alt_baro: a.alt_baro,
      gs: a.gs,
      track: typeof a.track === "number" ? a.track : undefined,
      lat: a.lat,
      lon: a.lon,
      squawk: typeof a.squawk === "string" ? a.squawk : undefined,
      seen_pos: typeof a.seen_pos === "number" ? a.seen_pos : 0,
      nac_p: typeof a.nac_p === "number" ? a.nac_p : undefined,
      mlat: Array.isArray(a.mlat) ? a.mlat : undefined
    });
  }
  return { upstream: "api.adsb.lol/v2/mil", totalGlobal: raw.length, ac };
}

async function fetchOpenSkyUkraine(): Promise<{ upstream: string; totalGlobal: number; ac: RelayAircraft[] }> {
  const r = await fetch(
    "https://opensky-network.org/api/states/all?lamin=44.0&lomin=22.0&lamax=52.6&lomax=40.5",
    {
      headers: {
        "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness; Cached Relay)",
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(4_200)
    }
  );
  if (!r.ok) throw new Error(`opensky HTTP ${r.status}`);
  const data = (await r.json()) as { states?: any[][] | null };
  const ac: RelayAircraft[] = [];
  for (const st of data.states ?? []) {
    const lon = st?.[5];
    const lat = st?.[6];
    const onGround = Boolean(st?.[8]);
    const velMs = st?.[9];
    if (onGround || !inTheaterBox(lat, lon) || typeof velMs !== "number" || velMs <= 20) continue;
    const altM = typeof st[7] === "number" ? st[7] : undefined;
    ac.push({
      hex: String(st[0] || "").toLowerCase(),
      flight: typeof st[1] === "string" ? st[1].trim() : undefined,
      alt_baro: altM !== undefined ? Math.round(altM / 0.3048) : undefined,
      gs: Number((velMs / 0.514444).toFixed(1)),
      track: typeof st[10] === "number" ? Math.round(st[10]) : undefined,
      lat,
      lon,
      squawk: typeof st[14] === "string" ? st[14] : undefined,
      seen_pos: 1
    });
  }
  return { upstream: "opensky-network.org", totalGlobal: (data.states ?? []).length, ac };
}

async function fetchAdsbFiMil(): Promise<{ upstream: string; totalGlobal: number; ac: RelayAircraft[] }> {
  const r = await fetch("https://opendata.adsb.fi/api/v2/mil", {
    headers: {
      "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness; Cached Relay)",
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(4_200)
  });
  if (!r.ok) throw new Error(`adsb.fi HTTP ${r.status}`);
  const data = (await r.json()) as { ac?: any[]; aircraft?: any[] };
  const raw = data.ac ?? data.aircraft ?? [];
  const ac: RelayAircraft[] = [];
  for (const a of raw) {
    if (!inTheaterBox(a?.lat, a?.lon)) continue;
    if (typeof a.gs !== "number" || a.gs <= 20) continue;
    ac.push({
      hex: String(a.hex || "").toLowerCase(),
      flight: typeof a.flight === "string" ? a.flight.trim() : undefined,
      r: typeof a.r === "string" ? a.r : undefined,
      t: typeof a.t === "string" ? a.t : undefined,
      desc: typeof a.desc === "string" ? a.desc : undefined,
      alt_baro: a.alt_baro,
      gs: a.gs,
      track: typeof a.track === "number" ? a.track : undefined,
      lat: a.lat,
      lon: a.lon,
      squawk: typeof a.squawk === "string" ? a.squawk : undefined,
      seen_pos: typeof a.seen_pos === "number" ? a.seen_pos : 0,
      nac_p: typeof a.nac_p === "number" ? a.nac_p : undefined,
      mlat: Array.isArray(a.mlat) ? a.mlat : undefined
    });
  }
  return { upstream: "opendata.adsb.fi/api/v2/mil", totalGlobal: raw.length, ac };
}

export default async function handler(_req: any, res: any) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  try {
    // Query 3 independent ADS-B networks in parallel (4.2s budget): adsb.lol + adsb.fi + OpenSky
    const [lolRes, fiRes, openSkyRes] = await Promise.allSettled([
      fetchAdsbLolMil(),
      fetchAdsbFiMil(),
      fetchOpenSkyUkraine()
    ]);
    const winner =
      lolRes.status === "fulfilled"
        ? lolRes.value
        : fiRes.status === "fulfilled"
        ? fiRes.value
        : openSkyRes.status === "fulfilled"
        ? openSkyRes.value
        : null;

    if (winner) {
      res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=60");
      return res.status(200).json({
        ok: true,
        upstream: winner.upstream,
        totalGlobal: winner.totalGlobal,
        total: winner.ac.length,
        ac: winner.ac,
        timestamp: Date.now()
      });
    }
  } catch {}

  return res.status(502).json({
    ok: false,
    error: "ADS-B upstream feeds temporarily unavailable",
    ac: [],
    timestamp: Date.now()
  });
}
