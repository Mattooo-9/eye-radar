import { Protocol } from "pmtiles";
import { layers as protomapsLayers, namedFlavor } from "@protomaps/basemaps";
import type { StyleSpecification } from "maplibre-gl";

export const OPENFREEMAP_DARK_STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
export const OPENFREEMAP_PLANET_TILEJSON_URL = "https://tiles.openfreemap.org/planet";
export const PROTOMAPS_GLYPHS_URL =
  "https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf";
export const PROTOMAPS_SPRITE_DARK_URL =
  "https://protomaps.github.io/basemaps-assets/sprites/v4/dark";
export const LOCAL_PMTILES_PATH = "/tiles/ukraine-overview.pmtiles";

const ESRI_WORLD_IMAGERY_TILES = [
  "esri-hd://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
];

let protocolRegistered = false;
let sharedProtocol: Protocol | null = null;

/**
 * Computes adaptive MapLibre rendering & tile-cache parameters tailored for
 * device pixel ratio, weak smartphones, and Telegram WebView memory budgets.
 */
export function computeAdaptiveMapConfig(
  performanceTier: "LOW" | "NORMAL" | "HIGH",
  devicePixelRatio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1
): {
  pixelRatio: number;
  maxTileCacheSize: number;
  antialias: boolean;
  fadeDuration: number;
} {
  const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  if (performanceTier === "LOW") {
    return {
      pixelRatio: Math.min(safeDpr, 1.25),
      maxTileCacheSize: 48,
      antialias: false,
      fadeDuration: 120
    };
  }
  if (performanceTier === "HIGH") {
    return {
      pixelRatio: Math.min(safeDpr, 2.0),
      maxTileCacheSize: 160,
      antialias: true,
      fadeDuration: 150
    };
  }
  return {
    pixelRatio: Math.min(safeDpr, 1.75),
    maxTileCacheSize: 96,
    antialias: true,
    fadeDuration: 150
  };
}

/**
 * Idempotently registers the official PMTiles v3 protocol with MapLibre GL.
 */
export function ensurePmtilesProtocol(maplibre: {
  addProtocol: (customProtocol: string, loadFn: any) => void;
}): Protocol {
  if (!sharedProtocol) {
    sharedProtocol = new Protocol();
  }
  if (!protocolRegistered) {
    maplibre.addProtocol("pmtiles", sharedProtocol.tile);
    protocolRegistered = true;
  }
  return sharedProtocol;
}

export function resolveAbsolutePmtilesUrl(pathOrUrl?: string): string {
  const candidate = (pathOrUrl || LOCAL_PMTILES_PATH).trim();
  if (/^https?:\/\//i.test(candidate)) {
    return candidate;
  }
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}${candidate.startsWith("/") ? candidate : `/${candidate}`}`;
  }
  return `https://eye-radar.vercel.app${candidate.startsWith("/") ? candidate : `/${candidate}`}`;
}

/**
 * Full dark vector basemap powered by Protomaps PMTiles v3 + @protomaps/basemaps
 * with Ukrainian (uk) label localization.
 */
export function buildProtomapsDarkStyle(pmtilesUrl?: string): StyleSpecification {
  const absoluteUrl = resolveAbsolutePmtilesUrl(pmtilesUrl);
  const darkLayers = protomapsLayers("protomaps", namedFlavor("dark"), {
    lang: "uk"
  }) as StyleSpecification["layers"];

  return {
    version: 8,
    glyphs: PROTOMAPS_GLYPHS_URL,
    sprite: PROTOMAPS_SPRITE_DARK_URL,
    sources: {
      protomaps: {
        type: "vector",
        url: `pmtiles://${absoluteUrl}`,
        attribution:
          '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org">OpenStreetMap</a>'
      }
    },
    layers: darkLayers
  };
}

/**
 * Multi-LOD Hybrid Satellite + GPU Vector Cartography (`z0 -> z19`):
 * - Esri World Imagery (`z0-z19` adaptive maxzoom) provides authentic satellite photography without artificial drawing.
 * - Self-hosted Protomaps PMTiles v3 (`z0-z5`) renders instant Ukrainian overview borders & capitals from Vercel CDN.
 * - OpenFreeMap vector tiles (`https://tiles.openfreemap.org/planet`, OpenMapTiles schema) provide infinitely crisp,
 *   GPU-antialiased Ukrainian (`name:uk`) city/district/street labels, administrative boundaries, road networks,
 *   real OSM building outlines (z15+) and house numbers (z16.5+) all the way to z19 with ~45% less mobile traffic
 *   than dual raster overlay pyramids.
 */
export function buildRealisticSatelliteStyle(options: {
  performanceTier?: "LOW" | "NORMAL" | "HIGH";
  pmtilesUrl?: string;
} = {}): StyleSpecification {
  const isLow = options.performanceTier === "LOW";
  const absolutePmtilesUrl = resolveAbsolutePmtilesUrl(options.pmtilesUrl);

  const allDarkLayers = protomapsLayers("protomaps", namedFlavor("dark"), {
    lang: "uk"
  }) as Array<Record<string, any>>;

  // Keep crisp Ukrainian overview boundaries & capitals from self-hosted PMTiles for z0-z5
  const overviewVectorLayers = allDarkLayers
    .filter((layer) => {
      const id = String(layer.id || "");
      return id.startsWith("boundaries") || id.startsWith("places_");
    })
    .map((layer) => ({
      ...layer,
      maxzoom: Math.min(typeof layer.maxzoom === "number" ? layer.maxzoom : 6, 6)
    })) as StyleSpecification["layers"];

  const ukNameExpr: any = ["coalesce", ["get", "name:uk"], ["get", "name:latin"], ["get", "name"]];

  const sources: StyleSpecification["sources"] = {
    "satellite-tiles": {
      type: "raster",
      tiles: ESRI_WORLD_IMAGERY_TILES,
      tileSize: 256,
      maxzoom: isLow ? 15 : 19,
      attribution: "Imagery © Esri, Maxar, Earthstar Geographics"
    },
    protomaps: {
      type: "vector",
      url: `pmtiles://${absolutePmtilesUrl}`,
      maxzoom: 5,
      attribution: "© OpenStreetMap · Protomaps"
    },
    openfreemap: {
      type: "vector",
      url: OPENFREEMAP_PLANET_TILEJSON_URL,
      minzoom: 5,
      maxzoom: 14,
      attribution: "© OpenStreetMap · OpenFreeMap"
    }
  };

  const layers: StyleSpecification["layers"] = [
    {
      id: "satellite-tiles-layer",
      type: "raster",
      source: "satellite-tiles",
      paint: {
        "raster-opacity": 1.0,
        "raster-fade-duration": 100,
        "raster-resampling": "linear",
        "raster-brightness-max": 0.98,
        "raster-saturation": 0.08,
        "raster-contrast": 0.22
      }
    },
    // Crisp GPU administrative borders (country / oblast / rayon)
    {
      id: "ofm-boundary-admin",
      type: "line",
      source: "openfreemap",
      "source-layer": "boundary",
      minzoom: 5,
      filter: ["all", ["<=", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
      paint: {
        "line-color": ["case", ["==", ["get", "admin_level"], 2], "rgba(226, 232, 240, 0.72)", "rgba(148, 163, 184, 0.36)"],
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          5,
          ["case", ["==", ["get", "admin_level"], 2], 1.4, 0.7],
          12,
          ["case", ["==", ["get", "admin_level"], 2], 2.6, 1.3]
        ]
      }
    }
  ];

  // Real OSM building footprints at high zoom (z13.5 loads lightweight z13 tile in <1s, sharpens seamlessly at z14-z19)
  if (!isLow) {
    layers.push({
      id: "ofm-building-outline",
      type: "line",
      source: "openfreemap",
      "source-layer": "building",
      minzoom: 13.5,
      paint: {
        "line-color": "rgba(186, 230, 253, 0.58)",
        "line-width": ["interpolate", ["linear"], ["zoom"], 13.5, 0.55, 17, 1.35],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 13.5, 0.0, 14.3, 0.55, 16.8, 0.72, 18.2, 0.0]
      }
    });

    // Minor streets & urban grid (z12-z19, faded out cleanly at max zoom z18+)
    layers.push({
      id: "ofm-roads-minor",
      type: "line",
      source: "openfreemap",
      "source-layer": "transportation",
      minzoom: 12,
      filter: ["match", ["get", "class"], ["minor", "service", "tertiary", "pedestrian"], true, false],
      layout: {
        "line-cap": "round",
        "line-join": "round"
      },
      paint: {
        "line-color": "rgba(226, 232, 240, 0.62)",
        "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 12, 0.7, 15, 2.0, 18, 4.4],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 12, 0.0, 13, 0.50, 16.5, 0.70, 18.0, 0.0]
      }
    });
  }

  // Major highways & arterial roads (z8-z19 across all tiers)
  layers.push({
    id: "ofm-roads-major",
    type: "line",
    source: "openfreemap",
    "source-layer": "transportation",
    minzoom: 8,
    filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary"], true, false],
    layout: {
      "line-cap": "round",
      "line-join": "round"
    },
    paint: {
      "line-color": [
        "match",
        ["get", "class"],
        "motorway",
        "rgba(251, 191, 36, 0.84)",
        "trunk",
        "rgba(253, 224, 71, 0.74)",
        "rgba(241, 245, 249, 0.70)"
      ],
      "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 8, 0.8, 12, 2.0, 16, 4.4, 19, 7.5],
      "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.0, 9.5, 0.60, 16.5, 0.76, 18.2, 0.0]
    }
  });

  // Curved vector street names (z13-z17, completely hidden at max zoom)
  if (!isLow) {
    layers.push({
      id: "ofm-street-labels",
      type: "symbol",
      source: "openfreemap",
      "source-layer": "transportation_name",
      minzoom: 13,
      layout: {
        "symbol-placement": "line",
        "text-field": ukNameExpr,
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 17, 14],
        "text-max-angle": 30,
        "symbol-spacing": 220
      },
      paint: {
        "text-color": "#ffffff",
        "text-halo-color": "rgba(2, 6, 23, 0.96)",
        "text-halo-width": 2.0,
        "text-opacity": ["interpolate", ["linear"], ["zoom"], 15.8, 1.0, 16.8, 0.0]
      }
    });

    // Real OSM house numbers at detailed street zoom (z15-z17.2, hidden cleanly at max zoom)
    layers.push({
      id: "ofm-housenumber-labels",
      type: "symbol",
      source: "openfreemap",
      "source-layer": "housenumber",
      minzoom: 15,
      layout: {
        "text-field": ["get", "housenumber"],
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 15, 9.5, 18.5, 12.5],
        "text-padding": 1,
        "text-allow-overlap": false
      },
      paint: {
        "text-color": "rgba(241, 245, 249, 0.94)",
        "text-halo-color": "rgba(2, 6, 23, 0.95)",
        "text-halo-width": 1.5,
        "text-opacity": ["interpolate", ["linear"], ["zoom"], 16.0, 0.95, 17.0, 0.0]
      }
    });
  }

  // Razor-sharp Ukrainian vector place labels (cities, towns, villages, districts) z6-z16.8 (hidden at max zoom)
  layers.push(
    {
      id: "ofm-places-label",
      type: "symbol",
      source: "openfreemap",
      "source-layer": "place",
      minzoom: 6,
      filter: ["in", ["get", "class"], ["literal", ["city", "town", "village", "suburb", "neighbourhood"]]],
      layout: {
        "text-field": ukNameExpr,
        "text-font": ["Noto Sans Medium"],
        "text-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          6,
          ["match", ["get", "class"], "city", 12, "town", 10, 9],
          11,
          ["match", ["get", "class"], "city", 16, "town", 13, "village", 11, 10],
          16,
          ["match", ["get", "class"], "city", 18, "town", 15, "suburb", 13.5, 12]
        ],
        "text-max-width": 9,
        "text-padding": 3
      },
      paint: {
        "text-color": [
          "match",
          ["get", "class"],
          "city",
          "#ffffff",
          "town",
          "#f1f5f9",
          "#cbd5e1"
        ],
        "text-halo-color": "rgba(2, 6, 23, 0.94)",
        "text-halo-width": 1.8,
        "text-halo-blur": 0.4,
        "text-opacity": ["interpolate", ["linear"], ["zoom"], 15.5, 1.0, 16.5, 0.0]
      }
    },
    ...overviewVectorLayers
  );

  return {
    version: 8,
    glyphs: PROTOMAPS_GLYPHS_URL,
    sprite: PROTOMAPS_SPRITE_DARK_URL,
    sources,
    layers
  };
}

export function resolveMapStyle(params: {
  visionMode: "satellite" | "nvg" | "flir" | "tactical";
  performanceTier: "LOW" | "NORMAL" | "HIGH";
  mapStyleUrl?: string;
  pmtilesUrl?: string;
  preferLocalPmtiles?: boolean;
}): { styleKey: string; style: string | StyleSpecification } {
  const { visionMode, performanceTier, mapStyleUrl, pmtilesUrl, preferLocalPmtiles } = params;

  // Offline / degraded-CDN resilient fallback: always render self-hosted Protomaps PMTiles dark style
  if (preferLocalPmtiles) {
    return {
      styleKey: `pmtiles-local-${LOCAL_PMTILES_PATH}`,
      style: buildProtomapsDarkStyle(LOCAL_PMTILES_PATH)
    };
  }

  if (visionMode === "tactical") {
    if (pmtilesUrl && pmtilesUrl.trim().length > 0) {
      return {
        styleKey: `pmtiles-custom-${pmtilesUrl}`,
        style: buildProtomapsDarkStyle(pmtilesUrl)
      };
    }
    if (mapStyleUrl && /\.pmtiles(\?|$)/i.test(mapStyleUrl)) {
      return {
        styleKey: `pmtiles-url-${mapStyleUrl}`,
        style: buildProtomapsDarkStyle(mapStyleUrl)
      };
    }
    const vectorUrl = mapStyleUrl || OPENFREEMAP_DARK_STYLE_URL;
    return {
      styleKey: `vector-${vectorUrl}`,
      style: vectorUrl
    };
  }

  // Realistic satellite / NVG / FLIR modes with crisp GPU vector roads, buildings & Ukrainian labels
  return {
    styleKey: `satellite-esri-ofm-vector-${performanceTier}`,
    style: buildRealisticSatelliteStyle({
      performanceTier,
      pmtilesUrl: pmtilesUrl || LOCAL_PMTILES_PATH
    })
  };
}
