import { memo, useEffect, useRef } from "react";
import maplibregl, { type Map } from "maplibre-gl";
import type { ImpactEvent, TrackPacket } from "../hooks/useWsRadar";
import type { TrustedLocation } from "../location/useTrustedLocation";
import { destinationPoint, haversineMeters } from "../lib/geo";
import { findNearestLandmark } from "../lib/landmarks";
import { computeSolarMapLighting } from "../lib/solarTerminator";
import { getLiveWeatherRadarTileUrl } from "../lib/weatherRadar";
import { calculateSatellitePositions, type SatelliteTrack } from "../lib/satelliteRecon";
import { getFrontlineGeoJSON, getOccupiedZoneGeoJSON } from "../lib/ukraineBorders";
import type { AlertFeedStatus, FilterState } from "../types";
import { getTierConfig } from "../lib/hardwareBenchmark.js";
import { trackStore, isCivilAviation, type ClientUncertaintyEvent } from "../lib/trackStore.js";
import { isConfirmedAirTargetPacket } from "../lib/uiTruthfulnessGuard.js";
import { renderTacticalGlyph } from "../lib/tacticalGlyphs.js";
import { aerodynamicSmoothStepWasm } from "../../common/fastGeoKernel.js";
import { LOCATIONS } from "./CitySelector";
import { computeAdaptiveMapConfig, ensurePmtilesProtocol, resolveMapStyle } from "../lib/mapStyles";
import { ensureEsriHdProtocol } from "../lib/esriHdProtocol";
import { fetchWithTimeout } from "../lib/compatFetch";

export type VisionMode = "satellite" | "nvg" | "flir" | "tactical";
export type SolarMode = "auto" | "day" | "night";

interface MapViewProps {
  packets: TrackPacket[];
  mapStyleUrl: string;
  pmtilesUrl?: string;
  preferLocalPmtiles?: boolean;
  location: TrustedLocation | null;
  confirmedLocation?: { lat: number; lon: number; name: string; region?: string } | null;
  filters?: FilterState;
  satelliteMode?: boolean;
  visionMode?: VisionMode;
  solarMode?: SolarMode;
  selectedTarget?: TrackPacket | null;
  isPickingLocation?: boolean;
  showDayNight?: boolean;
  showWeather?: boolean;
  showSatellites?: boolean;
  showFrontline?: boolean;
  showFirms?: boolean;
  showAviation?: boolean;
  showAlerts?: boolean;
  showUncertainty?: boolean;
  followingTargetId?: string | null;
  onStopFollow?: () => void;
  onMapReady?: (map: Map) => void;
  selectedLocation?: { lat: number; lon: number } | null;
  onSelectTarget?: (packet: TrackPacket) => void;
  onSelectLocation?: (lat: number, lon: number) => void;
  onPickLocation?: (lat: number, lon: number) => void;
  impacts?: ImpactEvent[];
  selectedImpact?: ImpactEvent | null;
  onSelectImpact?: (event: ImpactEvent) => void;
  timelineOffsetSec?: number;
  performanceTier?: "LOW" | "NORMAL" | "HIGH";
  activeAlerts?: string[];
  missileThreatOblasts?: string[];
  alertStatus?: AlertFeedStatus;
}

const metersPerPixel = (latitude: number, zoom: number): number =>
  (156543.03392 * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom;

const drawTextWithOutline = (
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor = "#f8fafc",
  strokeColor = "rgba(0, 0, 0, 0.9)",
  font = "bold 11px Inter, system-ui, sans-serif"
) => {
  ctx.save();
  ctx.font = font;
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fillColor;
  ctx.fillText(text, x, y);
  ctx.restore();
};

const drawImpactEvent = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  event: ImpactEvent,
  now: number
) => {
  const isImpact = event.type === "impact";
  const elapsedMs = Math.max(0, now - event.timestamp);
  const maxTtlMs = isImpact ? 60 * 60 * 1000 : 10 * 60 * 1000; // Impacts 60m, Intercepts 10m

  // Drop events older than their respective TTL
  if (elapsedMs > maxTtlMs) return;

  const decayProgress = elapsedMs / maxTtlMs;
  const visualAlpha = Math.max(0.3, 1 - decayProgress * 0.7);

  ctx.save();
  ctx.globalAlpha = visualAlpha;

  // 2. Compact military tactical badge (clean, unbloated, high-contrast)
  const minAgo = Math.max(1, Math.round(elapsedMs / 60000));
  const timeText = elapsedMs < 60000 ? "< 1 хв тому" : minAgo < 60 ? `${minAgo} хв тому` : `${Math.floor(minAgo / 60)} год тому`;
  const label = isImpact ? `ПРИЛІТ (${timeText})` : `ЗБИТТЯ (${timeText})`;

  ctx.font = "bold 9px Inter, system-ui, -apple-system, sans-serif";
  const textWidth = ctx.measureText(label).width;
  const pillW = textWidth + 12;
  const pillH = 17;
  const pillX = x - pillW / 2;
  const pillY = y - pillH / 2;

  // Drop shadow
  ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;

  ctx.fillStyle = isImpact ? "rgba(127, 29, 29, 0.95)" : "rgba(14, 116, 144, 0.95)";
  ctx.strokeStyle = isImpact ? "#ef4444" : "#38bdf8";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 4);
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent";
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(label, x, y + 0.5);

  ctx.restore();
};

const drawUavSilhouette = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rotation: number,
  color: string,
  timeMs: number,
  model?: string,
  speedKmh: number = 180
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rotation * Math.PI) / 180);

  const modelLc = model?.toLowerCase() ?? "";
  const isJet = Boolean(modelLc.includes("238") || modelLc.includes("jet") || modelLc.includes("реактив"));
  const isRecon = Boolean(
    modelLc.includes("recon") ||
    modelLc.includes("розвід") ||
    modelLc.includes("supercam") ||
    modelLc.includes("orlan") ||
    modelLc.includes("zala")
  );

  if (isRecon) {
    // Orlan-10 / Supercam S350 — high-aspect straight wing ISR UAV
    ctx.shadowColor = "rgba(0,0,0,0.8)";
    ctx.shadowBlur = 5;

    // Fuselage pod (flat belly, rounded top)
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.moveTo(-size * 0.13, -size * 0.72);
    ctx.quadraticCurveTo(-size * 0.17, 0, -size * 0.14, size * 0.55);
    ctx.lineTo(size * 0.14, size * 0.55);
    ctx.quadraticCurveTo(size * 0.17, 0, size * 0.13, -size * 0.72);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // High-aspect straight wings
    ctx.fillStyle = "#1e3a5f";
    ctx.beginPath();
    ctx.moveTo(-size * 0.15, -size * 0.08);
    ctx.lineTo(-size * 1.05, -size * 0.04);
    ctx.lineTo(-size * 1.05, size * 0.18);
    ctx.lineTo(-size * 0.15, size * 0.14);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(size * 0.15, -size * 0.08);
    ctx.lineTo(size * 1.05, -size * 0.04);
    ctx.lineTo(size * 1.05, size * 0.18);
    ctx.lineTo(size * 0.15, size * 0.14);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 0.8;
    ctx.stroke();

    // Pusher prop at tail
    const reA = (timeMs / 12) % 360;
    ctx.save();
    ctx.translate(0, size * 0.55);
    ctx.rotate((reA * Math.PI) / 180);
    ctx.strokeStyle = "rgba(148,163,184,0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-size * 0.22, 0); ctx.lineTo(size * 0.22, 0);
    ctx.moveTo(0, -size * 0.22); ctx.lineTo(0, size * 0.22);
    ctx.stroke();
    ctx.fillStyle = "#f59e0b";
    ctx.beginPath(); ctx.arc(0, 0, 2, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    // V-tail
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(-size * 0.28, size * 0.42);
    ctx.lineTo(0, size * 0.30);
    ctx.lineTo(size * 0.28, size * 0.42);
    ctx.stroke();

    // EO/IR sensor ball under nose
    ctx.fillStyle = "#0ea5e9";
    ctx.beginPath();
    ctx.arc(0, -size * 0.68, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#bae6fd";
    ctx.beginPath();
    ctx.arc(-0.6, -size * 0.68 - 0.6, 1.2, 0, Math.PI * 2);
    ctx.fill();

  } else if (isJet) {
    // Shahed-238 — turbojet delta (stealth matte black)
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 6;

    // Main delta wing body
    ctx.fillStyle = "#09090b";
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.95);
    ctx.lineTo(size * 0.78, size * 0.52);
    ctx.lineTo(size * 0.78, size * 0.70);
    ctx.lineTo(size * 0.60, size * 0.70);
    ctx.lineTo(size * 0.16, size * 0.47);
    ctx.lineTo(size * 0.11, size * 0.64);
    ctx.lineTo(-size * 0.11, size * 0.64);
    ctx.lineTo(-size * 0.16, size * 0.47);
    ctx.lineTo(-size * 0.60, size * 0.70);
    ctx.lineTo(-size * 0.78, size * 0.70);
    ctx.lineTo(-size * 0.78, size * 0.52);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Fuselage spine
    ctx.fillStyle = "#1c1917";
    ctx.beginPath();
    ctx.ellipse(0, -size * 0.10, size * 0.12, size * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();

    // Wing panel lines
    ctx.strokeStyle = "rgba(251,191,36,0.25)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.55); ctx.lineTo(size * 0.62, size * 0.44);
    ctx.moveTo(0, -size * 0.55); ctx.lineTo(-size * 0.62, size * 0.44);
    ctx.stroke();

    // Jet exhaust plume (animated)
    const plumeLen = size * (0.28 + Math.sin(timeMs / 16) * 0.09);
    const grad = ctx.createLinearGradient(0, size * 0.64, 0, size * 0.64 + plumeLen);
    grad.addColorStop(0, "rgba(251,191,36,0.95)");
    grad.addColorStop(0.4, "rgba(239,68,68,0.7)");
    grad.addColorStop(1, "rgba(239,68,68,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(-size * 0.09, size * 0.64);
    ctx.lineTo(0, size * 0.64 + plumeLen);
    ctx.lineTo(size * 0.09, size * 0.64);
    ctx.closePath();
    ctx.fill();

    // Wingtip fins
    ctx.fillStyle = "#27272a";
    ctx.fillRect(-size * 0.78, size * 0.46, 2.5, size * 0.24);
    ctx.fillRect(size * 0.78 - 2.5, size * 0.46, 2.5, size * 0.24);
    ctx.fillStyle = "#f59e0b";
    ctx.fillRect(-size * 0.78, size * 0.46, 2.5, size * 0.08);
    ctx.fillRect(size * 0.78 - 2.5, size * 0.46, 2.5, size * 0.08);

    // Nose glint
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(0, -size * 0.88, 1.8, 0, Math.PI * 2);
    ctx.fill();

  } else {
    // Shahed-136 — pusher-prop kamikaze delta (most common target)
    ctx.shadowColor = "rgba(0,0,0,0.85)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 1;

    // Delta wing (RAM-coated dark graphite)
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.95);  // Nose radome
    ctx.lineTo(size * 0.76, size * 0.48);  // Right wingtip
    ctx.lineTo(size * 0.76, size * 0.65);
    ctx.lineTo(size * 0.62, size * 0.65);
    ctx.lineTo(size * 0.16, size * 0.45);
    ctx.lineTo(size * 0.12, size * 0.58);
    ctx.lineTo(-size * 0.12, size * 0.58);
    ctx.lineTo(-size * 0.16, size * 0.45);
    ctx.lineTo(-size * 0.62, size * 0.65);
    ctx.lineTo(-size * 0.76, size * 0.65);
    ctx.lineTo(-size * 0.76, size * 0.48);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Upper fuselage fairing / spine
    ctx.fillStyle = "#334155";
    ctx.beginPath();
    ctx.ellipse(0, -size * 0.10, size * 0.13, size * 0.50, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(239,68,68,0.5)";
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // Wing structural ribs
    ctx.strokeStyle = "rgba(148,163,184,0.30)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.50); ctx.lineTo(size * 0.60, size * 0.42);
    ctx.moveTo(0, -size * 0.50); ctx.lineTo(-size * 0.60, size * 0.42);
    ctx.moveTo(0, -size * 0.20); ctx.lineTo(size * 0.42, size * 0.38);
    ctx.moveTo(0, -size * 0.20); ctx.lineTo(-size * 0.42, size * 0.38);
    ctx.stroke();

    // Winglet vertical fins (white + red tip)
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(-size * 0.76, size * 0.42, 2.5, size * 0.23);
    ctx.fillRect(size * 0.76 - 2.5, size * 0.42, 2.5, size * 0.23);
    ctx.fillStyle = "#ef4444";
    ctx.fillRect(-size * 0.76, size * 0.42, 2.5, size * 0.08);
    ctx.fillRect(size * 0.76 - 2.5, size * 0.42, 2.5, size * 0.08);

    // Nose guidance radome
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(0, -size * 0.88, 2.0, 0, Math.PI * 2);
    ctx.fill();

    // MD-550 pusher propeller (spinning animation)
    const propAngle = (timeMs / 9) % 360;
    ctx.save();
    ctx.translate(0, size * 0.58);
    ctx.rotate((propAngle * Math.PI) / 180);
    // 3-blade prop
    for (let b = 0; b < 3; b++) {
      ctx.fillStyle = "rgba(226,232,240,0.88)";
      ctx.beginPath();
      ctx.ellipse(0, -size * 0.18, size * 0.04, size * 0.18, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.rotate((120 * Math.PI) / 180);
    }
    ctx.fillStyle = "#f59e0b";
    ctx.beginPath();
    ctx.arc(0, 0, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
};


const drawMissileSilhouette = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rotation: number,
  color: string,
  timeMs: number = 0
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rotation * Math.PI) / 180);

  ctx.shadowColor = "rgba(0,0,0,0.85)";
  ctx.shadowBlur = 6;

  // Main fuselage — Kh-101 narrow ogive torpedo body
  const bodyGrad = ctx.createLinearGradient(-size * 0.18, 0, size * 0.18, 0);
  bodyGrad.addColorStop(0, "#1e293b");
  bodyGrad.addColorStop(0.35, "#334155");
  bodyGrad.addColorStop(0.65, "#475569");
  bodyGrad.addColorStop(1, "#1e293b");
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(0, -size * 1.02);       // Ogive nose tip
  ctx.bezierCurveTo(size * 0.06, -size * 0.9, size * 0.17, -size * 0.7, size * 0.17, -size * 0.45);
  ctx.lineTo(size * 0.17, size * 0.55);
  ctx.bezierCurveTo(size * 0.17, size * 0.72, size * 0.09, size * 0.78, 0, size * 0.78);
  ctx.bezierCurveTo(-size * 0.09, size * 0.78, -size * 0.17, size * 0.72, -size * 0.17, size * 0.55);
  ctx.lineTo(-size * 0.17, -size * 0.45);
  ctx.bezierCurveTo(-size * 0.17, -size * 0.7, -size * 0.06, -size * 0.9, 0, -size * 1.02);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Deployed folding cruise wing (port side)
  ctx.fillStyle = "#334155";
  ctx.beginPath();
  ctx.moveTo(-size * 0.17, -size * 0.18);
  ctx.lineTo(-size * 0.75, -size * 0.02);
  ctx.lineTo(-size * 0.75, size * 0.09);
  ctx.lineTo(-size * 0.17, size * 0.01);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.7)";
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Deployed folding cruise wing (starboard side)
  ctx.beginPath();
  ctx.moveTo(size * 0.17, -size * 0.18);
  ctx.lineTo(size * 0.75, -size * 0.02);
  ctx.lineTo(size * 0.75, size * 0.09);
  ctx.lineTo(size * 0.17, size * 0.01);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Cruciform tail fins (4 fins — top view shows 2 laterals)
  ctx.fillStyle = "#1e293b";
  // Lateral fins
  ctx.beginPath();
  ctx.moveTo(-size * 0.17, size * 0.45);
  ctx.lineTo(-size * 0.44, size * 0.68);
  ctx.lineTo(-size * 0.44, size * 0.76);
  ctx.lineTo(-size * 0.12, size * 0.60);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(size * 0.17, size * 0.45);
  ctx.lineTo(size * 0.44, size * 0.68);
  ctx.lineTo(size * 0.44, size * 0.76);
  ctx.lineTo(size * 0.12, size * 0.60);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Turbofan exhaust nozzle glow
  const exGlow = size * (0.22 + Math.sin(timeMs / 14) * 0.06);
  const exhaustGrad = ctx.createRadialGradient(0, size * 0.78, 0, 0, size * 0.78, exGlow);
  exhaustGrad.addColorStop(0, "rgba(251,191,36,0.9)");
  exhaustGrad.addColorStop(0.4, "rgba(239,68,68,0.5)");
  exhaustGrad.addColorStop(1, "rgba(239,68,68,0)");
  ctx.fillStyle = exhaustGrad;
  ctx.beginPath();
  ctx.arc(0, size * 0.78, exGlow, 0, Math.PI * 2);
  ctx.fill();

  // Nose radome tip
  ctx.fillStyle = "#f0f9ff";
  ctx.beginPath();
  ctx.arc(0, -size * 0.96, 2, 0, Math.PI * 2);
  ctx.fill();

  // INS/GLONASS seeker dome highlight on body
  ctx.fillStyle = "rgba(56,189,248,0.4)";
  ctx.beginPath();
  ctx.ellipse(0, -size * 0.70, size * 0.06, size * 0.10, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};


const drawKabSilhouette = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rotation: number,
  color: string,
  _timeMs: number
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rotation * Math.PI) / 180);

  // Soft warning tactical shadow
  ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 1;

  // 1. Deployed Folding Swept-Back Planar Wings (UMPK Pop-Out Wings)
  ctx.fillStyle = "#334155";
  ctx.beginPath();
  // Left wing
  ctx.moveTo(0, -size * 0.15);
  ctx.lineTo(-size * 1.15, size * 0.15);
  ctx.lineTo(-size * 1.15, size * 0.28);
  ctx.lineTo(-size * 0.18, size * 0.12);
  // Right wing
  ctx.lineTo(size * 0.18, size * 0.12);
  ctx.lineTo(size * 1.15, size * 0.28);
  ctx.lineTo(size * 1.15, size * 0.15);
  ctx.lineTo(0, -size * 0.15);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.lineWidth = 1.0;
  ctx.stroke();

  // Wing leading edge high-visibility tactical chevrons
  ctx.fillStyle = "#ef4444";
  ctx.fillRect(-size * 1.15, size * 0.15, size * 0.2, size * 0.1);
  ctx.fillRect(size * 0.95, size * 0.15, size * 0.2, size * 0.1);

  // 2. Heavy FAB-500 Bomb Casing (Aerodynamic Ogive Torpedo Body)
  ctx.fillStyle = "#1e293b"; // Heavy steel casing
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.98); // Bomb nose fuze tip
  ctx.lineTo(size * 0.18, -size * 0.65);
  ctx.lineTo(size * 0.22, 0);
  ctx.lineTo(size * 0.22, size * 0.45);
  ctx.lineTo(size * 0.12, size * 0.72); // Tapered boat tail
  ctx.lineTo(-size * 0.12, size * 0.72);
  ctx.lineTo(-size * 0.22, size * 0.45);
  ctx.lineTo(-size * 0.22, 0);
  ctx.lineTo(-size * 0.18, -size * 0.65);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // 3. Dorsal UMPK module spine beam (балка кріплення модуля корекції)
  ctx.fillStyle = "#475569";
  ctx.fillRect(-size * 0.08, -size * 0.45, size * 0.16, size * 0.9);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.6)";
  ctx.lineWidth = 0.8;
  ctx.strokeRect(-size * 0.08, -size * 0.45, size * 0.16, size * 0.9);

  // 4. Cruciform Tail Stabilizer Fins & Rudders
  ctx.beginPath();
  // Left fin
  ctx.moveTo(-size * 0.12, size * 0.62);
  ctx.lineTo(-size * 0.45, size * 0.82);
  ctx.lineTo(-size * 0.45, size * 0.90);
  ctx.lineTo(-size * 0.08, size * 0.78);
  // Right fin
  ctx.moveTo(size * 0.12, size * 0.62);
  ctx.lineTo(size * 0.45, size * 0.82);
  ctx.lineTo(size * 0.45, size * 0.90);
  ctx.lineTo(size * 0.08, size * 0.78);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.3;
  ctx.stroke();

  // 5. Hardened Nose Fuze Pin (with bright targeting glint)
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(0, -size * 0.95, 2.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawFpvSilhouette = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rotation: number,
  color: string,
  timeMs: number
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rotation * Math.PI) / 180);

  ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
  ctx.shadowBlur = 4;

  // 1. Carbon Fiber X-Frame Diagonal Arms
  const armSpan = size * 0.72;
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  // Front-left to rear-right
  ctx.moveTo(-armSpan, -armSpan);
  ctx.lineTo(armSpan, armSpan);
  // Front-right to rear-left
  ctx.moveTo(armSpan, -armSpan);
  ctx.lineTo(-armSpan, armSpan);
  ctx.stroke();

  // 2. Under-slung Munition (PG-7V rocket / HE charge)
  ctx.fillStyle = "#475569";
  ctx.beginPath();
  ctx.ellipse(0, size * 0.05, size * 0.15, size * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#f43f5e";
  ctx.lineWidth = 1.0;
  ctx.stroke();

  // 3. Central Electronics Body & LiPo Battery
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(-size * 0.22, -size * 0.28, size * 0.44, size * 0.56);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-size * 0.22, -size * 0.28, size * 0.44, size * 0.56);

  // LiPo battery straps
  ctx.fillStyle = "#f59e0b";
  ctx.fillRect(-size * 0.18, -size * 0.12, size * 0.36, size * 0.08);

  // 4. Four High-Speed Spinning Propellers (Animated discs)
  const propRadius = size * 0.32;
  const propAngle = (timeMs / 8) % 360;
  const motorPositions = [
    [-armSpan, -armSpan], // Front-Left
    [armSpan, -armSpan],  // Front-Right
    [-armSpan, armSpan],  // Rear-Left
    [armSpan, armSpan]    // Rear-Right
  ];

  for (let i = 0; i < motorPositions.length; i++) {
    const [mx, my] = motorPositions[i];

    // Motor bell
    ctx.fillStyle = "#64748b";
    ctx.beginPath();
    ctx.arc(mx, my, 2.5, 0, Math.PI * 2);
    ctx.fill();

    // Blurred rotor disk
    ctx.beginPath();
    ctx.arc(mx, my, propRadius, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(217, 70, 239, 0.18)";
    ctx.fill();
    ctx.strokeStyle = "rgba(217, 70, 239, 0.45)";
    ctx.lineWidth = 0.8;
    ctx.stroke();

    // Spinning 3-blade prop lines
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(((propAngle * (i % 2 === 0 ? 1 : -1) + i * 45) * Math.PI) / 180);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    ctx.lineWidth = 1.2;
    for (let b = 0; b < 3; b++) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -propRadius);
      ctx.stroke();
      ctx.rotate((120 * Math.PI) / 180);
    }
    ctx.restore();
  }

  // 5. Front-Facing FPV Optical Camera Lens (pointing forward!)
  ctx.fillStyle = "#0284c7";
  ctx.beginPath();
  ctx.arc(0, -size * 0.34, 2.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#38bdf8";
  ctx.beginPath();
  ctx.arc(0, -size * 0.34, 1.4, 0, Math.PI * 2);
  ctx.fill();

  // 6. Rear ELRS/VTX Antenna Stub
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, size * 0.28);
  ctx.lineTo(0, size * 0.48);
  ctx.stroke();

  ctx.restore();
};

const drawAircraftSilhouette = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rotation: number,
  color: string,
  timeMs: number
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rotation * Math.PI) / 180);

  ctx.shadowColor = "rgba(0,0,0,0.8)";
  ctx.shadowBlur = 7;

  // Fuselage body with gradient shading (dark top, lighter belly)
  const fuseGrad = ctx.createLinearGradient(-size * 0.16, 0, size * 0.16, 0);
  fuseGrad.addColorStop(0, "#1e293b");
  fuseGrad.addColorStop(0.4, "#334155");
  fuseGrad.addColorStop(0.6, "#475569");
  fuseGrad.addColorStop(1, "#1e293b");
  ctx.fillStyle = fuseGrad;
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.96);         // Nose radome tip
  ctx.bezierCurveTo(size * 0.08, -size * 0.78, size * 0.14, -size * 0.52, size * 0.14, -size * 0.18);
  ctx.lineTo(size * 0.14, size * 0.72);
  ctx.bezierCurveTo(size * 0.14, size * 0.84, size * 0.06, size * 0.90, 0, size * 0.88);
  ctx.bezierCurveTo(-size * 0.06, size * 0.90, -size * 0.14, size * 0.84, -size * 0.14, size * 0.72);
  ctx.lineTo(-size * 0.14, -size * 0.18);
  ctx.bezierCurveTo(-size * 0.14, -size * 0.52, -size * 0.08, -size * 0.78, 0, -size * 0.96);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.1;
  ctx.stroke();

  // Swept main wings (delta/cropped delta — Su-25/MiG style)
  ctx.fillStyle = "#1e3a5f";
  // Right wing
  ctx.beginPath();
  ctx.moveTo(size * 0.14, -size * 0.05);
  ctx.lineTo(size * 0.90, size * 0.32);
  ctx.lineTo(size * 0.90, size * 0.42);
  ctx.lineTo(size * 0.38, size * 0.42);
  ctx.lineTo(size * 0.14, size * 0.28);
  ctx.closePath();
  ctx.fill();
  // Left wing
  ctx.beginPath();
  ctx.moveTo(-size * 0.14, -size * 0.05);
  ctx.lineTo(-size * 0.90, size * 0.32);
  ctx.lineTo(-size * 0.90, size * 0.42);
  ctx.lineTo(-size * 0.38, size * 0.42);
  ctx.lineTo(-size * 0.14, size * 0.28);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.9;
  ctx.stroke();

  // Horizontal stabilizers (tail planes)
  ctx.fillStyle = "#1e3a5f";
  ctx.beginPath();
  ctx.moveTo(size * 0.14, size * 0.62);
  ctx.lineTo(size * 0.52, size * 0.82);
  ctx.lineTo(size * 0.52, size * 0.88);
  ctx.lineTo(size * 0.14, size * 0.76);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-size * 0.14, size * 0.62);
  ctx.lineTo(-size * 0.52, size * 0.82);
  ctx.lineTo(-size * 0.52, size * 0.88);
  ctx.lineTo(-size * 0.14, size * 0.76);
  ctx.closePath();
  ctx.fill();

  // Wing structural panel lines
  ctx.strokeStyle = "rgba(148,163,184,0.25)";
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  ctx.moveTo(size * 0.14, size * 0.10); ctx.lineTo(size * 0.70, size * 0.36);
  ctx.moveTo(-size * 0.14, size * 0.10); ctx.lineTo(-size * 0.70, size * 0.36);
  ctx.stroke();

  // Cockpit canopy (fighter-style bubble)
  ctx.fillStyle = "#7dd3fc";
  ctx.beginPath();
  ctx.ellipse(0, -size * 0.62, size * 0.08, size * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.ellipse(-size * 0.025, -size * 0.68, size * 0.035, size * 0.10, 0.2, 0, Math.PI * 2);
  ctx.fill();

  // Twin engine nacelles (under rear fuselage)
  ctx.fillStyle = "#0f172a";
  ctx.beginPath();
  ctx.rect(-size * 0.36, size * 0.30, size * 0.12, size * 0.32);
  ctx.fill();
  ctx.beginPath();
  ctx.rect(size * 0.24, size * 0.30, size * 0.12, size * 0.32);
  ctx.fill();

  // Afterburner glow from both engines
  const abFlicker = Math.sin(timeMs / 30) * 0.12 + 0.88;
  const abLen = size * (0.18 + Math.sin(timeMs / 22) * 0.05);
  const abGradL = ctx.createLinearGradient(-size * 0.30, size * 0.62, -size * 0.30, size * 0.62 + abLen);
  abGradL.addColorStop(0, `rgba(251,191,36,${abFlicker})`);
  abGradL.addColorStop(0.45, `rgba(239,68,68,${abFlicker * 0.65})`);
  abGradL.addColorStop(1, "rgba(239,68,68,0)");
  ctx.fillStyle = abGradL;
  ctx.beginPath();
  ctx.moveTo(-size * 0.36, size * 0.62); ctx.lineTo(-size * 0.30, size * 0.62 + abLen); ctx.lineTo(-size * 0.24, size * 0.62);
  ctx.closePath(); ctx.fill();
  const abGradR = ctx.createLinearGradient(size * 0.30, size * 0.62, size * 0.30, size * 0.62 + abLen);
  abGradR.addColorStop(0, `rgba(251,191,36,${abFlicker})`);
  abGradR.addColorStop(0.45, `rgba(239,68,68,${abFlicker * 0.65})`);
  abGradR.addColorStop(1, "rgba(239,68,68,0)");
  ctx.fillStyle = abGradR;
  ctx.beginPath();
  ctx.moveTo(size * 0.24, size * 0.62); ctx.lineTo(size * 0.30, size * 0.62 + abLen); ctx.lineTo(size * 0.36, size * 0.62);
  ctx.closePath(); ctx.fill();

  // Nav lights: Port=red, Starboard=green
  ctx.fillStyle = "#ef4444";
  ctx.beginPath(); ctx.arc(-size * 0.90, size * 0.37, 2, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#22c55e";
  ctx.beginPath(); ctx.arc(size * 0.90, size * 0.37, 2, 0, Math.PI * 2); ctx.fill();

  // Anti-collision strobe
  if (timeMs % 900 < 110) {
    ctx.fillStyle = "#ffffff";
    ctx.beginPath(); ctx.arc(0, size * 0.86, 2.5, 0, Math.PI * 2); ctx.fill();
  }

  ctx.restore();
};

const drawHelicopterSilhouette = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rotation: number,
  color: string,
  timeMs: number
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rotation * Math.PI) / 180);

  ctx.shadowColor = "rgba(0,0,0,0.85)";
  ctx.shadowBlur = 6;

  // --- Main fuselage body (Ka-52 / Mi-28 attack helo shape) ---
  ctx.fillStyle = "#1e293b";
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.62);           // Nose tip
  ctx.bezierCurveTo(size * 0.22, -size * 0.50, size * 0.28, -size * 0.20, size * 0.26, size * 0.18);
  ctx.lineTo(size * 0.20, size * 0.45);
  ctx.lineTo(0, size * 0.50);
  ctx.lineTo(-size * 0.20, size * 0.45);
  ctx.lineTo(-size * 0.26, size * 0.18);
  ctx.bezierCurveTo(-size * 0.28, -size * 0.20, -size * 0.22, -size * 0.50, 0, -size * 0.62);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Tail boom (extends rearward)
  ctx.fillStyle = "#1e293b";
  ctx.beginPath();
  ctx.moveTo(-size * 0.08, size * 0.44);
  ctx.lineTo(-size * 0.08, size * 0.96);
  ctx.lineTo(size * 0.08, size * 0.96);
  ctx.lineTo(size * 0.08, size * 0.44);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.9;
  ctx.stroke();

  // Tail fin (horizontal)
  ctx.fillStyle = "#334155";
  ctx.beginPath();
  ctx.moveTo(-size * 0.08, size * 0.90);
  ctx.lineTo(-size * 0.38, size * 0.88);
  ctx.lineTo(-size * 0.38, size * 0.96);
  ctx.lineTo(-size * 0.08, size * 0.96);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(size * 0.08, size * 0.90);
  ctx.lineTo(size * 0.32, size * 0.88);
  ctx.lineTo(size * 0.32, size * 0.96);
  ctx.lineTo(size * 0.08, size * 0.96);
  ctx.closePath();
  ctx.fill();

  // Tail rotor (spinning)
  const tailRotorAngle = (timeMs / 8) % 360;
  ctx.save();
  ctx.translate(-size * 0.38, size * 0.92);
  ctx.rotate((tailRotorAngle * Math.PI) / 180);
  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.lineWidth = 1.4;
  for (let b = 0; b < 3; b++) {
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(0, -size * 0.20); ctx.stroke();
    ctx.rotate((120 * Math.PI) / 180);
  }
  ctx.restore();

  // Stub wings with hardpoints (weapons rails)
  ctx.fillStyle = "#334155";
  // Right stub wing
  ctx.beginPath();
  ctx.moveTo(size * 0.26, -size * 0.05);
  ctx.lineTo(size * 0.64, -size * 0.02);
  ctx.lineTo(size * 0.64, size * 0.10);
  ctx.lineTo(size * 0.26, size * 0.12);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.8;
  ctx.stroke();
  // Left stub wing
  ctx.beginPath();
  ctx.moveTo(-size * 0.26, -size * 0.05);
  ctx.lineTo(-size * 0.64, -size * 0.02);
  ctx.lineTo(-size * 0.64, size * 0.10);
  ctx.lineTo(-size * 0.26, size * 0.12);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Weapons pods on wingtips
  ctx.fillStyle = "#ef4444";
  ctx.fillRect(size * 0.60, -size * 0.01, size * 0.12, size * 0.07);
  ctx.fillRect(-size * 0.72, -size * 0.01, size * 0.12, size * 0.07);

  // Bubble cockpit / armored nose
  ctx.fillStyle = "#7dd3fc";
  ctx.beginPath();
  ctx.ellipse(0, -size * 0.42, size * 0.15, size * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.30)";
  ctx.beginPath();
  ctx.ellipse(-size * 0.04, -size * 0.48, size * 0.06, size * 0.10, 0.25, 0, Math.PI * 2);
  ctx.fill();

  // Main rotor system (top-down view: spinning disc)
  const rotorAngle = (timeMs / 14) % 360;
  ctx.save();
  ctx.translate(0, -size * 0.08);
  ctx.rotate((rotorAngle * Math.PI) / 180);
  // Rotor disc motion blur ring
  ctx.strokeStyle = "rgba(203,213,225,0.25)";
  ctx.lineWidth = size * 0.12;
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.88, 0, Math.PI * 2);
  ctx.stroke();
  // 5-blade rotor
  ctx.strokeStyle = "rgba(255,255,255,0.80)";
  ctx.lineWidth = 2;
  for (let b = 0; b < 5; b++) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -size * 0.92);
    ctx.stroke();
    ctx.rotate((72 * Math.PI) / 180);
  }
  // Rotor hub
  ctx.fillStyle = "#f59e0b";
  ctx.beginPath();
  ctx.arc(0, 0, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.restore();
};

const drawUncertaintyCone = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  heading: number,
  lengthPx: number,
  spreadAngleDeg = 24
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((heading * Math.PI) / 180);

  const halfSpread = (spreadAngleDeg * Math.PI) / 180;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.sin(halfSpread) * lengthPx, -Math.cos(halfSpread) * lengthPx);
  ctx.arc(0, 0, lengthPx, -Math.PI / 2 + halfSpread, -Math.PI / 2 - halfSpread, true);
  ctx.closePath();

  ctx.fillStyle = "rgba(239, 68, 68, 0.14)";
  ctx.fill();
  ctx.strokeStyle = "rgba(239, 68, 68, 0.45)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.stroke();
  ctx.restore();
};

const drawTacticalSelectionHalo = (
  _ctx: CanvasRenderingContext2D,
  _x: number,
  _y: number,
  _timeMs: number,
  _color = "#38bdf8"
) => {
  // Clean display: zero circles, brackets or boxes around selected targets
};

const drawSelectedLocationBeacon = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  _timeMs: number
) => {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#38bdf8";
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
};

const drawUserHomeBeacon = (
  ctx: CanvasRenderingContext2D,
  map: maplibregl.Map,
  loc: { lat: number; lon: number },
  _name: string | undefined,
  _timeMs: number,
  width: number,
  height: number
) => {
  const pt = map.project([loc.lon, loc.lat]);
  if (pt.x < -60 || pt.x > width + 60 || pt.y < -60 || pt.y > height + 60) {
    return;
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#38bdf8";
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
};

interface PillRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const doesPillOverlap = (r1: PillRect, r2: PillRect): boolean =>
  !(r1.x + r1.w < r2.x - 4 || r2.x + r2.w < r1.x - 4 || r1.y + r1.h < r2.y - 4 || r2.y + r2.h < r1.y - 4);

const drawTacticalClusterNode = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  count: number,
  color: string
) => {
  ctx.save();
  const radius = Math.min(16, 10 + Math.log2(count) * 2.2);
  ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;

  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Subtle outer radar pulse ring
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = `${color}88`;
  ctx.beginPath();
  ctx.arc(x, y, radius + 3, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "#f8fafc";
  ctx.font = "bold 9px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(count), x, y + 0.5);
  ctx.restore();
};

const drawCivilAviationCluster = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  count: number
) => {
  ctx.save();
  const radius = Math.min(15, 10 + Math.log2(count) * 1.8);
  ctx.fillStyle = "rgba(15, 23, 42, 0.75)";
  ctx.strokeStyle = "rgba(148, 163, 184, 0.5)";
  ctx.lineWidth = 1.0;

  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#94a3b8";
  ctx.font = "bold 9px 'JetBrains Mono', monospace, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`✈ ${count}`, x, y + 0.5);
  ctx.restore();
};

const drawCivilAviationMuted = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  screenHeadingDeg: number
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((screenHeadingDeg * Math.PI) / 180);
  ctx.fillStyle = "#94a3b8";
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1.0;
  ctx.globalAlpha = 0.85;
  // Crisp vector aircraft silhouette (swept wing, fuselage, stabilizers)
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.lineTo(2, -6);
  ctx.lineTo(2, -2);
  ctx.lineTo(10, 2);
  ctx.lineTo(10, 4);
  ctx.lineTo(2, 2);
  ctx.lineTo(2, 7);
  ctx.lineTo(5, 9);
  ctx.lineTo(5, 10);
  ctx.lineTo(0, 9);
  ctx.lineTo(-5, 10);
  ctx.lineTo(-5, 9);
  ctx.lineTo(-2, 7);
  ctx.lineTo(-2, 2);
  ctx.lineTo(-10, 4);
  ctx.lineTo(-10, 2);
  ctx.lineTo(-2, -2);
  ctx.lineTo(-2, -6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
};

const drawMilitaryCalloutPill = (
  ctx: CanvasRenderingContext2D,
  targetX: number,
  targetY: number,
  modelName: string,
  speedKmh: number,
  altStr: string,
  color: string,
  isThreat: boolean,
  showAlt: boolean,
  placedBoxes: PillRect[]
) => {
  ctx.save();
  const ratio = window.devicePixelRatio || 1;
  const screenW = ctx.canvas.width / ratio;
  const screenH = ctx.canvas.height / ratio;

  const text =
    speedKmh > 0 && showAlt && altStr
      ? `${modelName} · ${speedKmh} км/год · ${altStr}`
      : speedKmh > 0
      ? `${modelName} · ${speedKmh} км/год`
      : modelName;

  ctx.font = "bold 10px Inter, -apple-system, system-ui, sans-serif";
  const metrics = ctx.measureText(text);
  const pillW = Math.max(70, Math.ceil(metrics.width) + 16);
  const pillH = 18;

  // Anti-collision candidate slots prioritizing screen interior to prevent clipping
  const isRightHalf = targetX > screenW * 0.55;
  const candidates: Array<{ x: number; y: number }> = isRightHalf
    ? [
        { x: targetX - pillW - 16, y: Math.round(targetY - pillH / 2) }, // Left
        { x: targetX - pillW - 16, y: Math.round(targetY - pillH / 2 - 20) }, // Left-Up
        { x: targetX - pillW - 16, y: Math.round(targetY - pillH / 2 + 20) }, // Left-Down
        { x: Math.round(targetX - pillW / 2), y: targetY - pillH - 15 }, // Top
        { x: Math.round(targetX - pillW / 2), y: targetY + 15 }, // Bottom
        { x: targetX + 16, y: Math.round(targetY - pillH / 2) }, // Right
        { x: targetX + 16, y: Math.round(targetY - pillH / 2 - 20) }, // Right-Up
        { x: targetX + 16, y: Math.round(targetY - pillH / 2 + 20) } // Right-Down
      ]
    : [
        { x: targetX + 16, y: Math.round(targetY - pillH / 2) }, // Right
        { x: targetX + 16, y: Math.round(targetY - pillH / 2 - 20) }, // Right-Up
        { x: targetX + 16, y: Math.round(targetY - pillH / 2 + 20) }, // Right-Down
        { x: Math.round(targetX - pillW / 2), y: targetY - pillH - 15 }, // Top
        { x: Math.round(targetX - pillW / 2), y: targetY + 15 }, // Bottom
        { x: targetX - pillW - 16, y: Math.round(targetY - pillH / 2) }, // Left
        { x: targetX - pillW - 16, y: Math.round(targetY - pillH / 2 - 20) }, // Left-Up
        { x: targetX - pillW - 16, y: Math.round(targetY - pillH / 2 + 20) } // Left-Down
      ];

  let chosenX = candidates[0].x;
  let chosenY = candidates[0].y;
  let foundNonColliding = false;

  for (const cand of candidates) {
    const clampedX = Math.max(6, Math.min(screenW - pillW - 6, cand.x));
    const clampedY = Math.max(6, Math.min(screenH - pillH - 6, cand.y));
    const testRect: PillRect = { x: clampedX, y: clampedY, w: pillW, h: pillH };

    const collides = placedBoxes.some((b) => {
      // Never collide with this target's own pre-seeded icon footprint
      if (Math.abs(b.x + b.w / 2 - targetX) < 3 && Math.abs(b.y + b.h / 2 - targetY) < 3) {
        return false;
      }
      return doesPillOverlap(testRect, b);
    });
    if (!collides) {
      chosenX = clampedX;
      chosenY = clampedY;
      foundNonColliding = true;
      break;
    }
  }

  // If all candidates collide with existing pills, do not draw overlapping clutter
  if (!foundNonColliding) {
    if (placedBoxes.length > 0) {
      ctx.restore();
      return;
    }
    chosenX = Math.max(6, Math.min(screenW - pillW - 6, candidates[0].x));
    chosenY = Math.max(6, Math.min(screenH - pillH - 6, candidates[0].y));
  }

  placedBoxes.push({ x: chosenX, y: chosenY, w: pillW, h: pillH });

  const px = chosenX;
  const py = chosenY;

  // Background frosted obsidian pill with left accent bar
  ctx.fillStyle = "rgba(8, 13, 23, 0.92)";
  ctx.strokeStyle = isThreat ? `${color}88` : "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.roundRect(px, py, pillW, pillH, 5);
  ctx.fill();
  ctx.stroke();

  // Left color accent bar
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(px + 1.5, py + 3, 2.5, pillH - 6, 1.5);
  ctx.fill();

  // Subtle lead connector line from target to pill
  ctx.strokeStyle = `${color}55`;
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  if (px > targetX) {
    ctx.moveTo(targetX + 12, targetY);
    ctx.lineTo(px, py + 9);
  } else if (px + pillW < targetX) {
    ctx.moveTo(targetX - 12, targetY);
    ctx.lineTo(px + pillW, py + 9);
  } else {
    ctx.moveTo(targetX, targetY > py ? targetY - 12 : targetY + 12);
    ctx.lineTo(px + pillW / 2, py + (targetY > py ? pillH : 0));
  }
  ctx.stroke();

  // Crisp high-contrast typography
  ctx.fillStyle = "#f1f5f9";
  ctx.textBaseline = "middle";
  ctx.fillText(text, px + 9, py + 9.5);

  ctx.restore();
};


/**
 * Returns the lowest road/label overlay layer ID so weather, oblast alerts, and frontline polygons
 * ALWAYS render cleanly beneath street overlays and city/place labels across every map style.
 */
const getOverlayLabelAnchor = (map: maplibregl.Map): string | undefined => {
  const anchorOrder = [
    "ofm-boundary-admin",
    "ofm-building-outline",
    "ofm-roads-minor",
    "ofm-roads-major",
    "ofm-places-label",
    "reference-roads-layer",
    "reference-labels-layer"
  ];
  for (const id of anchorOrder) {
    if (map.getLayer(id)) return id;
  }
  const layers = map.getStyle()?.layers;
  if (Array.isArray(layers)) {
    const firstSymbol = layers.find((l) => l.type === "symbol");
    if (firstSymbol?.id) return firstSymbol.id;
  }
  return undefined;
};

const syncWeatherLayer = async (map: maplibregl.Map, visible: boolean, isLowTier = false) => {
  try {
    if (!map) return;
    if (!map.isStyleLoaded()) {
      map.once("idle", () => {
        void syncWeatherLayer(map, visible, isLowTier);
      });
      return;
    }

    if (!visible) {
      if (map.getLayer("rainviewer-radar-layer")) {
        map.setLayoutProperty("rainviewer-radar-layer", "visibility", "none");
      }
      return;
    }

    const tileUrl = await getLiveWeatherRadarTileUrl(isLowTier);
    if (!tileUrl || !map || !map.isStyleLoaded()) return;

    if (!map.getSource("rainviewer-radar")) {
      map.addSource("rainviewer-radar", {
        type: "raster",
        tiles: [tileUrl],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 6 // RainViewer serves radar tiles up to z6; MapLibre GPU-overscales smoothly above z6 with zero error tiles
      });
    }

    if (!map.getLayer("rainviewer-radar-layer")) {
      const beforeLayer =
        (map.getLayer("ukraine-oblasts-neutral-outline") ? "ukraine-oblasts-neutral-outline" : undefined) ??
        (map.getLayer("ukraine-alerts-fill") ? "ukraine-alerts-fill" : undefined) ??
        (map.getLayer("frontline-occupied-fill") ? "frontline-occupied-fill" : undefined) ??
        getOverlayLabelAnchor(map);
      map.addLayer(
        {
          id: "rainviewer-radar-layer",
          type: "raster",
          source: "rainviewer-radar",
          maxzoom: 16,
          paint: {
            "raster-opacity": 0.45,
            "raster-resampling": "linear",
            "raster-fade-duration": 200
          },
          layout: {
            visibility: "visible"
          }
        },
        beforeLayer
      );
    } else {
      map.setLayoutProperty(
        "rainviewer-radar-layer",
        "visibility",
        "visible"
      );
    }
  } catch {
    // Graceful fallback if weather radar tile fails
  }
};

const UKR_TO_ISO: Record<string, string> = {
  "дніпро": "UA-12",
  "донец": "UA-14",
  "запорі": "UA-23",
  "луган": "UA-09",
  "микола": "UA-48",
  "одес": "UA-51",
  "харків": "UA-63",
  "чернігів": "UA-74",
  "сум": "UA-59",
  "полтав": "UA-53",
  "черкас": "UA-71",
  "кіровоград": "UA-35",
  "кропивниц": "UA-35",
  "херсон": "UA-65",
  "вінниц": "UA-05",
  "житомир": "UA-18",
  "хмельниц": "UA-68",
  "рівн": "UA-56",
  "волин": "UA-07",
  "терноп": "UA-61",
  "івано-франків": "UA-26",
  "чернів": "UA-77",
  "львів": "UA-46",
  "закарпат": "UA-21",
  "крим": "UA-43",
  "севастопол": "UA-40"
};

export function mapAlertToIso(alertName: string): string | null {
  if (!alertName) return null;
  const clean = alertName.toLowerCase().replace("область", "").replace("обл.", "").trim();
  if (clean.includes("київськ")) return "UA-32";
  if (clean.includes("київ")) return "UA-30";
  for (const [k, iso] of Object.entries(UKR_TO_ISO)) {
    if (clean.includes(k)) return iso;
  }
  return null;
}

const OBLAST_ISO_CENTERS: Record<string, [number, number]> = {
  "UA-30": [30.5234, 50.4501],
  "UA-32": [30.65, 50.05],
  "UA-12": [34.85, 48.46],
  "UA-14": [37.45, 48.35],
  "UA-23": [35.45, 47.45],
  "UA-09": [38.95, 48.92],
  "UA-48": [31.98, 47.32],
  "UA-51": [30.25, 46.85],
  "UA-63": [36.45, 49.75],
  "UA-74": [31.65, 51.45],
  "UA-59": [34.25, 51.15],
  "UA-53": [34.15, 49.55],
  "UA-71": [31.85, 49.30],
  "UA-35": [32.25, 48.45],
  "UA-65": [33.55, 46.75],
  "UA-05": [28.48, 49.05],
  "UA-18": [28.65, 50.65],
  "UA-68": [26.98, 49.42],
  "UA-56": [26.45, 50.90],
  "UA-07": [25.05, 51.15],
  "UA-61": [25.60, 49.45],
  "UA-26": [24.71, 48.75],
  "UA-77": [25.93, 48.28],
  "UA-46": [24.03, 49.84],
  "UA-21": [22.95, 48.42],
  "UA-43": [34.10, 45.25],
  "UA-40": [33.52, 44.61]
};

export const syncUkraineAlerts = (
  map: maplibregl.Map,
  activeAlerts: string[] = [],
  showAlerts = true,
  isStale = false,
  missileThreatOblasts: string[] = []
) => {
  if (!map || !(map as any).style) return;

  try {
    if (!map.getSource("ukraine-oblasts")) {
      map.addSource("ukraine-oblasts", {
        type: "geojson",
        data: "/ukraine-oblasts.geojson"
      });
    }

    const beforeLayerId =
      (map.getLayer("frontline-occupied-fill") ? "frontline-occupied-fill" : undefined) ??
      (map.getLayer("frontline-glow") ? "frontline-glow" : undefined) ??
      getOverlayLabelAnchor(map);

    // 1. Neutral administrative borders across Ukraine
    if (!map.getLayer("ukraine-oblasts-neutral-outline")) {
      map.addLayer(
        {
          id: "ukraine-oblasts-neutral-outline",
          type: "line",
          source: "ukraine-oblasts",
          paint: {
            "line-color": "rgba(255, 255, 255, 0.18)",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.5, 7, 0.8, 10, 1.2],
            "line-opacity": 0.08
          }
        },
        beforeLayerId
      );
    }

    // 2. Partition active alerts into missile danger (#ff1e56) vs standard/drone alert (#f59e0b)
    const activeIsos =
      showAlerts && activeAlerts && activeAlerts.length > 0
        ? Array.from(
            new Set(activeAlerts.map(mapAlertToIso).filter((iso): iso is string => Boolean(iso)))
          )
        : [];
    const activeIsoSet = new Set(activeIsos);

    const missileIsos =
      showAlerts && missileThreatOblasts && missileThreatOblasts.length > 0
        ? Array.from(
            new Set(
              missileThreatOblasts
                .map(mapAlertToIso)
                .filter((iso): iso is string => Boolean(iso))
                .filter((iso) => activeIsoSet.has(iso))
            )
          )
        : [];
    const missileIsoSet = new Set(missileIsos);
    const standardIsos = activeIsos.filter((iso) => !missileIsoSet.has(iso));

    const alertFilter: any =
      standardIsos.length > 0
        ? ["in", ["get", "shapeISO"], ["literal", standardIsos]]
        : ["==", ["get", "shapeISO"], "___NONE___"];

    const missileFilter: any =
      missileIsos.length > 0
        ? ["in", ["get", "shapeISO"], ["literal", missileIsos]]
        : ["==", ["get", "shapeISO"], "___NONE___"];

    const standardColor = "#facc15";
    // Never downgrade active red missile danger to yellow when feed is stale; opacity signals staleness cleanly.
    const missileColor = "#ef4444";

    // 3. Standard / Drone regional alert shading (vivid yellow)
    if (!map.getLayer("ukraine-alerts-fill")) {
      map.addLayer(
        {
          id: "ukraine-alerts-fill",
          type: "fill",
          source: "ukraine-oblasts",
          layout: {
            visibility: showAlerts ? "visible" : "none"
          },
          paint: {
            "fill-color": standardColor,
            "fill-opacity": isStale ? 0.10 : 0.20
          },
          filter: alertFilter
        },
        beforeLayerId
      );
    } else {
      map.setFilter("ukraine-alerts-fill", alertFilter);
      map.setPaintProperty("ukraine-alerts-fill", "fill-color", standardColor);
      map.setPaintProperty("ukraine-alerts-fill", "fill-opacity", isStale ? 0.10 : 0.20);
      map.setLayoutProperty("ukraine-alerts-fill", "visibility", showAlerts ? "visible" : "none");
    }

    // 4. Soft ambient perimeter glow for standard / drone alerts
    if (!map.getLayer("ukraine-alerts-glow")) {
      map.addLayer(
        {
          id: "ukraine-alerts-glow",
          type: "line",
          source: "ukraine-oblasts",
          layout: {
            visibility: showAlerts ? "visible" : "none"
          },
          paint: {
            "line-color": standardColor,
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 2.2, 7, 3.2, 10, 4.4],
            "line-blur": ["interpolate", ["linear"], ["zoom"], 4, 1.8, 7, 2.5, 10, 3.5],
            "line-opacity": isStale ? 0.14 : 0.24
          },
          filter: alertFilter
        },
        beforeLayerId
      );
    } else {
      map.setFilter("ukraine-alerts-glow", alertFilter);
      map.setPaintProperty("ukraine-alerts-glow", "line-color", standardColor);
      map.setPaintProperty("ukraine-alerts-glow", "line-opacity", isStale ? 0.14 : 0.24);
      map.setLayoutProperty("ukraine-alerts-glow", "visibility", showAlerts ? "visible" : "none");
    }

    // 5. Crisp border for standard / drone alerts
    if (!map.getLayer("ukraine-alerts-border")) {
      map.addLayer(
        {
          id: "ukraine-alerts-border",
          type: "line",
          source: "ukraine-oblasts",
          layout: {
            visibility: showAlerts ? "visible" : "none"
          },
          paint: {
            "line-color": standardColor,
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.0, 7, 1.4, 10, 1.8],
            "line-opacity": isStale ? 0.38 : 0.68
          },
          filter: alertFilter
        },
        beforeLayerId
      );
    } else {
      map.setFilter("ukraine-alerts-border", alertFilter);
      map.setPaintProperty("ukraine-alerts-border", "line-color", standardColor);
      map.setPaintProperty("ukraine-alerts-border", "line-opacity", isStale ? 0.38 : 0.68);
      map.setLayoutProperty("ukraine-alerts-border", "visibility", showAlerts ? "visible" : "none");
    }

    // 6. Dedicated red polygon fill, glow, and border for regional missile danger
    if (!map.getLayer("ukraine-missile-alerts-fill")) {
      map.addLayer(
        {
          id: "ukraine-missile-alerts-fill",
          type: "fill",
          source: "ukraine-oblasts",
          layout: {
            visibility: showAlerts ? "visible" : "none"
          },
          paint: {
            "fill-color": missileColor,
            "fill-opacity": isStale ? 0.12 : 0.26
          },
          filter: missileFilter
        },
        beforeLayerId
      );
    } else {
      map.setFilter("ukraine-missile-alerts-fill", missileFilter);
      map.setPaintProperty("ukraine-missile-alerts-fill", "fill-color", missileColor);
      map.setPaintProperty("ukraine-missile-alerts-fill", "fill-opacity", isStale ? 0.12 : 0.26);
      map.setLayoutProperty("ukraine-missile-alerts-fill", "visibility", showAlerts ? "visible" : "none");
    }

    if (!map.getLayer("ukraine-missile-alerts-glow")) {
      map.addLayer(
        {
          id: "ukraine-missile-alerts-glow",
          type: "line",
          source: "ukraine-oblasts",
          layout: {
            visibility: showAlerts ? "visible" : "none"
          },
          paint: {
            "line-color": missileColor,
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 2.8, 7, 4.0, 10, 5.2],
            "line-blur": ["interpolate", ["linear"], ["zoom"], 4, 2.0, 7, 2.8, 10, 3.8],
            "line-opacity": isStale ? 0.18 : 0.34
          },
          filter: missileFilter
        },
        beforeLayerId
      );
    } else {
      map.setFilter("ukraine-missile-alerts-glow", missileFilter);
      map.setPaintProperty("ukraine-missile-alerts-glow", "line-color", missileColor);
      map.setPaintProperty("ukraine-missile-alerts-glow", "line-opacity", isStale ? 0.18 : 0.34);
      map.setLayoutProperty("ukraine-missile-alerts-glow", "visibility", showAlerts ? "visible" : "none");
    }

    if (!map.getLayer("ukraine-missile-alerts-border")) {
      map.addLayer(
        {
          id: "ukraine-missile-alerts-border",
          type: "line",
          source: "ukraine-oblasts",
          layout: {
            visibility: showAlerts ? "visible" : "none"
          },
          paint: {
            "line-color": missileColor,
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.4, 7, 1.9, 10, 2.5],
            "line-opacity": isStale ? 0.45 : 0.88
          },
          filter: missileFilter
        },
        beforeLayerId
      );
    } else {
      map.setFilter("ukraine-missile-alerts-border", missileFilter);
      map.setPaintProperty("ukraine-missile-alerts-border", "line-color", missileColor);
      map.setPaintProperty("ukraine-missile-alerts-border", "line-opacity", isStale ? 0.45 : 0.88);
      map.setLayoutProperty("ukraine-missile-alerts-border", "visibility", showAlerts ? "visible" : "none");
    }
  } catch {}
};

let cachedDeepStateFrontlineGeoJSON: any | null = (() => {
  try {
    if (typeof sessionStorage !== "undefined") {
      const raw = sessionStorage.getItem("eye-radar-frontline-v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.ts && Date.now() - parsed.ts < 15 * 60_000 && parsed.geojson?.features?.length > 0) {
          return parsed.geojson;
        }
      }
    }
  } catch {}
  return null;
})();
let deepStateFetchStarted = false;
let deepStateLastAttemptAt = 0;

const loadLiveDeepStateFrontline = (map: maplibregl.Map) => {
  const now = Date.now();
  if (deepStateFetchStarted) return;
  if (deepStateLastAttemptAt > 0 && now - deepStateLastAttemptAt < 60_000) return;
  deepStateFetchStarted = true;
  deepStateLastAttemptAt = now;
  fetchWithTimeout("/api/frontline", 6_000)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data?.ok && data.geojson?.type === "FeatureCollection" && Array.isArray(data.geojson.features) && data.geojson.features.length > 0) {
        cachedDeepStateFrontlineGeoJSON = data.geojson;
        try {
          sessionStorage.setItem("eye-radar-frontline-v1", JSON.stringify({ ts: Date.now(), geojson: data.geojson }));
        } catch {}
        try {
          const src = map.getSource("ukraine-occupied-zone") as maplibregl.GeoJSONSource | undefined;
          if (src && typeof src.setData === "function") {
            src.setData(cachedDeepStateFrontlineGeoJSON);
          }
        } catch {}
      } else {
        deepStateFetchStarted = false;
      }
    })
    .catch(() => {
      deepStateFetchStarted = false;
    });
};

const syncUkraineBorders = (map: maplibregl.Map, showFrontline = true) => {
  if (!map || !(map as any).style) return;
  try {
    // Completely remove any custom border lines drawn over real borders
    const customBorderLayers = [
      "world-borders-glow",
      "world-borders-line",
      "ukraine-real-glow",
      "ukraine-real-border"
    ];
    for (const id of customBorderLayers) {
      if (map.getLayer(id)) {
        try { map.removeLayer(id); } catch {}
      }
    }
    if (map.getSource("world-borders")) {
      try { map.removeSource("world-borders"); } catch {}
    }

    // 1. Live DeepStateMap Occupied & Gray Combat Zones (instant fallback to baseline geometry until API resolves)
    if (!map.getSource("ukraine-occupied-zone")) {
      map.addSource("ukraine-occupied-zone", {
        type: "geojson",
        data: cachedDeepStateFrontlineGeoJSON || getOccupiedZoneGeoJSON()
      });
    } else if (cachedDeepStateFrontlineGeoJSON) {
      const src = map.getSource("ukraine-occupied-zone") as maplibregl.GeoJSONSource;
      src.setData(cachedDeepStateFrontlineGeoJSON);
    }
    loadLiveDeepStateFrontline(map);

    const frontlineBeforeLayerId = getOverlayLabelAnchor(map);

    if (!map.getLayer("frontline-occupied-fill")) {
      map.addLayer(
        {
          id: "frontline-occupied-fill",
          type: "fill",
          source: "ukraine-occupied-zone",
          paint: {
            "fill-color": [
              "match",
              ["get", "zone"],
              "contested",
              "#94a3b8",
              "cadlr_crimea",
              "#881337",
              "#7f1d1d"
            ],
            "fill-opacity": [
              "match",
              ["get", "zone"],
              "contested",
              0.16,
              0.16
            ]
          }
        },
        frontlineBeforeLayerId
      );
    }

    if (!map.getLayer("frontline-occupied-outline")) {
      map.addLayer(
        {
          id: "frontline-occupied-outline",
          type: "line",
          source: "ukraine-occupied-zone",
          paint: {
            "line-color": [
              "match",
              ["get", "zone"],
              "contested",
              "#cbd5e1",
              "#f43f5e"
            ],
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.9, 8, 1.5, 12, 2.2],
            "line-opacity": 0.65
          }
        },
        frontlineBeforeLayerId
      );
    }

    // 2. Tactical Line of Contact / Frontline (ЛБЗ) — clearly visible combat boundary
    if (!map.getSource("ukraine-frontline")) {
      map.addSource("ukraine-frontline", {
        type: "geojson",
        data: getFrontlineGeoJSON()
      });
    }

    if (!map.getLayer("frontline-glow")) {
      map.addLayer(
        {
          id: "frontline-glow",
          type: "line",
          source: "ukraine-frontline",
          paint: {
            "line-color": "#e11d48",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 3.2, 8, 5.2, 12, 7.5],
            "line-blur": ["interpolate", ["linear"], ["zoom"], 4, 2.2, 8, 3.2, 12, 4.5],
            "line-opacity": 0.28
          }
        },
        frontlineBeforeLayerId
      );
    }

    if (!map.getLayer("frontline-dash")) {
      map.addLayer(
        {
          id: "frontline-dash",
          type: "line",
          source: "ukraine-frontline",
          paint: {
            "line-color": "#f43f5e",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.4, 8, 2.2, 12, 3.0],
            "line-dasharray": [3, 2],
            "line-opacity": 0.82
          }
        },
        frontlineBeforeLayerId
      );
    }

    // Synchronize frontline & occupied zone visibility
    const frontlineVis = showFrontline ? "visible" : "none";
    for (const id of ["frontline-occupied-fill", "frontline-occupied-outline", "frontline-glow", "frontline-dash"]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", frontlineVis);
      }
    }
    if (map.getLayer("frontline-core")) {
      try { map.removeLayer("frontline-core"); } catch {}
    }
  } catch {
    // Graceful fallback if borders already present or WebGL busy
  }
};

const drawTacticalImpactMarker = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  isImpact: boolean,
  label: string,
  now: number,
  opacity = 1.0,
  showLabel = false,
  isSelected = false
) => {
  ctx.save();
  ctx.globalAlpha = Math.max(0.18, Math.min(1.0, opacity));
  const radius = isImpact ? 11 : 10;

  // 1. Tactical selection reticle
  if (isSelected) {
    const pulse = 0.5 + 0.5 * Math.sin(now / 220);
    ctx.strokeStyle = isImpact ? "rgba(239, 68, 68, 0.95)" : "rgba(56, 189, 248, 0.95)";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(x, y, radius + 4 + pulse * 2.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 2. Core tactical badge
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = isImpact ? "rgba(220, 38, 38, 0.95)" : "rgba(14, 116, 144, 0.95)";
  ctx.fill();
  ctx.strokeStyle = isImpact ? "#fca5a5" : "#bae6fd";
  ctx.lineWidth = isSelected ? 2.0 : 1.4;
  ctx.stroke();

  // 3. Central text symbol (impact warning only — air-defense positions are never rendered)
  if (!isImpact) {
    ctx.restore();
    return;
  }
  ctx.font = "bold 8.5px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  ctx.fillText("!", x, y + 0.5);

  // 4. Tactical label pill (clean background, shown only when showLabel is true)
  if (showLabel) {
    const cleanLabel = label.replace(/[💥🛡️]/gu, "").trim();
    ctx.font = "bold 9px Inter, -apple-system, system-ui, sans-serif";
    const textW = ctx.measureText(cleanLabel).width;
    const pillW = textW + 12;
    const pillH = 16;
    const pillX = x - pillW / 2;
    const pillY = y + radius + 4;

    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.strokeStyle = isImpact ? "rgba(239, 68, 68, 0.7)" : "rgba(56, 189, 248, 0.7)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 3);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = isImpact ? "#fecaca" : "#e0f2fe";
    ctx.fillText(cleanLabel, x, pillY + pillH / 2 + 0.5);
  }

  ctx.restore();
};

const drawSatelliteReconLayer = (
  _ctx: CanvasRenderingContext2D,
  _map: maplibregl.Map,
  _satellites: SatelliteTrack[],
  _now: number,
  _width: number,
  _height: number
) => {
  // Synthetic orbital ephemeris rendering is disabled: only measured thermal/EO observations are allowed.
};

const TARGET_COLORS: Record<string, string> = {
  uav: "#ef4444",
  munition: "#f97316",
  bomb: "#ef4444",
  fpv: "#d946ef",
  aircraft: "#38bdf8",
  helicopter: "#10b981",
  unknown: "#facc15"
};

interface PerimeterItem {
  id: string;
  type: string;
  edgeX: number;
  edgeY: number;
  angleRad: number;
  color: string;
  distKm: number;
  shortName: string;
  speedKmh: number;
}

const drawTacticalPerimeterIndicator = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angleRad: number,
  color: string,
  distKm: number,
  shortName: string
) => {
  ctx.save();
  ctx.translate(x, y);

  // 1. Directional tactical pointer
  ctx.rotate(angleRad);
  ctx.beginPath();
  ctx.moveTo(8, 0);
  ctx.lineTo(-6, -5);
  ctx.lineTo(-3, 0);
  ctx.lineTo(-6, 5);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 2. Compact distance badge (upright)
  ctx.rotate(-angleRad);
  ctx.font = "bold 9px Inter, system-ui, sans-serif";
  const label = `${distKm}км`;
  const tw = ctx.measureText(label).width;
  ctx.fillStyle = "rgba(11, 18, 32, 0.85)";
  ctx.fillRect(-tw / 2 - 3, 7, tw + 6, 12);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(-tw / 2 - 3, 7, tw + 6, 12);
  ctx.fillStyle = "#f8fafc";
  ctx.fillText(label, -tw / 2, 16);

  ctx.restore();
};

const drawSingleFirmsDot = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  isSelected: boolean
) => {
  ctx.save();
  ctx.fillStyle = isSelected ? "rgba(249, 115, 22, 0.42)" : "rgba(249, 115, 22, 0.24)";
  ctx.beginPath();
  ctx.arc(x, y, isSelected ? 10 : 6.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f97316";
  ctx.beginPath();
  ctx.arc(x, y, isSelected ? 4.5 : 3.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#ffedd5";
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.restore();
};

const drawFirmsHotspots = (
  ctx: CanvasRenderingContext2D,
  map: maplibregl.Map,
  events: ClientUncertaintyEvent[],
  _now: number,
  width: number,
  height: number,
  selectedId?: string | null
) => {
  if (!events || events.length === 0) return;

  const zoom = map.getZoom();
  const shouldCluster = zoom < 6.8;

  const visible: Array<{ ev: ClientUncertaintyEvent; pt: { x: number; y: number } }> = [];
  for (const ev of events) {
    const pt = map.project([ev.lon, ev.lat]);
    if (pt.x >= -20 && pt.x <= width + 20 && pt.y >= -20 && pt.y <= height + 20) {
      visible.push({ ev, pt });
    }
  }

  if (visible.length === 0) return;

  if (shouldCluster && visible.length > 20) {
    const gridSize = 32;
    const grid: Record<string, { x: number; y: number; count: number; first: ClientUncertaintyEvent }> = {};
    for (const item of visible) {
      const gx = Math.floor(item.pt.x / gridSize);
      const gy = Math.floor(item.pt.y / gridSize);
      const key = `${gx}:${gy}`;
      if (!grid[key]) {
        grid[key] = { x: item.pt.x, y: item.pt.y, count: 1, first: item.ev };
      } else {
        grid[key].x = (grid[key].x * grid[key].count + item.pt.x) / (grid[key].count + 1);
        grid[key].y = (grid[key].y * grid[key].count + item.pt.y) / (grid[key].count + 1);
        grid[key].count++;
      }
    }
    for (const cell of Object.values(grid)) {
      if (cell.count > 1) {
        drawTacticalClusterNode(ctx, cell.x, cell.y, cell.count, "#f97316");
      } else {
        const isSel = cell.first.id === selectedId;
        drawSingleFirmsDot(ctx, cell.x, cell.y, isSel);
        if (isSel) {
          drawTextWithOutline(ctx, "🔥 NASA FIRMS", cell.x + 8, cell.y + 4, "#fed7aa");
        }
      }
    }
  } else {
    for (const item of visible) {
      const isSel = item.ev.id === selectedId;
      drawSingleFirmsDot(ctx, item.pt.x, item.pt.y, isSel);
      if (isSel) {
        drawTextWithOutline(ctx, `🔥 FIRMS (${(item.ev.confidence * 100).toFixed(0)}%)`, item.pt.x + 8, item.pt.y + 4, "#fed7aa");
      }
    }
  }
};

const drawUncertaintyEvents = (
  ctx: CanvasRenderingContext2D,
  map: maplibregl.Map,
  events: ClientUncertaintyEvent[],
  now: number,
  width: number,
  height: number,
  selectedId?: string | null
) => {
  if (!events || events.length === 0) return;

  const pulse = 0.5 + 0.5 * Math.sin(now / 700);

  for (const ev of events) {
    const pt = map.project([ev.lon, ev.lat]);
    const offsetPt = map.project([ev.lon, ev.lat + (ev.uncertaintyRadius / 111139)]);
    const radiusPx = Math.max(16, Math.abs(offsetPt.y - pt.y));

    if (
      pt.x < -radiusPx ||
      pt.x > width + radiusPx ||
      pt.y < -radiusPx ||
      pt.y > height + radiusPx
    ) {
      continue;
    }

    ctx.save();
    const strokeColor = ev.sourceFamily === "acoustic" ? "rgba(250, 204, 21, 0.75)" : "rgba(56, 189, 248, 0.75)";
    const fillColor = ev.sourceFamily === "acoustic" ? "rgba(250, 204, 21, 0.06)" : "rgba(56, 189, 248, 0.06)";

    // Outer dashed ring
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, radiusPx, 0, Math.PI * 2);
    ctx.fillStyle = fillColor;
    ctx.fill();

    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = strokeColor;
    ctx.stroke();

    // Inner pulsed wave
    const innerRadius = radiusPx * (0.25 + 0.5 * pulse);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, innerRadius, 0, Math.PI * 2);
    ctx.setLineDash([2, 4]);
    ctx.strokeStyle = strokeColor.replace(/[\d.]+\)$/, `${0.2 + 0.25 * pulse})`);
    ctx.stroke();

    // Center cross
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(pt.x - 4, pt.y); ctx.lineTo(pt.x + 4, pt.y);
    ctx.moveTo(pt.x, pt.y - 4); ctx.lineTo(pt.x, pt.y + 4);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Details strictly on selection: NO permanent label pills!
    if (ev.id === selectedId) {
      const kmLabel = (ev.uncertaintyRadius / 1000).toFixed(ev.uncertaintyRadius >= 10000 ? 0 : 1);
      const text = `${ev.label || "🎯 АКУСТИЧНИЙ СЕКТОР"} (±${kmLabel} км)`;
      drawTextWithOutline(ctx, text, pt.x - 20, pt.y - radiusPx - 6, "#facc15");
    }

    ctx.restore();
  }
};

export const MapView = memo(({
  packets,
  mapStyleUrl,
  pmtilesUrl,
  preferLocalPmtiles = false,
  location,
  confirmedLocation,
  filters,
  visionMode = "satellite",
  solarMode = "auto",
  selectedTarget,
  selectedLocation,
  isPickingLocation,
  showDayNight = true,
  showWeather = false,
  showSatellites = false,
  showFrontline = true,
  showFirms = false,
  showAviation = true,
  showAlerts = false,
  showUncertainty = false,
  followingTargetId,
  onStopFollow,
  onMapReady,
  onSelectTarget,
  onSelectLocation,
  onPickLocation,
  impacts = [],
  selectedImpact,
  onSelectImpact,
  timelineOffsetSec = 0,
  performanceTier = "NORMAL",
  activeAlerts = [],
  missileThreatOblasts = [],
  alertStatus = "fresh"
}: MapViewProps) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef<Map | null>(null);
  const centeredRef = useRef(false);

  // Stable references to eliminate component re-render teardowns
  const packetsRef = useRef(packets);
  packetsRef.current = packets;

  const activeAlertsRef = useRef(activeAlerts);
  activeAlertsRef.current = activeAlerts;

  const missileThreatOblastsRef = useRef(missileThreatOblasts);
  missileThreatOblastsRef.current = missileThreatOblasts;

  const alertStatusRef = useRef(alertStatus);
  alertStatusRef.current = alertStatus;

  useEffect(() => {
    renderRef.current?.();
  }, [packets]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && (map as any).style) {
      syncUkraineAlerts(
        map,
        activeAlerts,
        showAlerts === true,
        alertStatus !== "fresh",
        missileThreatOblasts
      );
    }
    syncRenderRef.current?.() ?? renderRef.current?.();
  }, [activeAlerts, missileThreatOblasts, showAlerts, alertStatus]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && (map as any).style) {
      syncUkraineBorders(map, showFrontline !== false);
    }
    syncRenderRef.current?.() ?? renderRef.current?.();
  }, [showFrontline]);

  const timelineOffsetRef = useRef(timelineOffsetSec);
  timelineOffsetRef.current = timelineOffsetSec;

  const performanceTierRef = useRef(performanceTier);
  performanceTierRef.current = performanceTier;

  const lastFrameTimeRef = useRef(0);
  const renderedPerimeterRef = useRef<Array<{ id: string; lat: number; lon: number; edgeX: number; edgeY: number; packet: TrackPacket }>>([]);

  const impactsRef = useRef(impacts);
  impactsRef.current = impacts;

  const onSelectImpactRef = useRef(onSelectImpact);
  onSelectImpactRef.current = onSelectImpact;

  const selectedImpactRef = useRef(selectedImpact);
  selectedImpactRef.current = selectedImpact;

  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const locationRef = useRef(location);
  locationRef.current = location;

  const confirmedLocationRef = useRef(confirmedLocation);
  confirmedLocationRef.current = confirmedLocation;

  const selectedTargetRef = useRef(selectedTarget);
  selectedTargetRef.current = selectedTarget;

  const selectedLocationRef = useRef(selectedLocation);
  selectedLocationRef.current = selectedLocation;

  const onSelectLocationRef = useRef(onSelectLocation);
  onSelectLocationRef.current = onSelectLocation;

  const followingTargetIdRef = useRef(followingTargetId);
  followingTargetIdRef.current = followingTargetId;

  const onStopFollowRef = useRef(onStopFollow);
  onStopFollowRef.current = onStopFollow;

  const isPickingLocationRef = useRef(isPickingLocation);
  isPickingLocationRef.current = isPickingLocation;

  const showDayNightRef = useRef(showDayNight);
  showDayNightRef.current = showDayNight;

  const solarModeRef = useRef<SolarMode>(solarMode);
  solarModeRef.current = solarMode;

  const visionModeRef = useRef<VisionMode>(visionMode);
  visionModeRef.current = visionMode;

  const showWeatherRef = useRef(showWeather);
  showWeatherRef.current = showWeather;

  const showSatellitesRef = useRef(showSatellites);
  showSatellitesRef.current = showSatellites;

  const showFrontlineRef = useRef(showFrontline);
  showFrontlineRef.current = showFrontline;

  const showFirmsRef = useRef(showFirms);
  showFirmsRef.current = showFirms;

  const showAviationRef = useRef(showAviation);
  showAviationRef.current = showAviation;

  const showAlertsRef = useRef(showAlerts);
  showAlertsRef.current = showAlerts;

  const showUncertaintyRef = useRef(showUncertainty);
  showUncertaintyRef.current = showUncertainty;

  const onSelectTargetRef = useRef(onSelectTarget);
  onSelectTargetRef.current = onSelectTarget;

  const onPickLocationRef = useRef(onPickLocation);
  onPickLocationRef.current = onPickLocation;

  const onMapReadyRef = useRef(onMapReady);
  onMapReadyRef.current = onMapReady;

  const currentStyleKeyRef = useRef<string | null>(null);
  const styleFallbackCountRef = useRef<number>(0);
  const lastAppliedBrightnessRef = useRef<number>(-1);
  const lastBrightnessCheckRef = useRef<number>(0);
  const cachedRingsGeoRef = useRef<Array<{ radiusM: number; pts: Array<[number, number]> }>>([]);
  const lastLocRingRef = useRef<{ lat: number; lon: number } | null>(null);
  const cachedSatellitesRef = useRef<SatelliteTrack[]>([]);
  const lastSatCalcRef = useRef<number>(0);
  const renderRef = useRef<(() => void) | null>(null);
  const syncRenderRef = useRef<(() => void) | null>(null);
  const targetInterpRef = useRef<Record<string, { lat: number; lon: number; heading: number; speed: number; lastTime: number }>>({});
  const lastInterpPruneRef = useRef<number>(0);

  // Safe canvas resizer: ONLY updates dimensions if they have changed, matched 1:1 to MapLibre WebGL DPR
  const resizeCanvasSafe = () => {
    const canvas = canvasRef.current;
    const container = mapContainerRef.current;
    if (!canvas || !container) return;

    const ratio = computeAdaptiveMapConfig(performanceTierRef.current || "NORMAL").pixelRatio;
    const mapCanvas = mapRef.current?.getCanvas();
    const w = mapCanvas?.clientWidth || container.clientWidth;
    const h = mapCanvas?.clientHeight || container.clientHeight;
    if (w <= 0 || h <= 0) return;

    const targetW = Math.round(w * ratio);
    const targetH = Math.round(h * ratio);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
  };

  // 1. Initialize MapLibre instance ONCE on mount with PMTiles v3 protocol
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) {
      return;
    }

    ensurePmtilesProtocol(maplibregl);
    ensureEsriHdProtocol(maplibregl);

    const resolvedInitial = resolveMapStyle({
      visionMode,
      performanceTier,
      mapStyleUrl,
      pmtilesUrl,
      preferLocalPmtiles
    });
    currentStyleKeyRef.current = resolvedInitial.styleKey;

    const isMobile = typeof window !== "undefined" && window.innerWidth < 600;
    // Operational Theater Viewport: Frame 100% of Ukraine (Lviv to Kharkiv, Dnipro, Zaporizhzhia, Donetsk & Crimea)
    const initialCenter: [number, number] = isMobile ? [31.3, 48.55] : [31.2, 48.8];
    const initialZoom = isMobile ? 4.15 : 5.3;

    const adaptiveCfg = computeAdaptiveMapConfig(performanceTier);
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: resolvedInitial.style,
      center: initialCenter,
      zoom: initialZoom,
      minZoom: 1.5,
      maxZoom: 19.0,
      pitch: 0, // Direct orthographic 2D top-down view (zero parallax perspective drift!)
      bearing: 0,
      maxPitch: 0,
      minPitch: 0,
      dragRotate: false,
      touchPitch: false,
      pitchWithRotate: false,
      antialias: adaptiveCfg.antialias,
      pixelRatio: adaptiveCfg.pixelRatio,
      attributionControl: false,
      fadeDuration: adaptiveCfg.fadeDuration,
      refreshExpiredTiles: false,
      maxTileCacheSize: adaptiveCfg.maxTileCacheSize
    });

    mapRef.current = map;
    (window as any).__eyeRadarMap = map;
    onMapReadyRef.current?.(map);

    // Hardware transform synchronization: attach overlay canvas inside MapLibre's canvas container
    // This guarantees that during pinch-to-zoom, the canvas transforms in hardware sync with the map!
    const canvas = canvasRef.current;
    const canvasContainer = map.getCanvasContainer();
    if (canvas && canvasContainer && canvas.parentElement !== canvasContainer) {
      canvasContainer.appendChild(canvas);
      canvas.style.position = "absolute";
      canvas.style.top = "0";
      canvas.style.left = "0";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.pointerEvents = "none";
      canvas.style.zIndex = "2";
    }

    const handleMapClick = (e: maplibregl.MapMouseEvent) => {
      const clickX = e.point.x;
      const clickY = e.point.y;

      // 1. Only hit-test the currently inspected impact marker (impacts are never drawn unrequested on the live radar)
      if (selectedImpactRef.current && selectedImpactRef.current.type === "impact") {
        const imp = selectedImpactRef.current;
        const pt = map.project([imp.lon, imp.lat]);
        if (Math.hypot(pt.x - clickX, pt.y - clickY) < 26) {
          onSelectImpactRef.current?.(imp);
          return;
        }
      }

      // 2. Hit-test the exact live/replay rendered airborne targets (syncs with trackStore & active filters)
      const hitCandidates =
        (timelineOffsetRef.current || 0) === 0 && trackStore.hasSyncedOnce()
          ? trackStore.getAllTracks()
          : packetsRef.current;
      const activeFilters = filtersRef.current;
      let closestTarget: TrackPacket | null = null;
      const curZoomForHit = map.getZoom();
      const approxScale = Math.max(8, Math.min(32, 7.2 + Math.pow(Math.max(0, curZoomForHit - 3.0), 1.28) * 1.05));
      let minTargetDist = Math.max(20, Math.min(38, approxScale * 1.9)); // accurate tap on compact zoomed-out targets
      for (const p of hitCandidates) {
        if (!isConfirmedAirTargetPacket(p)) continue;
        const [id, type, lat, lon] = p;
        const isCivil = isCivilAviation(p);
        if (isCivil && showAviationRef.current === false) continue;
        if (activeFilters) {
          if (type === "uav" && !activeFilters.uav) continue;
          if (type === "munition" && !activeFilters.munition) continue;
          if (type === "bomb" && activeFilters.bomb === false) continue;
          if (type === "fpv" && activeFilters.fpv === false) continue;
          if (type === "helicopter" && activeFilters.helicopter === false) continue;
        }
        const interp = targetInterpRef.current[id];
        const checkLat = interp ? interp.lat : lat;
        const checkLon = interp ? interp.lon : lon;
        const pt = map.project([checkLon, checkLat]);
        const dist = Math.hypot(pt.x - clickX, pt.y - clickY);
        if (dist < minTargetDist) {
          minTargetDist = dist;
          closestTarget = p;
        }
      }
      if (closestTarget) {
        onSelectTargetRef.current?.(closestTarget);
        return;
      }

      // 2.5 Check if user tapped an off-screen tactical perimeter indicator on the screen edge -> jump smoothly to target!
      if (renderedPerimeterRef.current.length > 0) {
        let bestPerim: { lat: number; lon: number; packet: TrackPacket } | null = null;
        let minPerimDist = 28;
        for (const p of renderedPerimeterRef.current) {
          const dist = Math.hypot(p.edgeX - clickX, p.edgeY - clickY);
          if (dist < minPerimDist) {
            minPerimDist = dist;
            bestPerim = p;
          }
        }
        if (bestPerim) {
          map.flyTo({
            center: [bestPerim.lon, bestPerim.lat],
            zoom: Math.max(map.getZoom(), 9.0),
            duration: 900
          });
          onSelectTargetRef.current?.(bestPerim.packet);
          return;
        }
      }

      // 3. Check if a FIRMS thermal hotspot was clicked (only when FIRMS layer is active)
      if (showFirmsRef.current) {
        const firms = trackStore.getFirmsEvents();
        let closestFirms: ClientUncertaintyEvent | null = null;
        let minFirmsDist = 26;
        for (const f of firms) {
          const pt = map.project([f.lon, f.lat]);
          const dist = Math.hypot(pt.x - clickX, pt.y - clickY);
          if (dist < minFirmsDist) {
            minFirmsDist = dist;
            closestFirms = f;
          }
        }
        if (closestFirms) {
          const firmsId = closestFirms.id.startsWith("firms-") ? closestFirms.id : `firms-${closestFirms.id}`;
          const firmsPacket: TrackPacket = [
            firmsId,
            "thermal" as any,
            closestFirms.lat,
            closestFirms.lon,
            -1,
            0,
            closestFirms.timestamp,
            closestFirms.confidence,
            closestFirms.uncertaintyRadius || 375,
            "low" as any,
            undefined,
            closestFirms.label || "Теплова аномалія NASA FIRMS (VIIRS)",
            "NASA FIRMS VIIRS"
          ];
          onSelectTargetRef.current?.(firmsPacket);
          return;
        }
      }

      if (isPickingLocationRef.current) {
        onPickLocationRef.current?.(e.lngLat.lat, e.lngLat.lng);
        return;
      }

      // Clicking empty map clears target selection cleanly without dropping extra dots
      onSelectTargetRef.current?.(null as any);
    };

    const isCoarsePointer =
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
    const handleMouseMove = (e: maplibregl.MapMouseEvent) => {
      if (isCoarsePointer) return;
      const clickX = e.point.x;
      const clickY = e.point.y;
      let isHover = false;
      const hoverCandidates =
        (timelineOffsetRef.current || 0) === 0 && trackStore.hasSyncedOnce()
          ? trackStore.getAllTracks()
          : packetsRef.current;
      for (const p of hoverCandidates) {
        const [id, , lat, lon] = p;
        const interp = targetInterpRef.current[id];
        const pt = map.project([interp ? interp.lon : lon, interp ? interp.lat : lat]);
        if (Math.hypot(pt.x - clickX, pt.y - clickY) < 24) {
          isHover = true;
          break;
        }
      }
      if (!isHover && impactsRef.current) {
        for (const imp of impactsRef.current) {
          const pt = map.project([imp.lon, imp.lat]);
          if (Math.hypot(pt.x - clickX, pt.y - clickY) < 22) {
            isHover = true;
            break;
          }
        }
      }
      map.getCanvas().style.cursor = isHover ? "pointer" : "";
    };

    let lastViewportW = 0;
    let lastViewportH = 0;
    const handleWindowResize = () => {
      const cont = mapContainerRef.current;
      const cw = cont?.clientWidth || 0;
      const ch = cont?.clientHeight || 0;
      if (cw <= 0 || ch <= 0) return;
      if (cw === lastViewportW && ch === lastViewportH) return;
      lastViewportW = cw;
      lastViewportH = ch;
      map.resize();
      resizeCanvasSafe();
      if (syncRenderRef.current) syncRenderRef.current();
      else if (renderRef.current) renderRef.current();
    };

    window.addEventListener("resize", handleWindowResize);
    window.Telegram?.WebApp?.onEvent?.("viewportChanged", handleWindowResize);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && mapContainerRef.current) {
      resizeObserver = new ResizeObserver(() => {
        handleWindowResize();
      });
      resizeObserver.observe(mapContainerRef.current);
    }
    const initResizeTimer = window.setTimeout(handleWindowResize, 220);
    const initResizeRaf = window.requestAnimationFrame(handleWindowResize);

    const triggerInstantRedraw = () => {
      if (syncRenderRef.current) {
        syncRenderRef.current();
      } else if (renderRef.current) {
        renderRef.current();
      }
    };

    const applySolarLightingToMap = (m: Map): number => {
      const satLayer = m.getLayer("satellite-tiles-layer")
        ? "satellite-tiles-layer"
        : m.getLayer("esri-satellite-layer")
        ? "esri-satellite-layer"
        : null;
      const enabled = showDayNightRef.current !== false && visionModeRef.current === "satellite";
      const center = m.getCenter();
      const effectiveDate = new Date(Date.now() - (timelineOffsetRef.current || 0) * 1000);
      const lighting = enabled
        ? computeSolarMapLighting(center.lat, center.lng, solarModeRef.current || "auto", effectiveDate)
        : {
            rasterBrightnessMax: 1.0,
            rasterSaturation: 0.04,
            rasterContrast: 0.12
          };
      if (satLayer) {
        lastAppliedBrightnessRef.current = lighting.rasterBrightnessMax;
        try {
          m.setPaintProperty(satLayer, "raster-brightness-max", lighting.rasterBrightnessMax);
          m.setPaintProperty(satLayer, "raster-saturation", lighting.rasterSaturation);
          m.setPaintProperty(satLayer, "raster-contrast", lighting.rasterContrast);
        } catch {}
      }
      return lighting.rasterBrightnessMax;
    };

    const applyImmediateSolarLighting = (m: Map) => {
      applySolarLightingToMap(m);
      // Normalize name-based symbol layers on external vector styles to prefer Ukrainian names
      // without clobbering numeric/code layers like OSM house numbers (`ofm-housenumber-labels`) or road shields!
      try {
        const styleLayers = m.getStyle()?.layers;
        if (Array.isArray(styleLayers)) {
          for (const lyr of styleLayers) {
            const tf = (lyr.layout as any)?.["text-field"];
            if (lyr.type !== "symbol" || !tf) continue;
            const tfStr = typeof tf === "string" ? tf : JSON.stringify(tf);
            if (!lyr.id.startsWith("ofm-")) {
              try {
                m.setPaintProperty(lyr.id, "text-opacity", [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  15.8,
                  1.0,
                  16.8,
                  0.0
                ]);
              } catch {}
            }
            if (
              lyr.id.includes("housenumber") ||
              lyr.id.includes("shield") ||
              tfStr.includes("housenumber") ||
              tfStr.includes('"ref"') ||
              tfStr.includes('"ele"')
            ) {
              continue;
            }
            if (tfStr.includes("name")) {
              m.setLayoutProperty(lyr.id, "text-field", [
                "coalesce",
                ["get", "name:uk"],
                ["get", "name:latin"],
                ["get", "name"]
              ]);
            }
          }
        }
      } catch {}
    };

    map.on("load", () => {
      resizeCanvasSafe();
      applyImmediateSolarLighting(map);
      if (showWeatherRef.current === true) {
        void syncWeatherLayer(map, true, performanceTierRef.current === "LOW");
      }
      syncUkraineBorders(map, showFrontlineRef.current !== false);
      syncUkraineAlerts(
        map,
        activeAlertsRef.current,
        showAlertsRef.current === true,
        alertStatusRef.current !== "fresh",
        missileThreatOblastsRef.current
      );
      const scaleControl = new maplibregl.ScaleControl({ maxWidth: 110, unit: "metric" });
      map.addControl(scaleControl, "bottom-right");
      triggerInstantRedraw();
    });
    map.on("style.load", () => {
      // Ensure ALL vector styles (including tactical OpenFreeMap & local PMTiles) hide map labels at maximum zoom
      try {
        const layers = map.getStyle()?.layers || [];
        for (const lyr of layers) {
          if (lyr.type === "symbol" && !lyr.id.startsWith("ofm-") && lyr.layout && "text-field" in lyr.layout) {
            map.setPaintProperty(lyr.id, "text-opacity", [
              "interpolate",
              ["linear"],
              ["zoom"],
              15.5,
              1.0,
              16.8,
              0.0
            ]);
          }
        }
      } catch {}
      applyImmediateSolarLighting(map);
      syncUkraineBorders(map, showFrontlineRef.current !== false);
      syncUkraineAlerts(
        map,
        activeAlertsRef.current,
        showAlertsRef.current === true,
        alertStatusRef.current !== "fresh",
        missileThreatOblastsRef.current
      );
      if (showWeatherRef.current === true) {
        void syncWeatherLayer(map, true, performanceTierRef.current === "LOW");
      }
      triggerInstantRedraw();
    });
    map.on("idle", () => {
      if (!map.getLayer("frontline-dash") || !map.getLayer("frontline-occupied-fill")) {
        syncUkraineBorders(map, showFrontlineRef.current !== false);
      }
      syncUkraineAlerts(
        map,
        activeAlertsRef.current,
        showAlertsRef.current === true,
        alertStatusRef.current !== "fresh",
        missileThreatOblastsRef.current
      );
    });
    map.on("resize", () => {
      resizeCanvasSafe();
      triggerInstantRedraw();
    });
    let styleErrorStreak = 0;
    map.on("style.load", () => {
      styleErrorStreak = 0;
    });
    map.on("error", (ev: any) => {
      const msg = String(ev?.error?.message || "");
      const isStyleFailure =
        !ev?.sourceId ||
        msg.includes("Failed to fetch") ||
        msg.includes("AJAXError") ||
        msg.includes("styles/dark");
      if (
        isStyleFailure &&
        currentStyleKeyRef.current &&
        !currentStyleKeyRef.current.startsWith("pmtiles-local") &&
        styleFallbackCountRef.current < 1
      ) {
        styleErrorStreak += 1;
        const offline = typeof navigator !== "undefined" && navigator.onLine === false;
        if (!offline && styleErrorStreak < 2) return;
        styleFallbackCountRef.current += 1;
        const fallback = resolveMapStyle({
          visionMode: "tactical",
          performanceTier: performanceTierRef.current || "NORMAL",
          preferLocalPmtiles: true
        });
        currentStyleKeyRef.current = fallback.styleKey;
        try {
          map.setStyle(fallback.style);
        } catch {}
      }
    });
    map.on("move", triggerInstantRedraw);
    map.on("zoom", triggerInstantRedraw);
    map.on("rotate", triggerInstantRedraw);
    map.on("pitch", triggerInstantRedraw);
    map.on("render", triggerInstantRedraw);
    map.on("click", handleMapClick);
    map.on("mousemove", handleMouseMove);

    // Initial resize right away
    resizeCanvasSafe();

    return () => {
      window.clearTimeout(initResizeTimer);
      window.cancelAnimationFrame(initResizeRaf);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", handleWindowResize);
      window.Telegram?.WebApp?.offEvent?.("viewportChanged", handleWindowResize);
      map.off("click", handleMapClick);
      map.off("mousemove", handleMouseMove);
      map.off("move", triggerInstantRedraw);
      map.off("zoom", triggerInstantRedraw);
      map.off("rotate", triggerInstantRedraw);
      map.off("pitch", triggerInstantRedraw);
      map.off("render", triggerInstantRedraw);
      if (canvas && canvasContainer && canvas.parentElement === canvasContainer) {
        canvasContainer.removeChild(canvas);
      }
      map.remove();
      mapRef.current = null;
      delete (window as any).__eyeRadarMap;
    };
  }, []);

  // 2. Switch base map style & adaptive DPR cleanly via Protomaps/PMTiles + Esri/OpenFreeMap GPU Vector resolver
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const adaptive = computeAdaptiveMapConfig(performanceTier);
    if (typeof (map as any).setPixelRatio === "function") {
      try {
        (map as any).setPixelRatio(adaptive.pixelRatio);
      } catch {}
    }
    const resolved = resolveMapStyle({
      visionMode,
      performanceTier,
      mapStyleUrl,
      pmtilesUrl,
      preferLocalPmtiles
    });
    if (currentStyleKeyRef.current !== resolved.styleKey) {
      currentStyleKeyRef.current = resolved.styleKey;
      const syncAllOverlays = () => {
        const satLayer = map.getLayer("satellite-tiles-layer")
          ? "satellite-tiles-layer"
          : map.getLayer("esri-satellite-layer")
          ? "esri-satellite-layer"
          : null;
        if (satLayer) {
          const enabled = showDayNightRef.current !== false && visionModeRef.current === "satellite";
          const center = map.getCenter();
          const effectiveDate = new Date(Date.now() - (timelineOffsetRef.current || 0) * 1000);
          const lighting = enabled
            ? computeSolarMapLighting(center.lat, center.lng, solarModeRef.current || "auto", effectiveDate)
            : { rasterBrightnessMax: 1.0, rasterSaturation: 0.04, rasterContrast: 0.12 };
          lastAppliedBrightnessRef.current = lighting.rasterBrightnessMax;
          try {
            map.setPaintProperty(satLayer, "raster-brightness-max", lighting.rasterBrightnessMax);
            map.setPaintProperty(satLayer, "raster-saturation", lighting.rasterSaturation);
            map.setPaintProperty(satLayer, "raster-contrast", lighting.rasterContrast);
          } catch {}
        }
        syncUkraineBorders(map, showFrontlineRef.current !== false);
        syncUkraineAlerts(
          map,
          activeAlertsRef.current,
          showAlertsRef.current === true,
          alertStatusRef.current !== "fresh",
          missileThreatOblastsRef.current
        );
        void syncWeatherLayer(map, Boolean(showWeatherRef.current), performanceTierRef.current === "LOW");
        if (renderRef.current) {
          renderRef.current();
        }
      };
      map.setStyle(resolved.style);
      map.once("style.load", syncAllOverlays);
      map.once("idle", syncAllOverlays);
    }
  }, [mapStyleUrl, pmtilesUrl, preferLocalPmtiles, performanceTier, visionMode]);

  // 3. Live Weather Radar synchronization with RainViewer (preserved across all tiers when enabled)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const isLow = performanceTier === "LOW";
    if (map.isStyleLoaded()) {
      void syncWeatherLayer(map, Boolean(showWeather), isLow);
    } else {
      map.once("styledata", () => {
        void syncWeatherLayer(map, Boolean(showWeather), isLow);
      });
    }
  }, [performanceTier, showWeather, visionMode]);

  // 4. Tactical Frontline layer visibility synchronization
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const visibility = showFrontline !== false ? "visible" : "none";
    const layerIds = ["frontline-occupied-fill", "frontline-occupied-outline", "frontline-glow", "frontline-dash", "frontline-core"];
    const applyVisibility = () => {
      for (const id of layerIds) {
        try {
          if (map.getLayer(id)) {
            map.setLayoutProperty(id, "visibility", visibility);
          }
        } catch {}
      }
    };
    if (map.isStyleLoaded()) {
      applyVisibility();
    } else {
      map.once("styledata", applyVisibility);
    }
  }, [showFrontline, visionMode]);

  // 5. Initial viewport is preserved at Ukraine + 120km operational border buffer
  useEffect(() => {
    centeredRef.current = true;
  }, []);

  // 5.5 Trigger immediate redraw & immediate solar raster update when inputs/solarMode change
  useEffect(() => {
    const map = mapRef.current;
    if (map) {
      lastBrightnessCheckRef.current = 0;
      lastAppliedBrightnessRef.current = -1;
      if (map.isStyleLoaded()) {
        const satLayer = map.getLayer("satellite-tiles-layer")
          ? "satellite-tiles-layer"
          : map.getLayer("esri-satellite-layer")
          ? "esri-satellite-layer"
          : null;
        if (satLayer) {
          const enabled = showDayNight !== false && visionMode === "satellite";
          const center = map.getCenter();
          const effectiveDate = new Date(Date.now() - (timelineOffsetSec || 0) * 1000);
          const lighting = enabled
            ? computeSolarMapLighting(center.lat, center.lng, solarMode || "auto", effectiveDate)
            : { rasterBrightnessMax: 1.0, rasterSaturation: 0.04, rasterContrast: 0.12 };
          lastAppliedBrightnessRef.current = lighting.rasterBrightnessMax;
          try {
            map.setPaintProperty(satLayer, "raster-brightness-max", lighting.rasterBrightnessMax);
            map.setPaintProperty(satLayer, "raster-saturation", lighting.rasterSaturation);
            map.setPaintProperty(satLayer, "raster-contrast", lighting.rasterContrast);
          } catch {}
        }
      }
    }
    if (syncRenderRef.current) {
      syncRenderRef.current();
    } else if (renderRef.current) {
      renderRef.current();
    }
  }, [packets, filters, impacts, showFirms, showAviation, showAlerts, showUncertainty, selectedImpact, selectedTarget, solarMode, showDayNight, visionMode, timelineOffsetSec]);

  // 6. Synchronized Canvas overlay render loop (locked 1:1 with MapLibre camera, event-driven with idle sleep)
  useEffect(() => {
    let rafId: number | null = null;
    let throttleTimerId: number | null = null;
    let idleHeartbeatTimer: any = null;
    let cachedCtx: CanvasRenderingContext2D | null = null;
    let isLoopRunning = false;
    let settleFramesLeft = 0;

    const requestRender = () => {
      settleFramesLeft = 2; // Ensure smooth 2-frame settle on updates
      if (!isLoopRunning) {
        isLoopRunning = true;
        rafId = requestAnimationFrame((t) => render(t));
      }
    };

    const drawFrame = (syncCameraImmediate: boolean) => {
      if (typeof document !== "undefined" && document.hidden) {
        isLoopRunning = false;
        return;
      }

      const map = mapRef.current;
      const canvas = canvasRef.current;
      const container = mapContainerRef.current;
      if (!cachedCtx || cachedCtx.canvas !== canvas) cachedCtx = canvas?.getContext("2d") ?? null;
      const ctx = cachedCtx;

      if (map && canvas && ctx && container) {
        const tierCfg = getTierConfig(performanceTierRef.current || "NORMAL");
        const ratio = Math.min(2, computeAdaptiveMapConfig(performanceTierRef.current || "NORMAL").pixelRatio);
        const mapCanvas = map.getCanvas();
        const width = mapCanvas.clientWidth || container.clientWidth;
        const height = mapCanvas.clientHeight || container.clientHeight;
        if (width <= 0 || height <= 0) {
          isLoopRunning = false;
          return;
        }

        const targetW = Math.max(1, Math.round(width * ratio));
        const targetH = Math.max(1, Math.round(height * ratio));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
          canvas.style.width = `${width}px`;
          canvas.style.height = `${height}px`;
        }

        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        const isLowTierFast = performanceTierRef.current === "LOW";
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = isLowTierFast ? "medium" : "high";

        const now = Date.now();
        // Native 60/120 FPS synchronous camera-locked rendering while panning/zooming (0px lag);
        // apply tier FPS throttling ONLY while camera is stationary on rAF.
        const isCameraActive = syncCameraImmediate || map.isMoving() || map.isZooming() || map.isRotating();
        const delta = now - lastFrameTimeRef.current;
        if (!isCameraActive && delta < tierCfg.frameBudgetMs) {
          if (isLoopRunning && !throttleTimerId) {
            const remainMs = Math.max(1, tierCfg.frameBudgetMs - delta);
            throttleTimerId = window.setTimeout(() => {
              throttleTimerId = null;
              rafId = requestAnimationFrame((t) => render(t));
            }, remainMs);
          }
          return;
        }
        lastFrameTimeRef.current = now;
        ctx.clearRect(0, 0, width, height);
        const zoom = map.getZoom();
        const currentPackets =
          (timelineOffsetRef.current || 0) === 0 && trackStore.hasSyncedOnce()
            ? trackStore.getAllTracks()
            : packetsRef.current;
        const currentFilters = filtersRef.current;
        const currentSelected = selectedTargetRef.current;

        // B. Dynamic Planetary & Local Solar Illumination (Day / Twilight / Night ON THE MAP ONLY — targets drawn below remain 100% bright!)
        if (showDayNightRef.current !== false && visionModeRef.current === "satellite") {
          const mode = solarModeRef.current || "auto";
          const center = map.getCenter();
          const effectiveDate = new Date(now - (timelineOffsetRef.current || 0) * 1000);
          const lighting = computeSolarMapLighting(center.lat, center.lng, mode, effectiveDate);

          if (!isLowTierFast) {
            ctx.save();
            // Nocturnal atmospheric shading (drawn strictly BEFORE targets)
            if (lighting.nightOverlayAlpha > 0.005) {
              const a = lighting.nightOverlayAlpha;
              const nightGrad = ctx.createLinearGradient(0, 0, 0, height);
              nightGrad.addColorStop(0, `rgba(4, 12, 32, ${a.toFixed(3)})`);
              nightGrad.addColorStop(1, `rgba(2, 8, 24, ${(a * 0.85).toFixed(3)})`);
              ctx.fillStyle = nightGrad;
              ctx.fillRect(0, 0, width, height);
            }

            // Golden / dusk horizon twilight tint
            if (lighting.twilightGlowAlpha > 0.005) {
              const twiGrad = ctx.createLinearGradient(0, height * 0.7, 0, height);
              twiGrad.addColorStop(0, "rgba(217, 119, 6, 0)");
              twiGrad.addColorStop(1, `rgba(217, 119, 6, ${lighting.twilightGlowAlpha.toFixed(3)})`);
              ctx.fillStyle = twiGrad;
              ctx.fillRect(0, height * 0.7, width, height * 0.3);
            }
            ctx.restore();
          }

          if (now - lastBrightnessCheckRef.current > 2000 || lastAppliedBrightnessRef.current < 0) {
            lastBrightnessCheckRef.current = now;
            const satLayer = map.getLayer("satellite-tiles-layer")
              ? "satellite-tiles-layer"
              : map.getLayer("esri-satellite-layer")
              ? "esri-satellite-layer"
              : null;
            if (satLayer && Math.abs(lighting.rasterBrightnessMax - lastAppliedBrightnessRef.current) > 0.01) {
              lastAppliedBrightnessRef.current = lighting.rasterBrightnessMax;
              try {
                map.setPaintProperty(satLayer, "raster-brightness-max", lighting.rasterBrightnessMax);
                map.setPaintProperty(satLayer, "raster-saturation", lighting.rasterSaturation);
                map.setPaintProperty(satLayer, "raster-contrast", lighting.rasterContrast);
              } catch {}
            }
          }
        }

        // 1. Draw Selected Location Tactical Beacon ONLY while user is actively picking a location on the map (0 static blue dots!)
        if (isPickingLocationRef.current && selectedLocationRef.current) {
          const selPt = map.project([selectedLocationRef.current.lon, selectedLocationRef.current.lat]);
          if (selPt.x >= -60 && selPt.x <= width + 60 && selPt.y >= -60 && selPt.y <= height + 60) {
            drawSelectedLocationBeacon(ctx, selPt.x, selPt.y, now);
          }
        }

        // 2.1 Draw Context Layer: NASA FIRMS / EO thermal hotspots ONLY when explicitly toggled on
        if (showFirmsRef.current === true) {
          drawFirmsHotspots(ctx, map, trackStore.getFirmsEvents(), now, width, height, currentSelected?.[0]);
        }

        // 2.2 Draw Uncertainty Layer ONLY when explicitly toggled on
        if (showUncertaintyRef.current === true) {
          drawUncertaintyEvents(ctx, map, trackStore.getSensorUncertaintyEvents(), now, width, height, currentSelected?.[0]);
        }

        // 2.2 Draw Air Targets (Shahed, Missile, Recon, KAB, FPV, Jet, Helicopter) & Trajectory Vectors
        const placedPillBoxes: PillRect[] = [];
        const mapBearing = map.getBearing() || 0; // Hoisted: calculated once per animation frame
        const offsetSec = timelineOffsetRef.current;
        const isLowTier = performanceTierRef.current === "LOW";
        const cullingThreshold = isLowTier ? 30 : 80;

        let visiblePackets: TrackPacket[];
        try {
          const bounds = map.getBounds();
          const pad = 0.8; // ~80 km geo padding
          if (offsetSec > 0 || zoom < 7.0 || (bounds.getEast() - bounds.getWest()) > 15) {
            visiblePackets = currentPackets;
          } else {
            visiblePackets = trackStore.searchViewport(
              bounds.getWest() - pad,
              bounds.getSouth() - pad,
              bounds.getEast() + pad,
              bounds.getNorth() + pad
            );
            if (visiblePackets.length === 0 && currentPackets.length > 0) {
              visiblePackets = currentPackets;
            }
          }
        } catch {
          visiblePackets = currentPackets;
        }

        // 2.2 Draw Air Targets: Pass 1 — Collect visible targets with 60fps smooth kinematic interpolation
        interface RenderItem {
          id: string;
          type: string;
          targetX: number;
          targetY: number;
          lat: number;
          lon: number;
          scale: number;
          screenHeadingDeg: number;
          hasKnownHeading: boolean;
          color: string;
          packetModel?: string;
          speedKmh: number;
          kinematicSpeedMs: number;
          isSensor: boolean;
          uncertaintyRadius?: number;
          isSelected: boolean;
          shortName: string;
          altMsl: string;
          confidence?: number;
        }
        const renderItems: RenderItem[] = [];
        const civilItems: RenderItem[] = [];
        const tacticalItems: RenderItem[] = [];
        const perimeterItems: PerimeterItem[] = [];
        const isOverview = zoom <= 7.0;
        const cullingMargin = isOverview ? 120 : cullingThreshold;

        // Periodic pruning of interpolation cache for expired targets
        if (now - lastInterpPruneRef.current > 6000) {
          lastInterpPruneRef.current = now;
          for (const [tId, state] of Object.entries(targetInterpRef.current)) {
            if (now - state.lastTime > 12000) {
              delete targetInterpRef.current[tId];
            }
          }
        }

        for (const packet of visiblePackets) {
          if (!isConfirmedAirTargetPacket(packet)) {
            continue;
          }
          const [id, type, lat, lon, heading, speed, timestamp, confidence, uncertaintyRadius, , altitude, packetModel] = packet;

          const isCivil = isCivilAviation(packet);
          if (isCivil && showAviationRef.current === false) {
            continue;
          }

          if (currentFilters) {
            if (type === "uav" && !currentFilters.uav) continue;
            if (type === "munition" && !currentFilters.munition) continue;
            if (type === "bomb" && currentFilters.bomb === false) continue;
            if (type === "fpv" && currentFilters.fpv === false) continue;
            if (isCivil && !currentFilters.aircraft && !isOverview) continue;
            if (type === "helicopter" && (currentFilters.helicopter !== undefined ? !currentFilters.helicopter : !currentFilters.aircraft) && !isOverview) continue;
          }

          // Operational Viewport Gating for Transponder / Border Flights:
          // Distant civil airliners (> 120 km from map center in Poland/Romania)
          // do NOT clutter the local operational view. They are visible only when the user enables the aviation layer
          // OR zooms out to regional overview (zoom <= 6.5).
          // Unconfirmed contacts / UNKNOWN objects / MILITARY / RECON / DRONES are NEVER suppressed by this filter.
          if (isCivil && !isOverview) {
            const mapCenter = map.getCenter();
            const distFromCenterKm = haversineMeters({ lat, lon }, { lat: mapCenter.lat, lon: mapCenter.lng }) / 1000;
            if (distFromCenterKm > 120 && !currentFilters?.aircraft) {
              continue;
            }
          }

          const isSensorTrack = id.startsWith("adsb-") || id.startsWith("sdr-") || id.startsWith("gnd-");
          const hasKnownHeading =
            typeof heading === "number" &&
            Number.isFinite(heading) &&
            heading >= 0 &&
            (isSensorTrack ? speed > 0 : true);
          // Unknown course is NEVER invented: render neutral (north-up) instead of a made-up flight direction
          const effectiveHeading = hasKnownHeading ? heading : 0;

          // Aerodynamic geographic propagation & smooth kinematic interpolation (60/120 FPS)
          let curLat = lat;
          let curLon = lon;
          let curHeading = effectiveHeading;

          if (offsetSec > 0) {
            // Historical Neon PostgreSQL replay: render exact recorded coordinates directly (zero synthetic backward extrapolation!)
            curLat = lat;
            curLon = lon;
            curHeading = effectiveHeading;
          } else {
            // Live 60/120 FPS Aerodynamic Kinematic Propagation in Geographic Coordinates
            // Uses local client receive time (receivedAt) so phone clock skew NEVER shifts targets off-position!
            const prev = targetInterpRef.current[id];
            const latCos = Math.cos((lat * Math.PI) / 180) || 1;
            const localReceivedAt = trackStore.getReceivedAt(id) ?? now;
            const packetAgeSec = Math.max(0, Math.min(12.0, (now - localReceivedAt) / 1000));

            // Dead-reckoned true position calculated from latest packet timestamp along verified course
            const pHeadingRad = (effectiveHeading * Math.PI) / 180;
            const pDistM = hasKnownHeading ? speed * packetAgeSec : 0;
            const targetLatNow = lat + (pDistM * Math.cos(pHeadingRad)) / 111139;
            const targetLonNow = lon + (pDistM * Math.sin(pHeadingRad)) / (111139 * latCos);

            if (!prev || (now - prev.lastTime > 6000) || Math.hypot(targetLatNow - prev.lat, (targetLonNow - prev.lon) * latCos) > 0.4) {
              // Initial contact or major teleport (> 45 km): seed directly
              curLat = targetLatNow;
              curLon = targetLonNow;
              curHeading = effectiveHeading;
            } else {
              const dtSec = Math.min(0.08, Math.max(0.001, (now - prev.lastTime) / 1000));

              // 1..3. Compiled Rust WASM aerodynamic nose alignment, forward glide & position absorption
              const smooth = aerodynamicSmoothStepWasm(
                prev.lat,
                prev.lon,
                prev.heading,
                targetLatNow,
                targetLonNow,
                effectiveHeading,
                speed,
                dtSec,
                latCos,
                hasKnownHeading
              );
              curLat = smooth.lat;
              curLon = smooth.lon;
              curHeading = smooth.heading;
            }

            targetInterpRef.current[id] = {
              lat: curLat,
              lon: curLon,
              heading: curHeading,
              speed,
              lastTime: now
            };
          }

          const groundPoint = map.project([curLon, curLat]);

          const isOffScreen =
            groundPoint.x < -cullingMargin ||
            groundPoint.x > width + cullingMargin ||
            groundPoint.y < -cullingMargin ||
            groundPoint.y > height + cullingMargin;

          if (isOffScreen) {
            if (isCivil) continue;
            const mapCenter = map.getCenter();
            const distKm = Math.round(haversineMeters({ lat: curLat, lon: curLon }, { lat: mapCenter.lat, lon: mapCenter.lng }) / 1000);
            if (isNaN(distKm) || distKm > 250) {
              continue;
            }

            const cx = width / 2;
            const cy = height / 2;
            const dx = groundPoint.x - cx;
            const dy = groundPoint.y - cy;
            const angleRad = Math.atan2(dy, dx);
            const margin = 24;
            const halfW = (width - 2 * margin) / 2;
            const halfH = (height - 2 * margin) / 2;
            const absCos = Math.abs(Math.cos(angleRad)) || 1e-6;
            const absSin = Math.abs(Math.sin(angleRad)) || 1e-6;
            const t = Math.min(halfW / absCos, halfH / absSin);
            const edgeX = cx + t * Math.cos(angleRad);
            const edgeY = cy + t * Math.sin(angleRad);

            const resolveSubtypeColor = (t: string, m?: string): string => {
              const ms = String(m || "");
              if (t === "munition" && /кинджал|циркон|аеробаліст|kinzhal|zircon|aeroballistic|х-47/i.test(ms)) return "#ff1e56";
              if (t === "munition" && /баліст|іскандер|ballistic|iskander|kn-23/i.test(ms)) return "#ff3b1f";
              if (t === "uav" && /розвід|recon|orlan|zala|supercam|орлан|суперкам/i.test(ms)) return "#f59e0b";
              if (t === "uav" && /реактив|jet|238|герань-3/i.test(ms)) return "#f43f5e";
              return TARGET_COLORS[t] ?? "#7dd3fc";
            };
            const color = resolveSubtypeColor(type, packetModel);
            const speedKmh = Math.round(speed * 3.6);
            const perimLabel =
              type === "munition"
                ? "РАКЕТА"
                : type === "uav"
                ? "БПЛА"
                : type === "bomb"
                ? "КАБ"
                : type === "fpv"
                ? "FPV"
                : type === "aircraft"
                ? "АВІА"
                : type === "helicopter"
                ? "ГЕЛІК"
                : "НЕВІД.";

            perimeterItems.push({
              id,
              type,
              edgeX,
              edgeY,
              angleRad,
              color,
              distKm,
              shortName: perimLabel,
              speedKmh,
              lat: curLat,
              lon: curLon,
              packet
            } as any);
            continue;
          }

          // Proportional zoom-bound glyph sizing: compact on wide overview (zero giant overlapping icons),
          // crisp & detailed up close (always downscaled from 40px @ 3x / LOW 28px @ 2x sprite cache — zero blur).
          const scale = Math.max(
            8,
            Math.min(isLowTier ? 28 : 32, 7.2 + Math.pow(Math.max(0, zoom - 3.0), 1.28) * 1.05)
          );
          const renderX = groundPoint.x;
          const renderY = groundPoint.y;
          const renderHeading = (curHeading - mapBearing + 360) % 360;

          const isSelected = Boolean(currentSelected && currentSelected[0] === id);
          const color = isCivil
            ? "#94a3b8"
            : type === "munition" && /кинджал|циркон|аеробаліст|kinzhal|zircon|aeroballistic|х-47/i.test(String(packetModel || ""))
            ? "#ff1e56"
            : type === "munition" && /баліст|іскандер|ballistic|iskander|kn-23/i.test(String(packetModel || ""))
            ? "#ff3b1f"
            : type === "uav" && /розвід|recon|orlan|zala|supercam|орлан|суперкам/i.test(String(packetModel || ""))
            ? "#f59e0b"
            : type === "uav" && /реактив|jet|238|герань-3/i.test(String(packetModel || ""))
            ? "#f43f5e"
            : (TARGET_COLORS[type] ?? "#7dd3fc");

          const isCitizenReport = id.startsWith("citizen-");
          const measuredAltM =
            isSensorTrack && !isCitizenReport && altitude !== undefined && altitude !== null && altitude > 0
              ? altitude
              : null;
          // Show measured speed ONLY on physical sensor observations; OSINT sectors display real ±km radius instead
          const speedKmh = isSensorTrack && speed > 0 ? Math.round(speed * 3.6) : 0;
          const altMsl =
            measuredAltM !== null
              ? measuredAltM >= 1000
                ? `${(measuredAltM / 1000).toFixed(1)} км`
                : `${Math.round(measuredAltM)} м`
              : !isSensorTrack && typeof uncertaintyRadius === "number" && uncertaintyRadius >= 1000
              ? `±${Math.round(uncertaintyRadius / 1000)} км`
              : "";

          const cleanModel = packetModel
            ? packetModel
                .replace(/^Повітряна загроза\s*·\s*/i, "Загроза · ")
                .replace(/^Загроза артобстрілу\s*·\s*/i, "Обстріл · ")
                .replace(/^Бойові дії в районі\s*·\s*/i, "Бої · ")
                .replace(/ Cruise Missile/gi, "")
                .replace(/ Fighting Falcon/gi, "")
                .replace(/ Flanker/gi, "")
                .replace(/ Fulcrum/gi, "")
                .replace(/ Gunship/gi, "")
                .replace(/ Fighter/gi, "")
                .replace(/ Helicopter/gi, "")
                .replace(/ Scout UAV/gi, "")
                .replace(/ Recon/gi, "")
                .replace(/ \(CAP\)/gi, "")
                .replace(/ \(CSAR\)/gi, "")
                .replace(/ \(Jet\)/gi, "")
                .replace(/ \(Maritime\)/gi, "")
                .replace(/ \(УМПК\)/gi, "")
                .replace(/ \(Ударний\)/gi, "")
                .trim()
            : "";

          const isUnverified = type === "unknown";
          const shortName = isUnverified
            ? "НЕВІДОМА ЦІЛЬ"
            : cleanModel || (
              type === "uav"
              ? "БПЛА"
              : type === "bomb"
              ? "КАБ"
              : type === "fpv"
              ? "FPV"
              : type === "munition"
              ? "Ракета"
              : type === "helicopter"
              ? "Гелікоптер"
              : type === "aircraft"
              ? (id.startsWith("adsb-") ? id.slice(5).toUpperCase() : (isCivil ? "Борт" : "Літак"))
              : "НЕВІДОМА ЦІЛЬ"
            );

          const rItem: RenderItem = {
            id,
            type,
            targetX: renderX,
            targetY: renderY,
            lat: curLat,
            lon: curLon,
            scale,
            screenHeadingDeg: renderHeading,
            hasKnownHeading,
            color,
            packetModel,
            speedKmh,
            kinematicSpeedMs: typeof speed === "number" && Number.isFinite(speed) ? speed : 0,
            isSensor: isSensorTrack,
            uncertaintyRadius,
            isSelected,
            shortName,
            altMsl,
            confidence
          };

          renderItems.push(rItem);
          if (isCivil) {
            civilItems.push(rItem);
          } else {
            tacticalItems.push(rItem);
          }
        }

        trackStore.recordRenderFrame(
          renderItems.length,
          perimeterItems.length,
          Math.max(0, currentPackets.length - (renderItems.length + perimeterItems.length)),
          perimeterItems.length > 0 ? "offscreen_viewport" : "none"
        );

        // Pass 2: Smooth tapered contrail / wake ribbon strictly behind manned jets & missiles (zero lines behind drones)
        for (const item of renderItems) {
          if (!item.hasKnownHeading) continue;
          if (item.type === "uav" || item.type === "fpv") continue;
          if (isLowTier && item.type === "aircraft" && !item.isSelected) continue;
          const trailPts = trackStore.getTrailPoints(item.id);
          if (trailPts.length >= 2) {
            const recentPts = trailPts.slice(isLowTier ? -5 : -12);
            const totalSegs = Math.max(1, recentPts.length - 1);
            const isHighSpeedContrail = item.type === "munition" || item.type === "aircraft" || /реактив|jet|герань-5/i.test(item.packetModel || "");
            ctx.save();
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            for (let i = 1; i < recentPts.length; i++) {
              const frac = i / totalSegs;
              const p0 = map.project([recentPts[i - 1][1], recentPts[i - 1][0]]);
              const p1 = i === recentPts.length - 1
                ? { x: item.targetX, y: item.targetY }
                : map.project([recentPts[i][1], recentPts[i][0]]);
              ctx.strokeStyle = item.color;
              ctx.lineWidth = (item.isSelected ? 0.8 : 0.45) + frac * (item.isSelected ? 2.4 : 1.75);
              ctx.globalAlpha = frac * frac * (item.isSelected ? 0.68 : 0.42);
              ctx.beginPath();
              ctx.moveTo(p0.x, p0.y);
              ctx.lineTo(p1.x, p1.y);
              ctx.stroke();

              // Soft bright vapor core on fast jets & missiles (never on low-tier)
              if (isHighSpeedContrail && !isLowTier && frac > 0.35) {
                ctx.strokeStyle = "#f8fafc";
                ctx.lineWidth = 0.55 + frac * 0.9;
                ctx.globalAlpha = frac * frac * 0.32;
                ctx.beginPath();
                ctx.moveTo(p0.x, p0.y);
                ctx.lineTo(p1.x, p1.y);
                ctx.stroke();
              }
            }
            ctx.restore();
          }
        }

        // Pre-seed collision boxes with tight target glyph footprints
        for (const tItem of tacticalItems) {
          placedPillBoxes.push({
            x: tItem.targetX - 9,
            y: tItem.targetY - 9,
            w: 18,
            h: 18
          });
        }

        // Pass 2.5: Background Civil Aviation (Layer 2)
        // High-contrast vector silhouettes with speed & altitude tags, cluster only at extreme zoom-out
        if (showAviationRef.current !== false && civilItems.length > 0) {
          const shouldClusterCivil = zoom < 4.5 && civilItems.length > 60;
          if (shouldClusterCivil) {
            const gridSize = 50;
            const civilGrid: Record<string, RenderItem[]> = {};
            const civilStandalone: RenderItem[] = [];

            for (const cItem of civilItems) {
              if (cItem.isSelected) {
                civilStandalone.push(cItem);
                continue;
              }
              const gx = Math.floor(cItem.targetX / gridSize);
              const gy = Math.floor(cItem.targetY / gridSize);
              const key = `${gx}:${gy}`;
              if (!civilGrid[key]) civilGrid[key] = [];
              civilGrid[key].push(cItem);
            }

            for (const cell of Object.values(civilGrid)) {
              if (cell.length === 1) {
                civilStandalone.push(cell[0]);
              } else {
                let avgX = 0;
                let avgY = 0;
                for (const it of cell) {
                  avgX += it.targetX;
                  avgY += it.targetY;
                }
                avgX /= cell.length;
                avgY /= cell.length;
                drawCivilAviationCluster(ctx, avgX, avgY, cell.length);
              }
            }

            for (const cItem of civilStandalone) {
              if (cItem.isSelected) {
                ctx.save();
                ctx.translate(cItem.targetX, cItem.targetY);
                ctx.rotate((cItem.screenHeadingDeg * Math.PI) / 180);
                renderTacticalGlyph(ctx, {
                  size: cItem.scale,
                  rotationDeg: 0,
                  type: "aircraft",
                  color: "#94a3b8",
                  isSelected: true,
                  model: cItem.packetModel,
                  speedKmh: cItem.speedKmh,
                  isLowTier,
                  zoom,
                  confidence: cItem.confidence,
                  timeMs: now
                });
                ctx.restore();
                drawMilitaryCalloutPill(
                  ctx,
                  cItem.targetX,
                  cItem.targetY,
                  cItem.shortName,
                  cItem.speedKmh,
                  cItem.altMsl,
                  "#94a3b8",
                  true,
                  false,
                  placedPillBoxes
                );
              } else {
                drawCivilAviationMuted(ctx, cItem.targetX, cItem.targetY, cItem.screenHeadingDeg);
              }
            }
          } else {
            // Standard Overview & High zoom: sharp vector aircraft with callout pills
            for (const cItem of civilItems) {
              ctx.save();
              ctx.globalAlpha = cItem.isSelected ? 1.0 : 0.85;
              ctx.translate(cItem.targetX, cItem.targetY);
              ctx.rotate((cItem.screenHeadingDeg * Math.PI) / 180);
              renderTacticalGlyph(ctx, {
                size: Math.max(12, cItem.scale * 0.75),
                rotationDeg: 0,
                type: "aircraft",
                color: "#94a3b8",
                isSelected: cItem.isSelected,
                model: cItem.packetModel,
                speedKmh: cItem.speedKmh,
                isLowTier,
                zoom,
                confidence: cItem.confidence,
                timeMs: now
              });
              ctx.restore();
            }
          }
        }

        // Pass 3: Primary Tactical LiveTracks (Layer 1: uav, munition, bomb, fpv, military, unknown)
        const lodThreshold = isLowTier ? 120 : 250;
        const shouldCluster = zoom < 4.5 && tacticalItems.length > lodThreshold;

        if (shouldCluster) {
          const gridSize = 45; // 45px spatial clustering cell
          const grid: Record<string, RenderItem[]> = {};
          const standalone: RenderItem[] = [];

          for (const item of tacticalItems) {
            if (item.isSelected) {
              standalone.push(item);
              continue;
            }
            const gx = Math.floor(item.targetX / gridSize);
            const gy = Math.floor(item.targetY / gridSize);
            const key = `${gx}:${gy}`;
            if (!grid[key]) grid[key] = [];
            grid[key].push(item);
          }

          for (const cell of Object.values(grid)) {
            if (cell.length === 1) {
              standalone.push(cell[0]);
            } else {
              let avgX = 0;
              let avgY = 0;
              for (const it of cell) {
                avgX += it.targetX;
                avgY += it.targetY;
              }
              avgX /= cell.length;
              avgY /= cell.length;
              const primaryColor = cell[0].color;
              drawTacticalClusterNode(ctx, avgX, avgY, cell.length, primaryColor);
            }
          }

          for (const item of standalone) {
            if (item.isSelected && !item.isSensor && item.uncertaintyRadius && item.uncertaintyRadius >= 1500) {
              const edgePt = map.project([item.lon, item.lat + item.uncertaintyRadius / 111139]);
              const radPx = Math.max(14, Math.abs(edgePt.y - item.targetY));
              ctx.save();
              ctx.beginPath();
              ctx.arc(item.targetX, item.targetY, radPx, 0, Math.PI * 2);
              ctx.fillStyle = "rgba(239, 68, 68, 0.08)";
              ctx.fill();
              ctx.setLineDash([5, 4]);
              ctx.strokeStyle = "rgba(248, 113, 113, 0.65)";
              ctx.lineWidth = 1.2;
              ctx.stroke();
              ctx.restore();
            }
            const itemHasDirection = item.type !== "unknown" && item.hasKnownHeading;
            const angleRad = itemHasDirection ? (item.screenHeadingDeg * Math.PI) / 180 : 0;
            const sinA = Math.sin(angleRad);
            const cosA = Math.cos(angleRad);
            // setTransform(a,b,c,d,e,f): rotation matrix * dpr, translation to target
            ctx.setTransform(cosA * ratio, sinA * ratio, -sinA * ratio, cosA * ratio, item.targetX * ratio, item.targetY * ratio);
            renderTacticalGlyph(ctx, {
              size: item.scale,
              rotationDeg: 0,
              type: item.type,
              color: item.color,
              isSelected: item.isSelected,
              model: item.packetModel,
              speedKmh: item.speedKmh,
              isLowTier,
              zoom,
              confidence: item.confidence,
              timeMs: now,
              hasDirection: itemHasDirection,
              isSensor: item.isSensor
            });
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

            const showPill = false; // details live in the TargetCard that opens on tap
            if (showPill) {
              const calloutTitle = !item.isSensor && item.altMsl ? `${item.shortName} · ${item.altMsl}` : item.shortName;
              drawMilitaryCalloutPill(
                ctx,
                item.targetX,
                item.targetY,
                calloutTitle,
                item.isSensor ? item.speedKmh : 0,
                item.isSensor ? item.altMsl : "",
                item.color,
                item.isSelected,
                item.isSensor,
                placedPillBoxes
              );
            }
          }
        } else {
          for (const item of tacticalItems) {
            if (item.isSelected && !item.isSensor && item.uncertaintyRadius && item.uncertaintyRadius >= 1500) {
              const edgePt = map.project([item.lon, item.lat + item.uncertaintyRadius / 111139]);
              const radPx = Math.max(14, Math.abs(edgePt.y - item.targetY));
              ctx.save();
              ctx.beginPath();
              ctx.arc(item.targetX, item.targetY, radPx, 0, Math.PI * 2);
              ctx.fillStyle = "rgba(239, 68, 68, 0.08)";
              ctx.fill();
              ctx.setLineDash([5, 4]);
              ctx.strokeStyle = "rgba(248, 113, 113, 0.65)";
              ctx.lineWidth = 1.2;
              ctx.stroke();
              ctx.restore();
            }
            const itemHasDirection2 = item.type !== "unknown" && item.hasKnownHeading;
            const angleRad2 = itemHasDirection2 ? (item.screenHeadingDeg * Math.PI) / 180 : 0;
            const sinB = Math.sin(angleRad2);
            const cosB = Math.cos(angleRad2);
            ctx.setTransform(cosB * ratio, sinB * ratio, -sinB * ratio, cosB * ratio, item.targetX * ratio, item.targetY * ratio);
            renderTacticalGlyph(ctx, {
              size: item.scale,
              rotationDeg: 0,
              type: item.type,
              color: item.color,
              isSelected: item.isSelected,
              model: item.packetModel,
              speedKmh: item.speedKmh,
              isLowTier,
              zoom,
              confidence: item.confidence,
              timeMs: now,
              hasDirection: itemHasDirection2,
              isSensor: item.isSensor
            });
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

            const showPill2 = false; // details live in the TargetCard that opens on tap
            if (showPill2) {
              const calloutTitle = !item.isSensor && item.altMsl ? `${item.shortName} · ${item.altMsl}` : item.shortName;
              drawMilitaryCalloutPill(
                ctx,
                item.targetX,
                item.targetY,
                calloutTitle,
                item.isSensor ? item.speedKmh : 0,
                item.isSensor ? item.altMsl : "",
                item.color,
                item.isSelected,
                item.isSensor,
                placedPillBoxes
              );
            }
          }
        }

        // Zero off-screen arrow clutter on map
        renderedPerimeterRef.current = [];

        // 2.4 Draw Selected Impact ONLY when explicitly inspected from the Events menu (keep live radar map strictly airborne-targets-only)
        if (selectedImpactRef.current && impactsRef.current && impactsRef.current.length > 0) {
          interface ActiveImpactItem {
            evt: ImpactEvent;
            pt: { x: number; y: number };
            isImpact: boolean;
            label: string;
            fade: number;
            isSel: boolean;
          }
          const activeImpacts: ActiveImpactItem[] = [];

          for (const evt of impactsRef.current) {
            if (evt.type !== "impact" || evt.id !== selectedImpactRef.current.id) continue;
            const elapsedMs = Math.max(0, now - evt.timestamp);
            const isImpact = true;
            const ttlMs = 60 * 60 * 1000;
            if (elapsedMs > ttlMs) continue;

            const pt = map.project([evt.lon, evt.lat]);
            if (pt.x < -80 || pt.x > width + 80 || pt.y < -80 || pt.y > height + 80) continue;

            const fade = Math.max(0.2, 1 - elapsedMs / ttlMs);
            const minAgo = Math.max(1, Math.round(elapsedMs / 60000));
            const timeText = elapsedMs < 60000 ? "< 1 хв тому" : minAgo < 60 ? `${minAgo} хв тому` : `${Math.floor(minAgo / 60)} год тому`;
            const label = isImpact ? `ПРИЛІТ (${timeText})` : `ЗБИТТЯ (${timeText})`;
            const isSel = Boolean(selectedImpactRef.current && selectedImpactRef.current.id === evt.id);

            activeImpacts.push({ evt, pt, isImpact, label, fade, isSel });
          }

          if (activeImpacts.length > 0) {
            const isOverview = zoom < 7.0;

            if (isOverview) {
              // Spatial clustering at overview zoom (< 7.0) to eliminate text collisions & clutter
              const cellSize = 42;
              const grid: Record<string, ActiveImpactItem[]> = {};
              const standalone: ActiveImpactItem[] = [];

              for (const it of activeImpacts) {
                if (it.isSel) {
                  standalone.push(it);
                  continue;
                }
                const gx = Math.floor(it.pt.x / cellSize);
                const gy = Math.floor(it.pt.y / cellSize);
                const k = `${gx}:${gy}`;
                if (!grid[k]) grid[k] = [];
                grid[k].push(it);
              }

              for (const cell of Object.values(grid)) {
                if (cell.length === 1) {
                  standalone.push(cell[0]);
                } else {
                  let avgX = 0;
                  let avgY = 0;
                  let hasImpact = false;
                  for (const it of cell) {
                    avgX += it.pt.x;
                    avgY += it.pt.y;
                    if (it.isImpact) hasImpact = true;
                  }
                  avgX /= cell.length;
                  avgY /= cell.length;

                  // Crisp tactical cluster node for multi-event locations
                  const clusterColor = hasImpact ? "#ef4444" : "#38bdf8";
                  drawTacticalClusterNode(ctx, avgX, avgY, cell.length, clusterColor);
                }
              }

              for (const it of standalone) {
                // At overview: compact icon, label strictly when selected!
                drawTacticalImpactMarker(ctx, it.pt.x, it.pt.y, it.isImpact, it.label, now, it.fade, it.isSel, it.isSel);
              }
            } else {
              // Detailed tactical zoom (>= 7.0): draw all pins, render labels with spatial collision avoidance
              const placedImpactLabels: PillRect[] = [];
              for (const it of activeImpacts) {
                let showLabel = it.isSel;
                if (!showLabel) {
                  const labelW = 95;
                  const labelH = 18;
                  const rect: PillRect = {
                    x: it.pt.x - labelW / 2,
                    y: it.pt.y + 14,
                    w: labelW,
                    h: labelH
                  };
                  const overlaps = placedImpactLabels.some((p) => doesPillOverlap(p, rect));
                  if (!overlaps) {
                    placedImpactLabels.push(rect);
                    showLabel = true;
                  }
                }
                drawTacticalImpactMarker(ctx, it.pt.x, it.pt.y, it.isImpact, it.label, now, it.fade, showLabel, it.isSel);
              }
            }
          }
        }

        // 2.5 Active layer status is handled by HTML operational-sector-badge in App.tsx

        // 3. Draw Active Reconnaissance Satellites (Persona-3, Bars-M, Lotos-S1, Kondor-FKA) - throttled to 1s
        // Skip satellite recon layer in LOW performance tier
        if (performanceTierRef.current !== "LOW" && showSatellitesRef.current !== false) {
          if (now - lastSatCalcRef.current > 1000 || cachedSatellitesRef.current.length === 0) {
            lastSatCalcRef.current = now;
            cachedSatellitesRef.current = calculateSatellitePositions(now);
          }
          drawSatelliteReconLayer(ctx, map, cachedSatellitesRef.current, now, width, height);
        }

        // 4. Adaptive render scheduler:
        // If map is moving/zooming/rotating/pitching, or if there are moving targets (speed > 2), or active sensor pulse, or settle frames left:
        // continue the rAF loop at adaptive tier rate.
        // Otherwise (stationary map and stationary/no targets), pause the rAF loop completely! (0% CPU/GPU idle load)
        const isMapMoving = map.isMoving() || map.isZooming() || map.isRotating();
        // Keep smooth continuous rAF motion active whenever ANY visible air target is moving, selected, or animated
        const hasMovingVisibleTargets =
          renderItems.length > 0 &&
          renderItems.some((i) => i.kinematicSpeedMs > 1.0 || i.isSelected || i.type === "helicopter");
        const hasActiveSensorEvents = showUncertaintyRef.current === true && trackStore.getSensorUncertaintyCount() > 0;

        if (isMapMoving || hasMovingVisibleTargets || hasActiveSensorEvents || settleFramesLeft > 0) {
          if (settleFramesLeft > 0) settleFramesLeft--;
          if (!syncCameraImmediate && !rafId) {
            isLoopRunning = true;
            rafId = requestAnimationFrame((t) => render(t));
          }
        } else {
          isLoopRunning = false;
        }
      } else {
        isLoopRunning = false;
      }
    };

    const render = (_time = performance.now()) => {
      rafId = null;
      throttleTimerId = null;
      drawFrame(false);
    };

    syncRenderRef.current = () => {
      drawFrame(true);
    };
    renderRef.current = requestRender;
    (window as any).__eyeRadarWakeCanvas = requestRender;

    // Kick off initial frame
    requestRender();

    // 2s idle heartbeat: smoothly updates solar elevation & clock without waking heavy GPU loop
    idleHeartbeatTimer = setInterval(() => {
      if (!isLoopRunning) {
        requestRender();
      }
    }, 2000);

    // Background pause: stop RAF loop when tab/app is hidden; restart on visible
    const onVisibilityChange = () => {
      if (document.hidden) {
        if (throttleTimerId !== null) { clearTimeout(throttleTimerId); throttleTimerId = null; }
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
        isLoopRunning = false;
      } else {
        // Resume: force a fresh redraw immediately
        requestRender();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      if (throttleTimerId !== null) clearTimeout(throttleTimerId);
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (idleHeartbeatTimer) clearInterval(idleHeartbeatTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      isLoopRunning = false;
      syncRenderRef.current = null;
      renderRef.current = null;
    };
  }, []);

  return (
    <div
      className={`map-shell map-view-container vision-${visionMode} ${
        isPickingLocation ? "is-picking-location" : ""
      }`}
    >
      <div ref={mapContainerRef} className="map-root" />
      <canvas ref={canvasRef} className="map-overlay" />
      {isPickingLocation && (
        <div className="picking-prompt-pill">
          Клікніть на карті для встановлення точки спостереження
        </div>
      )}
      {followingTargetId && (
        <div className="following-prompt-pill">
          <span>СУПРОВОДЖЕННЯ: <strong>{followingTargetId.startsWith("adsb-") ? followingTargetId.slice(5).toUpperCase() : followingTargetId.toUpperCase()}</strong></span>
          {onStopFollow && (
            <button type="button" className="following-cancel-btn" onClick={onStopFollow}>
              ✕ ЗНЯТИ ЗАХОПЛЕННЯ
            </button>
          )}
        </div>
      )}
    </div>
  );
});
