// api/adsb/mil.ts
// Edge-cached (10s) Ukraine-polygon + military-classified ADS-B relay on Vercel's serverless egress pool.
// Queries adsb.lol/v2/mil + opendata.adsb.fi/api/v2/mil + OpenSky Ukraine in parallel, merges & deduplicates by hex,
// drops stale (>25s) and grounded contacts, and strictly enforces shouldIngestAdsbContact().

import { shouldIngestAdsbContact } from "../../src/server/sources/adsbClassifier.js";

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

function isFreshAirborne(a: any, seenSec: number): boolean {
  if (!Number.isFinite(seenSec) || seenSec > 25) return false;
  if (a?.alt_baro === "ground") return false;
  if (typeof a?.lat !== "number" || typeof a?.lon !== "number" || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) {
    return false;
  }
  if (typeof a?.gs !== "number" || !Number.isFinite(a.gs) || a.gs <= 20) return false;
  return true;
}

function normalizeAdsbArray(raw: any[], isMilFeed: boolean): RelayAircraft[] {
  const ac: RelayAircraft[] = [];
  for (const a of raw) {
    if (!a || typeof a.hex !== "string" || !a.hex.trim()) continue;
    const seenSec =
      typeof a.seen_pos === "number" && Number.isFinite(a.seen_pos)
        ? a.seen_pos
        : typeof a.seen === "number" && Number.isFinite(a.seen)
        ? a.seen
        : 0;
    if (!isFreshAirborne(a, seenSec)) continue;
    const flight = typeof a.flight === "string" ? a.flight.trim() : undefined;
    const gate = shouldIngestAdsbContact(
      a.lat,
      a.lon,
      flight,
      typeof a.desc === "string" ? a.desc : undefined,
      typeof a.t === "string" ? a.t : undefined
    );
    if (!gate.allowed) continue;
    ac.push({
      hex: a.hex.trim().toLowerCase(),
      flight,
      r: typeof a.r === "string" ? a.r : undefined,
      t: typeof a.t === "string" ? a.t : undefined,
      desc: typeof a.desc === "string" ? a.desc : undefined,
      alt_baro: typeof a.alt_baro === "number" ? a.alt_baro : undefined,
      gs: a.gs,
      track: typeof a.track === "number" && Number.isFinite(a.track) ? a.track : undefined,
      lat: a.lat,
      lon: a.lon,
      squawk: typeof a.squawk === "string" ? a.squawk : undefined,
      seen_pos: Math.max(0, Math.round(seenSec * 10) / 10),
      nac_p: typeof a.nac_p === "number" ? a.nac_p : undefined,
      mlat: Array.isArray(a.mlat) && a.mlat.length > 0 ? a.mlat : undefined
    });
  }
  return ac;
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
  const raw = Array.isArray(data.ac) ? data.ac : Array.isArray(data.aircraft) ? data.aircraft : [];
  return { upstream: "api.adsb.lol/v2/mil", totalGlobal: raw.length, ac: normalizeAdsbArray(raw, true) };
}

async function fetchOpenSkyUkraine(): Promise<{ upstream: string; totalGlobal: number; ac: RelayAircraft[] }> {
  const nowSec = Date.now() / 1000;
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
  const states = Array.isArray(data.states) ? data.states : [];
  const ac: RelayAircraft[] = [];
  for (const st of states) {
    const hex = typeof st?.[0] === "string" ? st[0].trim().toLowerCase() : "";
    const lon = st?.[5];
    const lat = st?.[6];
    const onGround = Boolean(st?.[8]);
    const velMs = st?.[9];
    const timePos = typeof st?.[3] === "number" ? st[3] : typeof st?.[4] === "number" ? st[4] : 0;
    const seenSec = timePos > 0 ? Math.max(0, nowSec - timePos) : 999;
    if (!hex || onGround || seenSec > 25 || typeof lat !== "number" || typeof lon !== "number" || typeof velMs !== "number" || velMs <= 10.3) {
      continue;
    }
    const flight = typeof st[1] === "string" ? st[1].trim() : undefined;
    const gate = shouldIngestAdsbContact(lat, lon, flight);
    if (!gate.allowed) continue;
    const altM = typeof st[7] === "number" ? st[7] : undefined;
    ac.push({
      hex,
      flight,
      alt_baro: altM !== undefined ? Math.round(altM / 0.3048) : undefined,
      gs: Number((velMs / 0.514444).toFixed(1)),
      track: typeof st[10] === "number" && Number.isFinite(st[10]) ? Math.round(st[10]) : undefined,
      lat,
      lon,
      squawk: typeof st[14] === "string" ? st[14] : undefined,
      seen_pos: Math.round(seenSec * 10) / 10
    });
  }
  return { upstream: "opensky-network.org", totalGlobal: states.length, ac };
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
  const raw = Array.isArray(data.ac) ? data.ac : Array.isArray(data.aircraft) ? data.aircraft : [];
  return { upstream: "opendata.adsb.fi/api/v2/mil", totalGlobal: raw.length, ac: normalizeAdsbArray(raw, true) };
}

export default async function handler(_req: any, res: any) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  // Query 3 independent ADS-B networks in parallel (4.2s budget), merge & deduplicate by hex
  const results = await Promise.allSettled([
    fetchAdsbLolMil(),
    fetchAdsbFiMil(),
    fetchOpenSkyUkraine()
  ]);

  const byHex = new Map<string, RelayAircraft>();
  const upstreams: string[] = [];
  let totalGlobal = 0;

  for (const resItem of results) {
    if (resItem.status !== "fulfilled") continue;
    upstreams.push(resItem.value.upstream);
    totalGlobal += resItem.value.totalGlobal;
    for (const ac of resItem.value.ac) {
      const existing = byHex.get(ac.hex);
      if (!existing || (ac.seen_pos ?? 999) < (existing.seen_pos ?? 999)) {
        byHex.set(ac.hex, ac);
      }
    }
  }

  if (upstreams.length > 0) {
    const merged = Array.from(byHex.values());
    res.setHeader("Cache-Control", "public, s-maxage=10, stale-while-revalidate=20");
    return res.status(200).json({
      ok: true,
      upstream: upstreams.join("+"),
      upstreams,
      totalGlobal,
      total: merged.length,
      ac: merged,
      timestamp: Date.now()
    });
  }

  return res.status(502).json({
    ok: false,
    error: "ADS-B upstream feeds temporarily unavailable",
    ac: [],
    timestamp: Date.now()
  });
}
