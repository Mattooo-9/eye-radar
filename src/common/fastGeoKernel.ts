// src/common/fastGeoKernel.ts
// Real `rustc`-compiled WebAssembly (wasm32-unknown-unknown) geo, polygon, IMM Kalman & 60fps flight engine.
// Built deterministically from `native/geo_kernel/src/lib.rs` via `npm run build:wasm` into `./rustWasmBinary.ts`.
// Includes an automatic pure-JS fallback solely for environments where WebAssembly is blocked by CSP.

import {
  RUST_WASM_BASE64,
  RUST_WASM_BYTE_LENGTH,
  RUST_WASM_COMPILER,
  RUST_WASM_SHA256
} from "./rustWasmBinary.js";

const EARTH_RADIUS_M = 6_371_000;
const METERS_PER_DEG_LAT = 111_139;

interface RustGeoWasmExports {
  memory: WebAssembly.Memory;
  wasm_scratch_ptr(): number;
  haversine_meters(lat1: number, lon1: number, lat2: number, lon2: number): number;
  bearing_degrees(lat1: number, lon1: number, lat2: number, lon2: number): number;
  destination_point(lat: number, lon: number, headingDeg: number, distM: number): void;
  fast_flat_dist_sq_m(lat1: number, lon1: number, lat2: number, lon2: number, cosLat: number): number;
  shortest_angle_delta_deg(fromDeg: number, toDeg: number): number;
  lerp_angle_deg(fromDeg: number, toDeg: number, alpha: number): number;
  point_in_polygon(lat: number, lon: number, vertexCount: number): number;
  imm_predict_and_update(
    dt: number,
    omega: number,
    qDensity: number,
    zx: number,
    zy: number,
    rAxisSq: number
  ): void;
  aerodynamic_smooth_step(
    prevLat: number,
    prevLon: number,
    prevHeading: number,
    targetLat: number,
    targetLon: number,
    targetHeading: number,
    speedMs: number,
    dtSec: number,
    latCos: number,
    hasKnownHeading: number
  ): void;
}

export interface RustWasmEngineInfo {
  active: boolean;
  engine: "rustc-wasm32" | "js-fallback";
  compiler: string;
  bytes: number;
  sha256: string;
  exportsCount: number;
}

function decodeBase64Bytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

let wasmExports: RustGeoWasmExports | null = null;
let scratchPtrByteOffset = 0;
let scratchF64: Float64Array | null = null;
let wasmActive = false;
let exportsCount = 0;

try {
  if (typeof WebAssembly !== "undefined" && typeof WebAssembly.Module === "function") {
    const bytes = decodeBase64Bytes(RUST_WASM_BASE64);
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const inst = new WebAssembly.Instance(mod, {});
    const exp = inst.exports as unknown as RustGeoWasmExports;
    if (
      exp.memory instanceof WebAssembly.Memory &&
      typeof exp.wasm_scratch_ptr === "function" &&
      typeof exp.haversine_meters === "function" &&
      typeof exp.bearing_degrees === "function" &&
      typeof exp.destination_point === "function" &&
      typeof exp.fast_flat_dist_sq_m === "function" &&
      typeof exp.shortest_angle_delta_deg === "function" &&
      typeof exp.lerp_angle_deg === "function" &&
      typeof exp.point_in_polygon === "function" &&
      typeof exp.imm_predict_and_update === "function" &&
      typeof exp.aerodynamic_smooth_step === "function"
    ) {
      const ptr = exp.wasm_scratch_ptr() >>> 0;
      if ((ptr & 7) === 0 && ptr + 8192 <= exp.memory.buffer.byteLength) {
        wasmExports = exp;
        scratchPtrByteOffset = ptr;
        scratchF64 = new Float64Array(exp.memory.buffer, scratchPtrByteOffset, 1024);
        exportsCount = Object.keys(inst.exports).filter(
          (k) => typeof (inst.exports as Record<string, unknown>)[k] === "function"
        ).length;
        wasmActive = true;
      }
    }
  }
} catch {
  wasmExports = null;
  scratchF64 = null;
  wasmActive = false;
}

function getScratch(): Float64Array | null {
  if (!wasmExports) return null;
  if (!scratchF64 || scratchF64.buffer !== wasmExports.memory.buffer) {
    scratchPtrByteOffset = wasmExports.wasm_scratch_ptr() >>> 0;
    scratchF64 = new Float64Array(wasmExports.memory.buffer, scratchPtrByteOffset, 1024);
  }
  return scratchF64;
}

const toRad = (deg: number): number => (deg * Math.PI) / 180;
const toDeg = (rad: number): number => (rad * 180) / Math.PI;
const wrap360 = (deg: number): number => {
  const w = deg % 360;
  return w >= 0 ? (w >= 360 ? 0 : w) : w + 360;
};

export function isFastGeoWasmActive(): boolean {
  return wasmActive;
}

export function getRustWasmInfo(): RustWasmEngineInfo {
  return {
    active: wasmActive,
    engine: wasmActive ? "rustc-wasm32" : "js-fallback",
    compiler: RUST_WASM_COMPILER,
    bytes: RUST_WASM_BYTE_LENGTH,
    sha256: RUST_WASM_SHA256,
    exportsCount
  };
}

export function haversineMetersWasm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  if (wasmExports) {
    return wasmExports.haversine_meters(lat1, lon1, lat2, lon2);
  }
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const lat1Rad = toRad(lat1);
  const lat2Rad = toRad(lat2);
  const a = Math.max(
    0,
    Math.min(1, Math.sin(dLat / 2) ** 2 + Math.cos(lat1Rad) * Math.cos(lat2Rad) * Math.sin(dLon / 2) ** 2)
  );
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

export function bearingDegreesWasm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  if (wasmExports) {
    return wasmExports.bearing_degrees(lat1, lon1, lat2, lon2);
  }
  const lat1Rad = toRad(lat1);
  const lat2Rad = toRad(lat2);
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(lat2Rad);
  const x =
    Math.cos(lat1Rad) * Math.sin(lat2Rad) -
    Math.sin(lat1Rad) * Math.cos(lat2Rad) * Math.cos(dLon);
  return wrap360(toDeg(Math.atan2(y, x)));
}

export function destinationPointWasm(
  lat: number,
  lon: number,
  headingDeg: number,
  distanceMeters: number
): { lat: number; lon: number } {
  const s = getScratch();
  if (wasmExports && s) {
    wasmExports.destination_point(lat, lon, headingDeg, distanceMeters);
    return { lat: s[0], lon: s[1] };
  }
  const angDist = distanceMeters / EARTH_RADIUS_M;
  const headingRad = toRad(headingDeg);
  const latRad = toRad(lat);
  const lonRad = toRad(lon);
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const sinDist = Math.sin(angDist);
  const cosDist = Math.cos(angDist);
  const nextLat = Math.asin(Math.max(-1, Math.min(1, sinLat * cosDist + cosLat * sinDist * Math.cos(headingRad))));
  const nextLon =
    lonRad +
    Math.atan2(Math.sin(headingRad) * sinDist * cosLat, cosDist - sinLat * Math.sin(nextLat));
  return { lat: toDeg(nextLat), lon: toDeg(nextLon) };
}

export function fastFlatDistSqM(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
  cosLat = Math.cos(((lat1 + lat2) * 0.5 * Math.PI) / 180)
): number {
  if (wasmExports) {
    return wasmExports.fast_flat_dist_sq_m(lat1, lon1, lat2, lon2, cosLat);
  }
  const dLat = (lat2 - lat1) * METERS_PER_DEG_LAT;
  const dLon = (lon2 - lon1) * METERS_PER_DEG_LAT * cosLat;
  return dLat * dLat + dLon * dLon;
}

export function shortestAngleDeltaDeg(fromDeg: number, toDegVal: number): number {
  if (wasmExports) {
    return wasmExports.shortest_angle_delta_deg(fromDeg, toDegVal);
  }
  const diff = toDegVal - fromDeg + 180;
  return diff - 360 * Math.floor(diff / 360) - 180;
}

export function lerpAngleDeg(fromDeg: number, toDegVal: number, alpha: number): number {
  if (!Number.isFinite(fromDeg) || !Number.isFinite(toDegVal) || !Number.isFinite(alpha)) return 0;
  if (wasmExports) {
    return wasmExports.lerp_angle_deg(fromDeg, toDegVal, alpha);
  }
  const raw = fromDeg + shortestAngleDeltaDeg(fromDeg, toDegVal) * alpha;
  return wrap360(raw);
}

export function pointInPolygonWasm(
  lat: number,
  lon: number,
  polygon: Array<[number, number]>
): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || polygon.length < 3) return false;
  const s = getScratch();
  if (wasmExports && s && polygon.length <= 512) {
    for (let i = 0; i < polygon.length; i++) {
      s[i * 2] = polygon[i][0];
      s[i * 2 + 1] = polygon[i][1];
    }
    return wasmExports.point_in_polygon(lat, lon, polygon.length) === 1;
  }
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [latI, lonI] = polygon[i];
    const [latJ, lonJ] = polygon[j];
    const dLat = latJ - latI;
    if (Math.abs(dLat) <= 1e-12) continue;
    const intersect =
      latI > lat !== latJ > lat &&
      lon < ((lonJ - lonI) * (lat - latI)) / dLat + lonI;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function immPredictAndUpdateWasm(
  xMixed: number[],
  pMixed: number[][],
  dt: number,
  omega: number,
  qDensity: number,
  zx: number,
  zy: number,
  rAxisSq: number
): { xPost: number[]; pPost: number[][]; mahaSq: number; sqrtDet: number } | null {
  if (
    xMixed.length !== 4 ||
    pMixed.length !== 4 ||
    !Number.isFinite(dt) ||
    dt <= 0 ||
    !Number.isFinite(omega) ||
    !Number.isFinite(qDensity) ||
    qDensity < 0 ||
    !Number.isFinite(zx) ||
    !Number.isFinite(zy) ||
    !Number.isFinite(rAxisSq) ||
    rAxisSq < 0
  ) {
    return null;
  }
  const s = getScratch();
  if (!wasmExports || !s) return null;

  s[0] = xMixed[0];
  s[1] = xMixed[1];
  s[2] = xMixed[2];
  s[3] = xMixed[3];
  for (let i = 0; i < 4; i++) {
    const row = pMixed[i];
    s[4 + i * 4] = row[0];
    s[4 + i * 4 + 1] = row[1];
    s[4 + i * 4 + 2] = row[2];
    s[4 + i * 4 + 3] = row[3];
  }

  wasmExports.imm_predict_and_update(dt, omega, qDensity, zx, zy, rAxisSq);

  return {
    xPost: [s[20], s[21], s[22], s[23]],
    pPost: [
      [s[24], s[25], s[26], s[27]],
      [s[28], s[29], s[30], s[31]],
      [s[32], s[33], s[34], s[35]],
      [s[36], s[37], s[38], s[39]]
    ],
    mahaSq: s[40],
    sqrtDet: s[41]
  };
}

export function aerodynamicSmoothStepWasm(
  prevLat: number,
  prevLon: number,
  prevHeading: number,
  targetLat: number,
  targetLon: number,
  targetHeading: number,
  speedMs: number,
  dtSec: number,
  latCos: number,
  hasKnownHeading: boolean
): { lat: number; lon: number; heading: number } {
  const safeDt = Number.isFinite(dtSec) && dtSec >= 0 ? dtSec : 0;
  const safeLatCos = Number.isFinite(latCos) && Math.abs(latCos) >= 1e-4 ? latCos : 1;
  if (!Number.isFinite(prevLat) || !Number.isFinite(prevLon) || !Number.isFinite(targetLat) || !Number.isFinite(targetLon)) {
    return {
      lat: Number.isFinite(targetLat) ? targetLat : 0,
      lon: Number.isFinite(targetLon) ? targetLon : 0,
      heading: Number.isFinite(targetHeading) && targetHeading >= 0 ? wrap360(targetHeading) : -1
    };
  }
  if (!hasKnownHeading || prevHeading < 0 || targetHeading < 0 || !Number.isFinite(prevHeading) || !Number.isFinite(targetHeading)) {
    const posAlpha = 1 - Math.exp(-2.8 * safeDt);
    return {
      lat: Math.max(-90, Math.min(90, prevLat + (targetLat - prevLat) * posAlpha)),
      lon: ((((prevLon + (targetLon - prevLon) * posAlpha) + 180) % 360) + 360) % 360 - 180,
      heading: targetHeading >= 0 && Number.isFinite(targetHeading) ? wrap360(targetHeading) : -1
    };
  }
  const s = getScratch();
  if (wasmExports && s) {
    wasmExports.aerodynamic_smooth_step(
      prevLat,
      prevLon,
      prevHeading,
      targetLat,
      targetLon,
      targetHeading,
      Number.isFinite(speedMs) ? speedMs : 0,
      safeDt,
      safeLatCos,
      hasKnownHeading ? 1 : 0
    );
    return {
      lat: Math.max(-90, Math.min(90, s[48])),
      lon: ((((s[49] + 180) % 360) + 360) % 360) - 180,
      heading: s[50]
    };
  }
  const turnAlpha = 1 - Math.exp(-9.0 * safeDt);
  const curHeading = lerpAngleDeg(prevHeading, targetHeading, turnAlpha);
  const moveRad = (curHeading * Math.PI) / 180;
  const moveDistM = hasKnownHeading && Number.isFinite(speedMs) ? speedMs * safeDt : 0;
  const forwardLat = prevLat + (moveDistM * Math.cos(moveRad)) / METERS_PER_DEG_LAT;
  const forwardLon = prevLon + (moveDistM * Math.sin(moveRad)) / (METERS_PER_DEG_LAT * safeLatCos);
  const posAlpha = 1 - Math.exp(-2.8 * safeDt);
  return {
    lat: Math.max(-90, Math.min(90, forwardLat + (targetLat - forwardLat) * posAlpha)),
    lon: ((((forwardLon + (targetLon - forwardLon) * posAlpha) + 180) % 360) + 360) % 360 - 180,
    heading: curHeading
  };
}
