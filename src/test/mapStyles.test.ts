import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PMTiles } from "pmtiles";
import {
  OPENFREEMAP_DARK_STYLE_URL,
  OPENFREEMAP_PLANET_TILEJSON_URL,
  buildProtomapsDarkStyle,
  buildRealisticSatelliteStyle,
  computeAdaptiveMapConfig,
  resolveMapStyle
} from "../client/lib/mapStyles.js";
import {
  applyUnsharpMaskRgba,
  ESRI_PLACEHOLDER_BYTE_LENGTH,
  ESRI_PLACEHOLDER_FNV1A,
  fnv1a32,
  isEsriPlaceholderTile,
  parseEsriHdTileUrl
} from "../client/lib/esriHdProtocol.js";

describe("Stage 4 — Protomaps / PMTiles Basemap Optimization", () => {
  it("builds a valid MapLibre v8 Protomaps dark style with Ukrainian localization", () => {
    const style = buildProtomapsDarkStyle("https://eye-radar.vercel.app/tiles/ukraine-overview.pmtiles");
    expect(style.version).toBe(8);
    expect((style.sources.protomaps as any).type).toBe("vector");
    expect((style.sources.protomaps as any).url).toBe(
      "pmtiles://https://eye-radar.vercel.app/tiles/ukraine-overview.pmtiles"
    );
    expect(style.layers.length).toBeGreaterThan(20);
    // Ensure Ukrainian language expression is present in place labels
    const serialized = JSON.stringify(style.layers);
    expect(serialized).toContain("name:uk");
  });

  it("builds a hybrid Esri + OpenFreeMap GPU vector + Protomaps PMTiles satellite style without unofficial Google tiles", () => {
    const normalStyle = buildRealisticSatelliteStyle({ performanceTier: "NORMAL" });
    const lowStyle = buildRealisticSatelliteStyle({ performanceTier: "LOW" });
    const serialized = JSON.stringify(normalStyle);

    expect(serialized).not.toContain("mt0.google.com");
    expect(serialized).not.toContain("mt1.google.com");
    expect(serialized).toContain("server.arcgisonline.com/ArcGIS/rest/services/World_Imagery");
    expect(serialized).toContain("pmtiles://");
    expect((normalStyle.sources.openfreemap as any)?.url).toBe(OPENFREEMAP_PLANET_TILEJSON_URL);
    expect(serialized).toContain("name:uk");
    expect((lowStyle.sources["satellite-tiles"] as any).maxzoom).toBe(15);
    expect((normalStyle.sources["satellite-tiles"] as any).maxzoom).toBe(19);
    // High-detail building footprints, minor streets & house numbers enabled on NORMAL/HIGH, trimmed on LOW smartphones
    expect(normalStyle.layers.some((l) => l.id === "ofm-building-outline")).toBe(true);
    expect(normalStyle.layers.some((l) => l.id === "ofm-roads-minor")).toBe(true);
    expect(normalStyle.layers.some((l) => l.id === "ofm-housenumber-labels")).toBe(true);
    expect(lowStyle.layers.some((l) => l.id === "ofm-building-outline")).toBe(false);
    expect(lowStyle.layers.some((l) => l.id === "ofm-roads-minor")).toBe(false);

    // Adaptive DPR & tile-cache budgets cap smartphone memory cleanly
    const lowCfg = computeAdaptiveMapConfig("LOW", 3);
    const normCfg = computeAdaptiveMapConfig("NORMAL", 3);
    const highCfg = computeAdaptiveMapConfig("HIGH", 3);
    expect(lowCfg.pixelRatio).toBe(1.25);
    expect(lowCfg.maxTileCacheSize).toBeLessThan(normCfg.maxTileCacheSize);
    expect(normCfg.maxTileCacheSize).toBeLessThan(highCfg.maxTileCacheSize);
    expect(highCfg.pixelRatio).toBe(2.0);
  });

  it("switches cleanly between realistic satellite, OpenFreeMap vector, custom PMTiles, and offline local PMTiles", () => {
    const sat = resolveMapStyle({ visionMode: "satellite", performanceTier: "NORMAL" });
    expect(sat.styleKey).toContain("satellite-esri-ofm-vector");

    const tactical = resolveMapStyle({ visionMode: "tactical", performanceTier: "NORMAL" });
    expect(tactical.style).toBe(OPENFREEMAP_DARK_STYLE_URL);

    const customPm = resolveMapStyle({
      visionMode: "tactical",
      performanceTier: "NORMAL",
      pmtilesUrl: "https://cdn.example.com/ukraine.pmtiles"
    });
    expect(typeof customPm.style).toBe("object");
    expect(((customPm.style as any).sources.protomaps as any).url).toBe(
      "pmtiles://https://cdn.example.com/ukraine.pmtiles"
    );

    const offlineFallback = resolveMapStyle({
      visionMode: "satellite",
      performanceTier: "NORMAL",
      preferLocalPmtiles: true
    });
    expect(offlineFallback.styleKey).toContain("pmtiles-local");
    expect(typeof offlineFallback.style).toBe("object");
  });

  it("ships a valid, byte-readable self-hosted Ukraine Protomaps PMTiles v3 archive", async () => {
    const archivePath = resolve(process.cwd(), "public/tiles/ukraine-overview.pmtiles");
    expect(existsSync(archivePath)).toBe(true);

    const buf = readFileSync(archivePath);
    expect(buf.byteLength).toBeGreaterThan(100_000);
    expect(buf.byteLength).toBeLessThan(2_500_000); // lean < 2.5 MB budget

    const archive = new PMTiles({
      getKey: () => archivePath,
      async getBytes(offset: number, length: number) {
        const slice = buf.subarray(offset, offset + length);
        return { data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) };
      }
    });
    const header = await archive.getHeader();
    expect(header.specVersion).toBe(3);
    expect(header.minZoom).toBe(0);
    expect(header.maxZoom).toBeGreaterThanOrEqual(5);

    // Kyiv tile at z5: x=18, y=10
    const kyivTile = await archive.getZxy(5, 18, 10);
    expect(kyivTile?.data?.byteLength).toBeGreaterThan(1000);
  });

  it("hides all map labels at maximum zoom and provides esri-hd placeholder replacement + unsharp-mask sharpener", () => {
    const style = buildRealisticSatelliteStyle({ performanceTier: "HIGH" });
    const satSource = style.sources["satellite-tiles"] as any;
    expect(satSource.tiles[0]).toContain("esri-hd://server.arcgisonline.com");

    // Ensure place, street, and housenumber labels fade cleanly to 0 at max zoom
    for (const lid of ["ofm-places-label", "ofm-street-labels", "ofm-housenumber-labels"]) {
      const lyr = style.layers.find((l) => l.id === lid) as any;
      expect(lyr).toBeDefined();
      const op = lyr.paint?.["text-opacity"];
      expect(Array.isArray(op)).toBe(true);
      expect(op[op.length - 1]).toBe(0.0);
      expect(op[op.length - 2]).toBeLessThanOrEqual(17.5);
    }

    // Parse esri-hd:// URL cleanly
    const parsed = parseEsriHdTileUrl(
      "esri-hd://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/19/176692/312801"
    );
    expect(parsed).toEqual({
      httpsBase: "server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile",
      z: 19,
      y: 176692,
      x: 312801
    });

    // Reject a real non-placeholder buffer and verify 2521-byte FNV-1a signature matching constant
    const nonPlaceholder = new Uint8Array(2521).fill(42);
    expect(fnv1a32(nonPlaceholder)).not.toBe(ESRI_PLACEHOLDER_FNV1A);
    expect(isEsriPlaceholderTile(nonPlaceholder)).toBe(false);
    expect(ESRI_PLACEHOLDER_BYTE_LENGTH).toBe(2521);

    // Verify 3x3 unsharp-mask increases local luminance contrast on a sharp step edge within 0..255
    const w = 5;
    const h = 5;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const val = col >= 2 ? 180 : 60;
        const p = (row * w + col) * 4;
        rgba[p] = val;
        rgba[p + 1] = val;
        rgba[p + 2] = val;
        rgba[p + 3] = 255;
      }
    }
    const leftBefore = rgba[(2 * w + 1) * 4];
    const rightBefore = rgba[(2 * w + 2) * 4];
    applyUnsharpMaskRgba(rgba, w, h, 0.5);
    const leftAfter = rgba[(2 * w + 1) * 4];
    const rightAfter = rgba[(2 * w + 2) * 4];
    expect(rightAfter - leftAfter).toBeGreaterThan(rightBefore - leftBefore);
    expect(leftAfter).toBeGreaterThanOrEqual(0);
    expect(rightAfter).toBeLessThanOrEqual(255);
  });
});
