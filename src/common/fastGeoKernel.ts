// src/common/fastGeoKernel.ts
// Zero-dependency compiled WebAssembly hot-path kernel mirroring `native/geo_kernel/src/lib.rs`.
// Compiles once at module load into native machine code via V8 WebAssembly with zero runtime allocations
// and falls back transparently to pure JS if WebAssembly is disabled by host CSP.

const F64_TYPE = 0x7c;

function pushF64Const(bytes: number[], val: number): void {
  bytes.push(0x44);
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, val, true);
  const view = new Uint8Array(buf);
  for (let i = 0; i < 8; i++) bytes.push(view[i]);
}

function pushU32Leb(bytes: number[], n: number): void {
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
}

function pushStr(bytes: number[], s: string): void {
  const enc = new TextEncoder().encode(s);
  pushU32Leb(bytes, enc.length);
  for (let i = 0; i < enc.length; i++) bytes.push(enc[i]);
}

function makeSection(id: number, payload: number[]): number[] {
  const out = [id];
  pushU32Leb(out, payload.length);
  for (let i = 0; i < payload.length; i++) out.push(payload[i]);
  return out;
}

function buildFastGeoWasmBytes(): Uint8Array {
  // Section 1: Type section (3 function signatures)
  const typePayload: number[] = [];
  pushU32Leb(typePayload, 3);
  // Type 0: (f64, f64, f64, f64, f64) -> (f64)
  typePayload.push(0x60, 5, F64_TYPE, F64_TYPE, F64_TYPE, F64_TYPE, F64_TYPE, 1, F64_TYPE);
  // Type 1: (f64, f64) -> (f64)
  typePayload.push(0x60, 2, F64_TYPE, F64_TYPE, 1, F64_TYPE);
  // Type 2: (f64, f64, f64) -> (f64)
  typePayload.push(0x60, 3, F64_TYPE, F64_TYPE, F64_TYPE, 1, F64_TYPE);

  // Section 3: Function section
  const funcPayload = [3, 0, 1, 2];

  // Section 7: Export section
  const exportPayload: number[] = [];
  pushU32Leb(exportPayload, 3);
  pushStr(exportPayload, "fastFlatDistSqM");
  exportPayload.push(0x00, 0);
  pushStr(exportPayload, "shortestAngleDeltaDeg");
  exportPayload.push(0x00, 1);
  pushStr(exportPayload, "lerpAngleDeg");
  exportPayload.push(0x00, 2);

  // Function 0 body: fastFlatDistSqM(lat1, lon1, lat2, lon2, cosLat)
  // locals: 2 x f64 (idx 5 = dLat, idx 6 = dLon)
  const f0: number[] = [0x01, 0x02, F64_TYPE];
  f0.push(0x20, 0x02, 0x20, 0x00, 0xa1); // lat2 - lat1
  pushF64Const(f0, 111_139.0);
  f0.push(0xa2, 0x21, 0x05); // mul, local.set 5
  f0.push(0x20, 0x03, 0x20, 0x01, 0xa1); // lon2 - lon1
  pushF64Const(f0, 111_139.0);
  f0.push(0xa2, 0x20, 0x04, 0xa2, 0x21, 0x06); // mul cosLat, local.set 6
  f0.push(0x20, 0x05, 0x20, 0x05, 0xa2); // dLat * dLat
  f0.push(0x20, 0x06, 0x20, 0x06, 0xa2); // dLon * dLon
  f0.push(0xa0, 0x0b); // add, end

  // Function 1 body: shortestAngleDeltaDeg(fromDeg, toDeg)
  // locals: 1 x f64 (idx 2 = diff)
  const f1: number[] = [0x01, 0x01, F64_TYPE];
  f1.push(0x20, 0x01, 0x20, 0x00, 0xa1); // toDeg - fromDeg
  pushF64Const(f1, 180.0);
  f1.push(0xa0, 0x22, 0x02); // add, local.tee 2 (diff)
  f1.push(0x20, 0x02);
  pushF64Const(f1, 360.0);
  f1.push(0xa3, 0x9c); // div, f64.floor
  pushF64Const(f1, 360.0);
  f1.push(0xa2, 0xa1); // mul, diff - ...
  pushF64Const(f1, 180.0);
  f1.push(0xa1, 0x0b); // sub 180.0, end

  // Function 2 body: lerpAngleDeg(fromDeg, toDeg, alpha)
  // locals: 1 x f64 (idx 3 = raw)
  const f2: number[] = [0x01, 0x01, F64_TYPE];
  f2.push(0x20, 0x00); // fromDeg
  f2.push(0x20, 0x00, 0x20, 0x01, 0x10, 0x01); // call shortestAngleDeltaDeg(fromDeg, toDeg)
  f2.push(0x20, 0x02, 0xa2, 0xa0, 0x22, 0x03); // * alpha + fromDeg -> local.tee 3 (raw)
  f2.push(0x20, 0x03);
  pushF64Const(f2, 360.0);
  f2.push(0xa3, 0x9c); // div, f64.floor
  pushF64Const(f2, 360.0);
  f2.push(0xa2, 0xa1, 0x0b); // mul, sub, end

  // Section 10: Code section
  const codePayload: number[] = [];
  pushU32Leb(codePayload, 3);
  for (const fnBody of [f0, f1, f2]) {
    pushU32Leb(codePayload, fnBody.length);
    for (let i = 0; i < fnBody.length; i++) codePayload.push(fnBody[i]);
  }

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, // "\0asm"
    0x01, 0x00, 0x00, 0x00, // version 1
    ...makeSection(1, typePayload),
    ...makeSection(3, funcPayload),
    ...makeSection(7, exportPayload),
    ...makeSection(10, codePayload)
  ]);
}

interface FastGeoExports {
  fastFlatDistSqM(lat1: number, lon1: number, lat2: number, lon2: number, cosLat: number): number;
  shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number;
  lerpAngleDeg(fromDeg: number, toDeg: number, alpha: number): number;
}

const jsFallback: FastGeoExports = {
  fastFlatDistSqM(lat1, lon1, lat2, lon2, cosLat) {
    const dLat = (lat2 - lat1) * 111_139;
    const dLon = (lon2 - lon1) * 111_139 * cosLat;
    return dLat * dLat + dLon * dLon;
  },
  shortestAngleDeltaDeg(fromDeg, toDeg) {
    const diff = toDeg - fromDeg + 180;
    return diff - 360 * Math.floor(diff / 360) - 180;
  },
  lerpAngleDeg(fromDeg, toDeg, alpha) {
    const raw = fromDeg + jsFallback.shortestAngleDeltaDeg(fromDeg, toDeg) * alpha;
    return raw - 360 * Math.floor(raw / 360);
  }
};

let wasmExports: FastGeoExports | null = null;
let wasmActive = false;

try {
  if (typeof WebAssembly !== "undefined" && typeof WebAssembly.Module === "function") {
    const mod = new WebAssembly.Module(buildFastGeoWasmBytes() as BufferSource);
    const inst = new WebAssembly.Instance(mod, {});
    const exp = inst.exports as unknown as FastGeoExports;
    if (
      typeof exp.fastFlatDistSqM === "function" &&
      typeof exp.shortestAngleDeltaDeg === "function" &&
      typeof exp.lerpAngleDeg === "function"
    ) {
      wasmExports = exp;
      wasmActive = true;
    }
  }
} catch {
  wasmExports = null;
  wasmActive = false;
}

const activeKernel: FastGeoExports = wasmExports ?? jsFallback;

export function isFastGeoWasmActive(): boolean {
  return wasmActive;
}

export function fastFlatDistSqM(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
  cosLat = Math.cos(((lat1 + lat2) * 0.5 * Math.PI) / 180)
): number {
  return activeKernel.fastFlatDistSqM(lat1, lon1, lat2, lon2, cosLat);
}

export function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return activeKernel.shortestAngleDeltaDeg(fromDeg, toDeg);
}

export function lerpAngleDeg(fromDeg: number, toDeg: number, alpha: number): number {
  return activeKernel.lerpAngleDeg(fromDeg, toDeg, alpha);
}
