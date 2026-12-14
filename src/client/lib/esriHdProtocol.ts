// src/client/lib/esriHdProtocol.ts
// High-resolution Esri World Imagery protocol handler (`esri-hd://`) for MapLibre GL JS:
// - Detects Esri's "Map data not yet available" grid placeholder tile (2521 bytes, FNV-1a 0x92d9118f).
// - Recursively resolves the sharpest real parent zoom tile (LRU-cached across sibling quadrants),
//   crops the exact sub-quadrant, and enhances edge clarity with a fast typed-array 3x3 unsharp mask.
// - Applies mild edge sharpening on real z>=17 satellite imagery tiles for crisp high-zoom detail.

export const ESRI_PLACEHOLDER_BYTE_LENGTH = 2521;
export const ESRI_PLACEHOLDER_FNV1A = 0x92d9118f;

const MAX_PARENT_CACHE_ENTRIES = 48;
const parentBufferCache = new Map<string, ArrayBuffer>();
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

/**
 * Zero-inner-allocation 3x3 unsharp-mask luminance sharpener over packed RGBA pixels.
 * Enhances structure/road micro-contrast without color ringing while clamping channels to 0..255.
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

  const luma = new Float32Array(totalPixels);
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

async function fetchRealTileBuffer(
  url: string,
  signal?: AbortSignal
): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(url, signal ? { signal } : undefined);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (isEsriPlaceholderTile(new Uint8Array(buf))) {
      return null;
    }
    return buf;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

async function encodeCanvasToJpegBuffer(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<ArrayBuffer | null> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    return await blob.arrayBuffer();
  }
  if (typeof HTMLCanvasElement !== "undefined" && canvas instanceof HTMLCanvasElement) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.9)
    );
    return blob ? await blob.arrayBuffer() : null;
  }
  return null;
}

function createWorkCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement | null {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c;
  }
  return null;
}

async function cropAndSharpenTile(
  sourceBuf: ArrayBuffer,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  sharpenAmount: number
): Promise<ArrayBuffer | null> {
  if (typeof createImageBitmap !== "function") return null;
  const workCanvas = createWorkCanvas(256, 256);
  if (!workCanvas) return null;

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(new Blob([sourceBuf], { type: "image/jpeg" }));
    const ctx = workCanvas.getContext("2d") as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, 256, 256);
    const imgData = ctx.getImageData(0, 0, 256, 256);
    applyUnsharpMaskRgba(imgData.data, 256, 256, sharpenAmount);
    ctx.putImageData(imgData, 0, 0);
    return await encodeCanvasToJpegBuffer(workCanvas);
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

async function resolveEsriHdTile(
  url: string,
  abortController?: AbortController
): Promise<{ data: ArrayBuffer }> {
  const parsed = parseEsriHdTileUrl(url);
  if (!parsed) {
    const directRes = await fetch(url, abortController ? { signal: abortController.signal } : undefined);
    return { data: await directRes.arrayBuffer() };
  }

  const { httpsBase, z, y, x } = parsed;
  const primaryUrl = `https://${httpsBase}/${z}/${y}/${x}`;
  const signal = abortController?.signal;

  const primaryRes = await fetch(primaryUrl, signal ? { signal } : undefined);
  if (primaryRes.ok) {
    const primaryBuf = await primaryRes.arrayBuffer();
    if (!isEsriPlaceholderTile(new Uint8Array(primaryBuf))) {
      cacheParentBuffer(`${z}/${y}/${x}`, primaryBuf);
      if (z >= 17) {
        const sharpened = await cropAndSharpenTile(primaryBuf, 0, 0, 256, 256, 0.24);
        if (sharpened) return { data: sharpened };
      }
      return { data: primaryBuf };
    }
  } else if (z <= 10 || primaryRes.status >= 500) {
    throw new Error(`Esri tile HTTP ${primaryRes.status}`);
  }

  // Esri returned the 2521-byte "Map data not yet available" grid placeholder (or missing z>10 tile):
  // climb up to the sharpest real parent zoom tile, crop exact child quadrant, and apply unsharp mask.
  const minParentZoom = Math.max(10, z - 5);
  for (let pz = z - 1; pz >= minParentZoom; pz--) {
    if (signal?.aborted) break;
    const scale = 1 << (z - pz);
    const px = Math.floor(x / scale);
    const py = Math.floor(y / scale);
    const cacheKey = `${pz}/${py}/${px}`;

    let parentBuf = parentBufferCache.get(cacheKey) ?? null;
    if (!parentBuf) {
      parentBuf = await fetchRealTileBuffer(`https://${httpsBase}/${pz}/${py}/${px}`, signal);
      if (parentBuf) {
        cacheParentBuffer(cacheKey, parentBuf);
      }
    }

    if (parentBuf) {
      const subSize = 256 / scale;
      const sx = (x % scale) * subSize;
      const sy = (y % scale) * subSize;
      const synthesized = await cropAndSharpenTile(parentBuf, sx, sy, subSize, subSize, 0.42);
      return { data: synthesized ?? parentBuf };
    }
  }

  // Graceful fallback if all parent levels failed
  return { data: new ArrayBuffer(0) };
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
