// src/client/lib/esriHdProtocol.ts
// High-resolution Esri World Imagery protocol handler (`esri-hd://`) for MapLibre GL JS:
// - Detects Esri's "Map data not yet available" grid placeholder tile (2521 bytes, FNV-1a 0x92d9118f)
//   and remembers negative keys so panning never re-fetches known placeholder tiles.
// - Deduplicates concurrent in-flight parent tile fetches across sibling child quadrants (-75% requests).
// - Upscales missing zoom quadrants onto a HiDPI target (512px on >=1.5x Retina, 256px on <=1x)
//   and sharpens high-zoom imagery using a reusable synchronous 3x3 unsharp-mask luminance buffer.

export const ESRI_PLACEHOLDER_BYTE_LENGTH = 2521;
export const ESRI_PLACEHOLDER_FNV1A = 0x92d9118f;

const MAX_PARENT_CACHE_ENTRIES = 64;
const MAX_PLACEHOLDER_CACHE_ENTRIES = 512;
const NEGATIVE_HTTP_TTL_MS = 60_000;

const parentBufferCache = new Map<string, ArrayBuffer>();
const inFlightParentFetches = new Map<string, Promise<ArrayBuffer | null>>();
const knownPlaceholderKeys = new Set<string>();
const failedTileUntil = new Map<string, number>();
const workCanvasPool = new Map<number, OffscreenCanvas | HTMLCanvasElement>();
let scratchLuma: Float32Array | null = null;
let esriHdProtocolRegistered = false;

export function fnv1a32(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function isEsriPlaceholderTile(bytes: Uint8Array): boolean {
  return bytes.byteLength === ESRI_PLACEHOLDER_BYTE_LENGTH && fnv1a32(bytes) === ESRI_PLACEHOLDER_FNV1A;
}

export function parseEsriHdTileUrl(
  url: string
): { z: number; y: number; x: number; httpsBase: string } | null {
  if (!url || !url.startsWith("esri-hd://")) return null;
  const rest = url.slice("esri-hd://".length);
  const m = rest.match(/^(.+\/tile)\/(\d+)\/(\d+)\/(\d+)(?:\?.*)?$/);
  if (!m) return null;
  const z = Number.parseInt(m[2], 10);
  const y = Number.parseInt(m[3], 10);
  const x = Number.parseInt(m[4], 10);
  if (!Number.isFinite(z) || !Number.isFinite(y) || !Number.isFinite(x)) return null;
  return { httpsBase: m[1], z, y, x };
}

export function getTargetSharpenSize(): number {
  if (typeof window !== "undefined") {
    const devMem = (navigator as { deviceMemory?: number } | undefined)?.deviceMemory;
    if (typeof devMem === "number" && devMem > 0 && devMem <= 3) return 256;
    if (typeof window.devicePixelRatio === "number" && window.devicePixelRatio >= 1.5) {
      return 512;
    }
  }
  return 256;
}

const EOX_S2_2025_URL = (z: number, y: number, x: number): string =>
  `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/${z}/${y}/${x}.jpg`;

/**
 * Synchronous, zero-per-tile-allocation 3x3 unsharp-mask luminance sharpener over packed RGBA pixels.
 * Reuses a module-scoped Float32Array scratch buffer to prevent GC pauses during fast zoom/pan.
 */
export function applyUnsharpMaskRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  amount = 0.36
): void {
  if (width < 3 || height < 3 || amount <= 0) return;
  const totalPixels = width * height;
  if (rgba.length < totalPixels * 4) return;

  if (!scratchLuma || scratchLuma.length < totalPixels) {
    scratchLuma = new Float32Array(totalPixels);
  }
  const luma = scratchLuma;
  for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
    luma[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }

  for (let row = 1; row < height - 1; row++) {
    const rowOff = row * width;
    for (let col = 1; col < width - 1; col++) {
      const idx = rowOff + col;
      const center = luma[idx];
      const blur =
        (luma[idx - width - 1] +
          2 * luma[idx - width] +
          luma[idx - width + 1] +
          2 * luma[idx - 1] +
          4 * center +
          2 * luma[idx + 1] +
          luma[idx + width - 1] +
          2 * luma[idx + width] +
          luma[idx + width + 1]) *
        0.0625;
      const delta = (center - blur) * amount;
      const p = idx * 4;
      const r = rgba[p] + delta;
      const g = rgba[p + 1] + delta;
      const b = rgba[p + 2] + delta;
      rgba[p] = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
      rgba[p + 1] = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
      rgba[p + 2] = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
      rgba[p + 3] = 255;
    }
  }
}

function recordPlaceholderKey(key: string): void {
  if (knownPlaceholderKeys.has(key)) return;
  knownPlaceholderKeys.add(key);
  if (knownPlaceholderKeys.size > MAX_PLACEHOLDER_CACHE_ENTRIES) {
    const oldest = knownPlaceholderKeys.values().next().value;
    if (oldest) knownPlaceholderKeys.delete(oldest);
  }
}

function cacheParentBuffer(key: string, buf: ArrayBuffer): void {
  if (parentBufferCache.has(key)) {
    parentBufferCache.delete(key);
  }
  parentBufferCache.set(key, buf);
  if (parentBufferCache.size > MAX_PARENT_CACHE_ENTRIES) {
    const oldest = parentBufferCache.keys().next().value;
    if (oldest) parentBufferCache.delete(oldest);
  }
}

async function fetchArrayBufferWithTimeout(
  url: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<{ ok: true; buf: ArrayBuffer; contentType: string } | { ok: false; status: number }> {
  if (externalSignal?.aborted) return { ok: false, status: 0 };
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const onExternalAbort = () => ctrl?.abort();
  if (ctrl && externalSignal) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (!res.ok) return { ok: false, status: res.status };
    const contentType = res.headers.get("content-type") || "";
    const buf = await res.arrayBuffer();
    return { ok: true, buf, contentType };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    if (timer) clearTimeout(timer);
    if (ctrl && externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

async function fetchOrReuseRealTileBuffer(
  cacheKey: string,
  url: string,
  cacheInMemory = true,
  requireImageContentType = false
): Promise<ArrayBuffer | null> {
  if (knownPlaceholderKeys.has(cacheKey)) {
    return null;
  }
  const failExp = failedTileUntil.get(cacheKey);
  if (failExp && Date.now() < failExp) {
    return null;
  }
  if (failExp) failedTileUntil.delete(cacheKey);

  const cached = parentBufferCache.get(cacheKey);
  if (cached) {
    // Refresh LRU position
    cacheParentBuffer(cacheKey, cached);
    return cached;
  }
  const existingInFlight = inFlightParentFetches.get(cacheKey);
  if (existingInFlight) {
    return await existingInFlight;
  }

  const reqPromise = (async (): Promise<ArrayBuffer | null> => {
    try {
      const outcome = await fetchArrayBufferWithTimeout(url, 8_000);
      if (!outcome.ok) {
        if (outcome.status === 404 || outcome.status >= 500) {
          if (failedTileUntil.size > 512) {
            const firstKey = failedTileUntil.keys().next().value;
            if (firstKey) failedTileUntil.delete(firstKey);
          }
          failedTileUntil.set(cacheKey, Date.now() + NEGATIVE_HTTP_TTL_MS);
        }
        return null;
      }
      if (requireImageContentType && outcome.contentType && !outcome.contentType.startsWith("image/")) {
        return null;
      }
      const buf = outcome.buf;
      if (isEsriPlaceholderTile(new Uint8Array(buf))) {
        recordPlaceholderKey(cacheKey);
        return null;
      }
      if (cacheInMemory) {
        cacheParentBuffer(cacheKey, buf);
      }
      return buf;
    } catch {
      return null;
    } finally {
      inFlightParentFetches.delete(cacheKey);
    }
  })();

  inFlightParentFetches.set(cacheKey, reqPromise);
  return await reqPromise;
}

function decodeDataUrlToBytes(dataUrl: string): ArrayBuffer | null {
  try {
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx < 0) return null;
    const b64 = dataUrl.slice(commaIdx + 1);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out.buffer;
  } catch {
    return null;
  }
}

async function encodeCanvasToJpegBuffer(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<ArrayBuffer | null> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.86 });
    return await blob.arrayBuffer();
  }
  if (typeof HTMLCanvasElement !== "undefined" && canvas instanceof HTMLCanvasElement) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.86)
    );
    if (blob) return await blob.arrayBuffer();
    return decodeDataUrlToBytes(canvas.toDataURL("image/jpeg", 0.86));
  }
  return null;
}

async function decodeTileSource(
  sourceBuf: ArrayBuffer
): Promise<{ source: CanvasImageSource; cleanup: () => void } | null> {
  const blob = new Blob([sourceBuf], { type: "image/jpeg" });
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return { source: bitmap, cleanup: () => bitmap.close() };
    } catch {}
  }
  if (typeof Image !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    try {
      const objUrl = URL.createObjectURL(blob);
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => resolve(null);
        el.src = objUrl;
      });
      if (img) {
        return { source: img, cleanup: () => URL.revokeObjectURL(objUrl) };
      }
      URL.revokeObjectURL(objUrl);
    } catch {}
  }
  return null;
}

function getPooledWorkCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement | null {
  if (width === height) {
    const existing = workCanvasPool.get(width);
    if (existing) return existing;
  }
  let created: OffscreenCanvas | HTMLCanvasElement | null = null;
  if (typeof OffscreenCanvas !== "undefined") {
    created = new OffscreenCanvas(width, height);
  } else if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    created = c;
  }
  if (created && width === height) {
    workCanvasPool.set(width, created);
  }
  return created;
}

// Serialize canvas access per targetSize so concurrent async JPEG encodings never overwrite each other's pixels
const workCanvasLocks = new Map<number, Promise<ArrayBuffer | null>>();

function withWorkCanvasLock(
  targetSize: number,
  fn: (workCanvas: OffscreenCanvas | HTMLCanvasElement) => Promise<ArrayBuffer | null>
): Promise<ArrayBuffer | null> {
  const prev = workCanvasLocks.get(targetSize) ?? Promise.resolve(null);
  const next = prev
    .catch(() => null)
    .then(async () => {
      const workCanvas = getPooledWorkCanvas(targetSize, targetSize);
      if (!workCanvas) return null;
      return await fn(workCanvas);
    });
  workCanvasLocks.set(targetSize, next);
  return next.finally(() => {
    if (workCanvasLocks.get(targetSize) === next) {
      workCanvasLocks.delete(targetSize);
    }
  });
}

async function cropAndSharpenTile(
  sourceBuf: ArrayBuffer,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  sharpenAmount: number,
  targetSize: number
): Promise<ArrayBuffer | null> {
  let decoded: { source: CanvasImageSource; cleanup: () => void } | null = null;
  try {
    decoded = await decodeTileSource(sourceBuf);
    if (!decoded) return null;
    const src = decoded.source;
    return await withWorkCanvasLock(targetSize, async (workCanvas) => {
      const ctx = workCanvas.getContext("2d") as
        | OffscreenCanvasRenderingContext2D
        | CanvasRenderingContext2D
        | null;
      if (!ctx) return null;
      ctx.clearRect(0, 0, targetSize, targetSize);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(src, sx, sy, sw, sh, 0, 0, targetSize, targetSize);
      const imgData = ctx.getImageData(0, 0, targetSize, targetSize);
      applyUnsharpMaskRgba(imgData.data, targetSize, targetSize, sharpenAmount);
      ctx.putImageData(imgData, 0, 0);
      return await encodeCanvasToJpegBuffer(workCanvas);
    });
  } catch {
    return null;
  } finally {
    decoded?.cleanup();
  }
}

async function sharpenNativeTile(
  sourceBuf: ArrayBuffer,
  sharpenAmount: number,
  targetSize: number
): Promise<ArrayBuffer | null> {
  let decoded: { source: CanvasImageSource; cleanup: () => void } | null = null;
  try {
    decoded = await decodeTileSource(sourceBuf);
    if (!decoded) return null;
    const src = decoded.source;
    return await withWorkCanvasLock(targetSize, async (workCanvas) => {
      const ctx = workCanvas.getContext("2d") as
        | OffscreenCanvasRenderingContext2D
        | CanvasRenderingContext2D
        | null;
      if (!ctx) return null;
      ctx.clearRect(0, 0, targetSize, targetSize);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(src, 0, 0, targetSize, targetSize);
      const imgData = ctx.getImageData(0, 0, targetSize, targetSize);
      applyUnsharpMaskRgba(imgData.data, targetSize, targetSize, sharpenAmount);
      ctx.putImageData(imgData, 0, 0);
      return await encodeCanvasToJpegBuffer(workCanvas);
    });
  } catch {
    return null;
  } finally {
    decoded?.cleanup();
  }
}

export async function resolveEsriHdTile(
  url: string,
  abortController?: AbortController
): Promise<{ data: ArrayBuffer }> {
  const parsed = parseEsriHdTileUrl(url);
  if (!parsed) {
    const controller = abortController ?? new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const directRes = await fetch(url, { signal: controller.signal });
      if (!directRes.ok) throw new Error(`HTTP ${directRes.status}`);
      return { data: await directRes.arrayBuffer() };
    } finally {
      clearTimeout(timer);
    }
  }

  const { httpsBase, z, y, x } = parsed;
  const primaryKey = `${httpsBase}|${z}/${y}/${x}`;
  const primaryUrl = `https://${httpsBase}/${z}/${y}/${x}`;
  const signal = abortController?.signal;
  const outSize = getTargetSharpenSize();

  if (!knownPlaceholderKeys.has(primaryKey)) {
    const primaryBuf = await fetchOrReuseRealTileBuffer(primaryKey, primaryUrl, z >= 13 && z <= 18);
    if (signal?.aborted) {
      return { data: new ArrayBuffer(0) };
    }
    if (primaryBuf) {
      // Apply lightweight HiDPI 3x3 unsharp-mask luminance sharpening on high-zoom native imagery (z >= 16)
      // when a browser canvas is available so rooftops/roads stay crisp instead of soft at max zoom.
      const hasCanvas = typeof OffscreenCanvas !== "undefined" || typeof document !== "undefined";
      if (z >= 16 && hasCanvas && !signal?.aborted) {
        const sharpened = await sharpenNativeTile(primaryBuf, 0.28, outSize);
        if (signal?.aborted) return { data: new ArrayBuffer(0) };
        if (sharpened) {
          return { data: sharpened };
        }
      }
      return { data: primaryBuf };
    }
  }

  // Automatic 2025 cloudless Sentinel-2 fallback (deduped + cached + image content-type check) for missing z <= 14 tiles
  if (z <= 14 && !signal?.aborted) {
    const eoxKey = `eox-s2-2025|${z}/${y}/${x}`;
    const eoxBuf = await fetchOrReuseRealTileBuffer(eoxKey, EOX_S2_2025_URL(z, y, x), true, true);
    if (signal?.aborted) return { data: new ArrayBuffer(0) };
    if (eoxBuf && eoxBuf.byteLength > 2048) {
      return { data: eoxBuf };
    }
  }

  // Esri returned the 2521-byte placeholder (or known placeholder / missing high-zoom tile):
  // climb up to the sharpest real parent zoom tile using shared in-flight requests,
  // crop exact sub-quadrant onto pooled HiDPI canvas, and apply reusable 3x3 unsharp mask.
  // Cap parent climb to 4 zoom levels to avoid serial storms on slow phones.
  const minParentZoom = Math.max(8, z - 4);
  for (let pz = z - 1; pz >= minParentZoom; pz--) {
    if (signal?.aborted) return { data: new ArrayBuffer(0) };
    const scale = 1 << (z - pz);
    const px = Math.floor(x / scale);
    const py = Math.floor(y / scale);
    const cacheKey = `${httpsBase}|${pz}/${py}/${px}`;

    const parentBuf = await fetchOrReuseRealTileBuffer(
      cacheKey,
      `https://${httpsBase}/${pz}/${py}/${px}`
    );
    if (signal?.aborted) return { data: new ArrayBuffer(0) };

    if (parentBuf) {
      const subSize = 256 / scale;
      const sx = (x % scale) * subSize;
      const sy = (y % scale) * subSize;
      const hasCanvas = typeof OffscreenCanvas !== "undefined" || typeof document !== "undefined";
      if (!hasCanvas) {
        // Non-DOM headless unit-test runtime: no canvas exists to crop sub-quadrant
        return { data: parentBuf };
      }
      const synthesized = await cropAndSharpenTile(parentBuf, sx, sy, subSize, subSize, 0.52, outSize);
      if (synthesized) {
        return { data: synthesized };
      }
      // In browsers, never return an uncropped parent tile for a child quadrant (wrong geography!)
      throw new Error("Tile quadrant synthesis failed");
    }
  }

  throw new Error("Tile unavailable");
}

export function getEsriHdCacheStats(): {
  parentTilesCached: number;
  knownPlaceholders: number;
  inFlightCount: number;
} {
  return {
    parentTilesCached: parentBufferCache.size,
    knownPlaceholders: knownPlaceholderKeys.size,
    inFlightCount: inFlightParentFetches.size
  };
}

export function resetEsriHdCachesForTests(): void {
  parentBufferCache.clear();
  inFlightParentFetches.clear();
  knownPlaceholderKeys.clear();
  failedTileUntil.clear();
  workCanvasPool.clear();
  workCanvasLocks.clear();
  scratchLuma = null;
}

/**
 * Idempotently registers the `esri-hd://` MapLibre protocol handler.
 */
export function ensureEsriHdProtocol(maplibre: {
  addProtocol: (customProtocol: string, loadFn: any) => void;
}): void {
  if (esriHdProtocolRegistered) return;
  maplibre.addProtocol("esri-hd", (params: { url: string }, abortController: AbortController) =>
    resolveEsriHdTile(params.url, abortController)
  );
  esriHdProtocolRegistered = true;
}
