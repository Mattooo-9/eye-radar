// src/client/lib/tacticalGlyphs.ts
// Photorealistic top-down miniature aerospace silhouettes oriented strictly nose-forward (-Y = 0 deg),
// backed by a 3x HiDPI supersampled canonical offscreen sprite cache with overhead-port directional
// PBR-style composite/metallic shading, panel lines, control-surface hinges, glass canopies,
// volumetric Mach-diamond exhaust plumes, 5-blade rotor wash, and subtle aviation nav strobes.
// Zero dark ground shadow blotches, zero forward arrows, zero permanent labels.

export interface GlyphRenderOptions {
  size: number;
  rotationDeg: number;
  type: string;
  color: string;
  isSelected?: boolean;
  model?: string;
  speedKmh?: number;
  isLowTier?: boolean;
  zoom?: number;
  confidence?: number;
  timeMs?: number;
  hasDirection?: boolean;
  isSensor?: boolean;
}

type GlyphVariant =
  | "shahed_prop"
  | "uav_geran4"
  | "uav_geran5"
  | "uav_jet"
  | "uav_decoy"
  | "uav_recon"
  | "missile_aeroballistic"
  | "missile_ballistic"
  | "missile_cruise"
  | "kab_bomb"
  | "fpv_quad"
  | "aircraft_fighter"
  | "aircraft_awacs"
  | "helicopter"
  | "unknown_contact";

interface CachedSprite {
  canvas: HTMLCanvasElement;
  logicalHalf: number;
  canonicalSize: number;
}

const SPRITE_CACHE = new Map<string, CachedSprite>();
const MAX_SPRITE_CACHE = 48;

function resolveGlyphVariant(type: string, model: string): GlyphVariant {
  if (type === "aircraft") {
    return /E-3|E-7|SENTRY|AWACS|ДРЛВ/i.test(model) ? "aircraft_awacs" : "aircraft_fighter";
  }
  if (type === "munition") {
    if (/кинджал|циркон|аеробаліст|kinzhal|zircon|aeroballistic|х-47/i.test(model)) {
      return "missile_aeroballistic";
    }
    return /баліст|іскандер|ballistic|iskander|kn-23|с-?300|с-?400/i.test(model)
      ? "missile_ballistic"
      : "missile_cruise";
  }
  if (type === "bomb") return "kab_bomb";
  if (type === "fpv") return "fpv_quad";
  if (type === "helicopter") return "helicopter";
  if (type === "unknown") return "unknown_contact";
  if (/геран[ьі]?\s*-?\s*5|geran\s*-?\s*5/i.test(model)) return "uav_geran5";
  if (/геран[ьі]?\s*-?\s*4|geran\s*-?\s*4/i.test(model)) return "uav_geran4";
  if (/гербер|пароді|імітат|молні|молния/i.test(model)) return "uav_decoy";
  if (/розвід|recon|orlan|zala|supercam|орлан|суперкам/i.test(model)) return "uav_recon";
  if (/реактив|jet|238|герань-3|geran-3/i.test(model)) return "uav_jet";
  return "shahed_prop";
}

function drawStaticAirframe(
  ctx: CanvasRenderingContext2D,
  variant: GlyphVariant,
  s: number,
  color: string,
  isSelected: boolean,
  isLowTier: boolean,
  isDetailed = false
): void {
  // Strictly zero dark ground shadow blotches over the map
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  if (variant === "aircraft_fighter" || variant === "aircraft_awacs") {
    // Low-viz tactical air superiority / AWACS with blended LERX, dorsal engine humps,
    // twin canted vertical tails, panel seams, and dual specular glass canopy.
    const bodyGrad = ctx.createLinearGradient(-s * 0.95, -s * 0.65, s * 0.95, s * 0.85);
    bodyGrad.addColorStop(0, "#f1f5f9");
    bodyGrad.addColorStop(0.28, "#cbd5e1");
    bodyGrad.addColorStop(0.58, "#8295ab");
    bodyGrad.addColorStop(0.84, "#475569");
    bodyGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = isLowTier ? "#94a3b8" : bodyGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(15, 23, 42, 0.58)";
    ctx.lineWidth = isSelected ? 1.35 : 0.62;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.06);
    ctx.bezierCurveTo(s * 0.09, -s * 0.86, s * 0.14, -s * 0.60, s * 0.19, -s * 0.36);
    ctx.quadraticCurveTo(s * 0.28, -s * 0.20, s * 0.99, s * 0.14);
    ctx.lineTo(s * 0.99, s * 0.29);
    ctx.lineTo(s * 0.24, s * 0.13);
    ctx.lineTo(s * 0.21, s * 0.49);
    ctx.lineTo(s * 0.54, s * 0.78);
    ctx.lineTo(s * 0.51, s * 0.93);
    ctx.lineTo(s * 0.18, s * 0.76);
    ctx.lineTo(s * 0.10, s * 0.90);
    ctx.lineTo(0, s * 0.80);
    ctx.lineTo(-s * 0.10, s * 0.90);
    ctx.lineTo(-s * 0.18, s * 0.76);
    ctx.lineTo(-s * 0.51, s * 0.93);
    ctx.lineTo(-s * 0.54, s * 0.78);
    ctx.lineTo(-s * 0.21, s * 0.49);
    ctx.lineTo(-s * 0.24, s * 0.13);
    ctx.lineTo(-s * 0.99, s * 0.29);
    ctx.lineTo(-s * 0.99, s * 0.14);
    ctx.quadraticCurveTo(-s * 0.28, -s * 0.20, -s * 0.19, -s * 0.36);
    ctx.bezierCurveTo(-s * 0.14, -s * 0.60, -s * 0.09, -s * 0.86, 0, -s * 1.06);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Subtle internal self-shading along intake shoulders & starboard wing root
    if (!isLowTier) {
      ctx.fillStyle = "rgba(15, 23, 42, 0.22)";
      ctx.beginPath();
      ctx.moveTo(s * 0.02, -s * 0.28);
      ctx.lineTo(s * 0.21, -s * 0.10);
      ctx.lineTo(s * 0.21, s * 0.68);
      ctx.lineTo(s * 0.03, s * 0.68);
      ctx.closePath();
      ctx.fill();

      // Sunlit port LERX bevel
      ctx.strokeStyle = "rgba(255, 255, 255, 0.62)";
      ctx.lineWidth = 0.72;
      ctx.beginPath();
      ctx.moveTo(-s * 0.13, -s * 0.42);
      ctx.quadraticCurveTo(-s * 0.26, -s * 0.20, -s * 0.95, s * 0.15);
      ctx.stroke();

      // Wing trailing control surfaces (flaperons / slats)
      ctx.strokeStyle = "rgba(15, 23, 42, 0.38)";
      ctx.lineWidth = 0.52;
      ctx.beginPath();
      ctx.moveTo(-s * 0.28, s * 0.04);
      ctx.lineTo(-s * 0.94, s * 0.24);
      ctx.moveTo(s * 0.28, s * 0.04);
      ctx.lineTo(s * 0.94, s * 0.24);
      ctx.moveTo(-s * 0.26, s * 0.61);
      ctx.lineTo(-s * 0.49, s * 0.85);
      ctx.moveTo(s * 0.26, s * 0.61);
      ctx.lineTo(s * 0.49, s * 0.85);
      ctx.stroke();

      // Twin dorsal engine nacelles & angled vertical tail fins
      for (const side of [-1, 1]) {
        const nacGrad = ctx.createLinearGradient(side * s * 0.03, 0, side * s * 0.16, 0);
        nacGrad.addColorStop(0, "#cbd5e1");
        nacGrad.addColorStop(0.5, "#64748b");
        nacGrad.addColorStop(1, "#334155");
        ctx.fillStyle = nacGrad;
        ctx.beginPath();
        ctx.roundRect(side === -1 ? -s * 0.16 : s * 0.03, s * 0.04, s * 0.13, s * 0.72, s * 0.04);
        ctx.fill();

        // Twin angled vertical tail fin edge highlight (top-down profile)
        ctx.strokeStyle = side === -1 ? "rgba(241, 245, 249, 0.76)" : "rgba(148, 163, 184, 0.55)";
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        ctx.moveTo(side * s * 0.17, s * 0.36);
        ctx.lineTo(side * s * 0.23, s * 0.78);
        ctx.stroke();
      }

      // Twin titanium afterburner exhaust petals
      for (const nx of [-s * 0.095, s * 0.03]) {
        ctx.fillStyle = "#1e293b";
        ctx.strokeStyle = "rgba(203, 213, 225, 0.5)";
        ctx.lineWidth = 0.55;
        ctx.beginPath();
        ctx.roundRect(nx, s * 0.76, s * 0.068, s * 0.13, s * 0.018);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Dielectric radome cone + subtle pitot tip
    const coneGrad = ctx.createLinearGradient(-s * 0.07, -s * 0.90, s * 0.07, -s * 0.72);
    coneGrad.addColorStop(0, "#475569");
    coneGrad.addColorStop(1, "#0f172a");
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.quadraticCurveTo(s * 0.08, -s * 0.85, s * 0.076, -s * 0.74);
    ctx.lineTo(-s * 0.076, -s * 0.74);
    ctx.quadraticCurveTo(-s * 0.08, -s * 0.85, 0, -s * 1.05);
    ctx.closePath();
    ctx.fill();

    // Multi-segment tinted glass bubble canopy + dual sky reflections
    const canopyGrad = ctx.createLinearGradient(-s * 0.07, -s * 0.72, s * 0.07, -s * 0.28);
    canopyGrad.addColorStop(0, "#7dd3fc");
    canopyGrad.addColorStop(0.32, "#0284c7");
    canopyGrad.addColorStop(0.70, "#0c4a6e");
    canopyGrad.addColorStop(1, "#020617");
    ctx.fillStyle = canopyGrad;
    ctx.strokeStyle = "rgba(226, 232, 240, 0.65)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.49, s * 0.068, s * 0.21, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Canopy windshield bow + primary/secondary specular glints
    ctx.strokeStyle = "rgba(15, 23, 42, 0.62)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.moveTo(-s * 0.064, -s * 0.54);
    ctx.quadraticCurveTo(0, -s * 0.57, s * 0.064, -s * 0.54);
    ctx.stroke();
    ctx.fillStyle = "rgba(240, 249, 255, 0.88)";
    ctx.beginPath();
    ctx.ellipse(-s * 0.020, -s * 0.58, s * 0.021, s * 0.082, -0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(186, 230, 253, 0.55)";
    ctx.beginPath();
    ctx.ellipse(s * 0.022, -s * 0.39, s * 0.012, s * 0.042, 0.1, 0, Math.PI * 2);
    ctx.fill();

    if (isDetailed && !isLowTier) {
      // Dorsal refuel hatch & panel seam
      ctx.strokeStyle = "rgba(30, 41, 59, 0.48)";
      ctx.lineWidth = 0.45;
      ctx.strokeRect(-s * 0.045, -s * 0.18, s * 0.09, s * 0.14);
    }

    if (variant === "aircraft_awacs") {
      // Detailed rotating radar rotodome dish with center hub & dual bar array
      const dishGrad = ctx.createRadialGradient(-s * 0.10, s * 0.05, s * 0.04, 0, s * 0.14, s * 0.38);
      dishGrad.addColorStop(0, "#64748b");
      dishGrad.addColorStop(0.55, "#334155");
      dishGrad.addColorStop(1, "#0f172a");
      ctx.fillStyle = dishGrad;
      ctx.strokeStyle = "#f1f5f9";
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.arc(0, s * 0.14, s * 0.36, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = "rgba(148, 163, 184, 0.48)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.arc(0, s * 0.14, s * 0.25, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(-s * 0.26, s * 0.108, s * 0.52, s * 0.064);
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(0, s * 0.14, s * 0.055, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "missile_aeroballistic") {
    // Kh-47M2 Kinzhal / Zircon: brushed titanium lifting-body ogive with side chines, thermal bands & ceramic plasma cone
    const bodyGrad = ctx.createLinearGradient(-s * 0.24, 0, s * 0.24, 0);
    bodyGrad.addColorStop(0, "#334155");
    bodyGrad.addColorStop(0.28, "#f1f5f9");
    bodyGrad.addColorStop(0.54, "#cbd5e1");
    bodyGrad.addColorStop(0.78, "#64748b");
    bodyGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : bodyGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(15, 23, 42, 0.62)";
    ctx.lineWidth = isSelected ? 1.35 : 0.62;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.15);
    ctx.bezierCurveTo(s * 0.09, -s * 0.86, s * 0.15, -s * 0.54, s * 0.16, -s * 0.16);
    ctx.lineTo(s * 0.22, s * 0.34);
    ctx.lineTo(s * 0.53, s * 0.78);
    ctx.lineTo(s * 0.50, s * 0.92);
    ctx.lineTo(s * 0.17, s * 0.80);
    ctx.lineTo(s * 0.12, s * 0.90);
    ctx.lineTo(-s * 0.12, s * 0.90);
    ctx.lineTo(-s * 0.17, s * 0.80);
    ctx.lineTo(-s * 0.50, s * 0.92);
    ctx.lineTo(-s * 0.53, s * 0.78);
    ctx.lineTo(-s * 0.22, s * 0.34);
    ctx.lineTo(-s * 0.16, -s * 0.16);
    ctx.bezierCurveTo(-s * 0.15, -s * 0.54, -s * 0.09, -s * 0.86, 0, -s * 1.15);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Ceramic white-silver thermal nose cone + metallic collar ring
    const tipGrad = ctx.createLinearGradient(-s * 0.09, -s * 0.90, s * 0.09, -s * 0.62);
    tipGrad.addColorStop(0, "#ffffff");
    tipGrad.addColorStop(0.6, "#e2e8f0");
    tipGrad.addColorStop(1, "#94a3b8");
    ctx.fillStyle = tipGrad;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.13);
    ctx.quadraticCurveTo(s * 0.085, -s * 0.82, s * 0.095, -s * 0.60);
    ctx.lineTo(-s * 0.095, -s * 0.60);
    ctx.quadraticCurveTo(-s * 0.085, -s * 0.82, 0, -s * 1.13);
    ctx.closePath();
    ctx.fill();

    if (!isLowTier) {
      // Crimson heat-warning & separation band rings + specular dorsal spine
      ctx.strokeStyle = "rgba(225, 29, 72, 0.86)";
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(-s * 0.10, -s * 0.58);
      ctx.lineTo(s * 0.10, -s * 0.58);
      ctx.moveTo(-s * 0.16, s * 0.18);
      ctx.lineTo(s * 0.16, s * 0.18);
      ctx.stroke();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
      ctx.lineWidth = 0.82;
      ctx.beginPath();
      ctx.moveTo(-s * 0.04, -s * 0.56);
      ctx.lineTo(-s * 0.04, s * 0.80);
      ctx.stroke();

      // Rear fin edge bevels & segmented exhaust collar
      ctx.strokeStyle = "rgba(241, 245, 249, 0.58)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(-s * 0.21, s * 0.36);
      ctx.lineTo(-s * 0.51, s * 0.78);
      ctx.moveTo(s * 0.21, s * 0.36);
      ctx.lineTo(s * 0.51, s * 0.78);
      ctx.stroke();

      ctx.fillStyle = "#090d16";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.65)";
      ctx.lineWidth = 0.55;
      ctx.fillRect(-s * 0.11, s * 0.82, s * 0.22, s * 0.09);
      ctx.strokeRect(-s * 0.11, s * 0.82, s * 0.22, s * 0.09);
    }
    return;
  }

  if (variant === "missile_ballistic") {
    // Iskander-M / KN-23 / S-300 / S-400: 3D brushed-steel booster cylinder, graphite MaRV nose cone, cable raceway & 4-fin tail collar
    const cylGrad = ctx.createLinearGradient(-s * 0.20, 0, s * 0.20, 0);
    cylGrad.addColorStop(0, "#334155");
    cylGrad.addColorStop(0.28, "#f8fafc");
    cylGrad.addColorStop(0.55, "#cbd5e1");
    cylGrad.addColorStop(0.80, "#64748b");
    cylGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : cylGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(15, 23, 42, 0.65)";
    ctx.lineWidth = isSelected ? 1.35 : 0.62;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.09);
    ctx.quadraticCurveTo(s * 0.16, -s * 0.78, s * 0.17, -s * 0.50);
    ctx.lineTo(s * 0.18, s * 0.44);
    ctx.lineTo(s * 0.49, s * 0.76);
    ctx.lineTo(s * 0.47, s * 0.90);
    ctx.lineTo(s * 0.16, s * 0.78);
    ctx.lineTo(s * 0.13, s * 0.89);
    ctx.lineTo(-s * 0.13, s * 0.89);
    ctx.lineTo(-s * 0.16, s * 0.78);
    ctx.lineTo(-s * 0.47, s * 0.90);
    ctx.lineTo(-s * 0.49, s * 0.76);
    ctx.lineTo(-s * 0.18, s * 0.44);
    ctx.lineTo(-s * 0.17, -s * 0.50);
    ctx.quadraticCurveTo(-s * 0.16, -s * 0.78, 0, -s * 1.09);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Graphite MaRV reentry warhead section with metallic glint
    const warheadGrad = ctx.createLinearGradient(-s * 0.14, -s * 0.85, s * 0.14, -s * 0.54);
    warheadGrad.addColorStop(0, "#475569");
    warheadGrad.addColorStop(0.4, "#1e293b");
    warheadGrad.addColorStop(1, "#090d16");
    ctx.fillStyle = warheadGrad;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.07);
    ctx.quadraticCurveTo(s * 0.13, -s * 0.78, s * 0.145, -s * 0.54);
    ctx.lineTo(-s * 0.145, -s * 0.54);
    ctx.quadraticCurveTo(-s * 0.13, -s * 0.78, 0, -s * 1.07);
    ctx.closePath();
    ctx.fill();

    // Twin stenciled stage-separation & hazard bands
    ctx.strokeStyle = "rgba(220, 38, 38, 0.90)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-s * 0.165, -s * 0.24);
    ctx.lineTo(s * 0.165, -s * 0.24);
    ctx.stroke();

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(30, 41, 59, 0.65)";
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(-s * 0.15, -s * 0.53);
      ctx.lineTo(s * 0.15, -s * 0.53);
      ctx.moveTo(-s * 0.175, s * 0.40);
      ctx.lineTo(s * 0.175, s * 0.40);
      ctx.stroke();

      // Recessed dorsal cable raceway conduit & specular cylinder ridge
      ctx.fillStyle = "rgba(30, 41, 59, 0.52)";
      ctx.fillRect(-s * 0.022, -s * 0.50, s * 0.044, s * 1.18);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.78)";
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(-s * 0.075, -s * 0.52);
      ctx.lineTo(-s * 0.075, s * 0.72);
      ctx.stroke();
    }
    return;
  }

  if (variant === "missile_cruise") {
    // Kh-101 / Kalibr: chined low-observable cylinder, optical nose seeker window, swept folding wings & dorsal turbofan pod
    const cylGrad = ctx.createLinearGradient(-s * 0.16, 0, s * 0.16, 0);
    cylGrad.addColorStop(0, "#334155");
    cylGrad.addColorStop(0.32, "#f8fafc");
    cylGrad.addColorStop(0.64, "#cbd5e1");
    cylGrad.addColorStop(1, "#334155");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : cylGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(15, 23, 42, 0.60)";
    ctx.lineWidth = isSelected ? 1.35 : 0.60;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.bezierCurveTo(s * 0.10, -s * 0.90, s * 0.13, -s * 0.66, s * 0.13, -s * 0.14);
    ctx.quadraticCurveTo(s * 0.22, -s * 0.04, s * 0.87, s * 0.22);
    ctx.lineTo(s * 0.85, s * 0.34);
    ctx.lineTo(s * 0.13, s * 0.15);
    ctx.lineTo(s * 0.12, s * 0.64);
    ctx.lineTo(s * 0.42, s * 0.86);
    ctx.lineTo(s * 0.40, s * 0.95);
    ctx.lineTo(s * 0.085, s * 0.84);
    ctx.lineTo(0, s * 0.89);
    ctx.lineTo(-s * 0.085, s * 0.84);
    ctx.lineTo(-s * 0.40, s * 0.95);
    ctx.lineTo(-s * 0.42, s * 0.86);
    ctx.lineTo(-s * 0.12, s * 0.64);
    ctx.lineTo(-s * 0.13, s * 0.15);
    ctx.lineTo(-s * 0.85, s * 0.34);
    ctx.lineTo(-s * 0.87, s * 0.22);
    ctx.quadraticCurveTo(-s * 0.22, -s * 0.04, -s * 0.13, -s * 0.14);
    ctx.bezierCurveTo(-s * 0.13, -s * 0.66, -s * 0.10, -s * 0.90, 0, -s * 1.05);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      // Sapphire electro-optical nose seeker lens
      ctx.fillStyle = "#0f172a";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.72)";
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.arc(0, -s * 0.82, s * 0.058, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "rgba(125, 211, 252, 0.82)";
      ctx.beginPath();
      ctx.arc(-s * 0.018, -s * 0.838, s * 0.02, 0, Math.PI * 2);
      ctx.fill();

      // Sunlit spine glint, wing deployment slot seam, aileron hinges & turbofan intake housing
      ctx.strokeStyle = "rgba(255, 255, 255, 0.80)";
      ctx.lineWidth = 0.82;
      ctx.beginPath();
      ctx.moveTo(-s * 0.04, -s * 0.72);
      ctx.lineTo(-s * 0.04, s * 0.64);
      ctx.stroke();

      ctx.strokeStyle = "rgba(51, 65, 85, 0.56)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.16, s * 0.07);
      ctx.lineTo(-s * 0.80, s * 0.30);
      ctx.moveTo(s * 0.16, s * 0.07);
      ctx.lineTo(s * 0.80, s * 0.30);
      ctx.moveTo(-s * 0.12, -s * 0.24);
      ctx.lineTo(s * 0.12, -s * 0.24);
      ctx.stroke();

      ctx.fillStyle = "#1e293b";
      ctx.beginPath();
      ctx.roundRect(-s * 0.055, s * 0.34, s * 0.11, s * 0.20, s * 0.04);
      ctx.fill();

      // Orange cruise missile nose trim band
      ctx.strokeStyle = "rgba(249, 115, 22, 0.72)";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-s * 0.11, -s * 0.58);
      ctx.lineTo(s * 0.11, -s * 0.58);
      ctx.stroke();
    }
    return;
  }

  if (variant === "kab_bomb") {
    // Guided glide bomb (КАБ / УМПК): matte olive-drab FAB warhead + brushed-aluminum folding UMPK wing kit + steel clamps
    const wingGrad = ctx.createLinearGradient(-s * 0.86, 0, s * 0.86, s * 0.32);
    wingGrad.addColorStop(0, "#cbd5e1");
    wingGrad.addColorStop(0.32, "#f8fafc");
    wingGrad.addColorStop(0.68, "#94a3b8");
    wingGrad.addColorStop(1, "#475569");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : wingGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(51, 65, 85, 0.85)";
    ctx.lineWidth = 0.72;
    ctx.beginPath();
    ctx.moveTo(-s * 0.16, -s * 0.14);
    ctx.lineTo(-s * 0.87, s * 0.17);
    ctx.lineTo(-s * 0.85, s * 0.33);
    ctx.lineTo(-s * 0.16, s * 0.12);
    ctx.lineTo(s * 0.16, s * 0.12);
    ctx.lineTo(s * 0.85, s * 0.33);
    ctx.lineTo(s * 0.87, s * 0.17);
    ctx.lineTo(s * 0.16, -s * 0.14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(51, 65, 85, 0.52)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.24, s * 0.08);
      ctx.lineTo(-s * 0.82, s * 0.28);
      ctx.moveTo(s * 0.24, s * 0.08);
      ctx.lineTo(s * 0.82, s * 0.28);
      ctx.stroke();
    }

    const bodyGrad = ctx.createLinearGradient(-s * 0.22, 0, s * 0.22, 0);
    bodyGrad.addColorStop(0, "#3b4731");
    bodyGrad.addColorStop(0.36, "#84946d");
    bodyGrad.addColorStop(0.68, "#586648");
    bodyGrad.addColorStop(1, "#2a3322");
    ctx.fillStyle = isLowTier ? "#5d6e4c" : bodyGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(20, 26, 17, 0.78)";
    ctx.lineWidth = isSelected ? 1.35 : 0.62;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.91);
    ctx.bezierCurveTo(s * 0.16, -s * 0.74, s * 0.215, -s * 0.52, s * 0.215, s * 0.56);
    ctx.lineTo(s * 0.39, s * 0.80);
    ctx.lineTo(s * 0.39, s * 0.89);
    ctx.lineTo(-s * 0.39, s * 0.89);
    ctx.lineTo(-s * 0.39, s * 0.80);
    ctx.lineTo(-s * 0.215, s * 0.56);
    ctx.bezierCurveTo(-s * 0.215, -s * 0.52, -s * 0.16, -s * 0.74, 0, -s * 0.91);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Bolted steel clamping straps holding the UMPK kit + brass/steel nose fuze ring
    if (!isLowTier) {
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(-s * 0.21, -s * 0.18);
      ctx.lineTo(s * 0.21, -s * 0.18);
      ctx.moveTo(-s * 0.21, s * 0.20);
      ctx.lineTo(s * 0.21, s * 0.20);
      ctx.stroke();

      // Rear box-tail brace
      ctx.strokeStyle = "rgba(15, 23, 42, 0.5)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(-s * 0.36, s * 0.82);
      ctx.lineTo(s * 0.36, s * 0.82);
      ctx.stroke();
    }

    ctx.fillStyle = "#fde68a";
    ctx.beginPath();
    ctx.arc(0, -s * 0.84, s * 0.056, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#94a3b8";
    ctx.beginPath();
    ctx.arc(0, -s * 0.84, s * 0.028, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (variant === "fpv_quad") {
    // Braided dark-slate carbon X-frame arms, top LiPo pack, FC stack, camera lens & brushed motor bells
    ctx.strokeStyle = isSelected ? "#ffffff" : "#475569";
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(-s * 0.61, -s * 0.61);
    ctx.lineTo(s * 0.61, s * 0.61);
    ctx.moveTo(s * 0.61, -s * 0.61);
    ctx.lineTo(-s * 0.61, s * 0.61);
    ctx.stroke();

    ctx.strokeStyle = "rgba(192, 132, 252, 0.45)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-s * 0.61, -s * 0.61);
    ctx.lineTo(s * 0.61, s * 0.61);
    ctx.moveTo(s * 0.61, -s * 0.61);
    ctx.lineTo(-s * 0.61, s * 0.61);
    ctx.stroke();

    // Central carbon deck & strapped LiPo battery pack
    ctx.fillStyle = "#1e293b";
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(148, 163, 184, 0.52)";
    ctx.lineWidth = 0.68;
    ctx.beginPath();
    ctx.roundRect(-s * 0.19, -s * 0.28, s * 0.38, s * 0.56, s * 0.08);
    ctx.fill();
    ctx.stroke();

    // Battery top highlight & Velcro strap
    ctx.fillStyle = "#334155";
    ctx.fillRect(-s * 0.13, -s * 0.16, s * 0.26, s * 0.34);
    ctx.fillStyle = "#c084fc";
    ctx.fillRect(-s * 0.14, -s * 0.02, s * 0.28, s * 0.045);

    // Front FPV camera lens glint
    ctx.fillStyle = "#020617";
    ctx.beginPath();
    ctx.arc(0, -s * 0.24, s * 0.068, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#38bdf8";
    ctx.beginPath();
    ctx.arc(-s * 0.018, -s * 0.255, s * 0.022, 0, Math.PI * 2);
    ctx.fill();

    // 4 brushed-aluminum motor bells & translucent guard rings
    for (const [rx, ry] of [
      [-s * 0.61, -s * 0.61],
      [s * 0.61, -s * 0.61],
      [-s * 0.61, s * 0.61],
      [s * 0.61, s * 0.61]
    ]) {
      ctx.fillStyle = "rgba(148, 163, 184, 0.11)";
      ctx.strokeStyle = "rgba(226, 232, 240, 0.34)";
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.29, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#cbd5e1";
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.085, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#334155";
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.036, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "helicopter") {
    // Sculpted military/transport helicopter with stub wings, glazed multi-pane canopy, twin turbine cowls & riveted tail boom
    const heliGrad = ctx.createLinearGradient(-s * 0.28, -s * 0.62, s * 0.28, s * 0.62);
    heliGrad.addColorStop(0, "#94a3b8");
    heliGrad.addColorStop(0.35, "#64748b");
    heliGrad.addColorStop(0.72, "#3f4a56");
    heliGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = isLowTier ? "#475569" : heliGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(226, 232, 240, 0.48)";
    ctx.lineWidth = isSelected ? 1.35 : 0.72;

    // Stub weapon wings with pylons
    ctx.beginPath();
    ctx.moveTo(-s * 0.56, -s * 0.06);
    ctx.lineTo(s * 0.56, -s * 0.06);
    ctx.lineTo(s * 0.48, s * 0.11);
    ctx.lineTo(-s * 0.48, s * 0.11);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      ctx.fillStyle = "#334155";
      for (const px of [-s * 0.42, -s * 0.27, s * 0.27, s * 0.42]) {
        ctx.fillRect(px - s * 0.025, -s * 0.09, s * 0.05, s * 0.21);
      }
      ctx.fillStyle = heliGrad;
    }

    // Sculpted teardrop fuselage pod
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.15, s * 0.235, s * 0.47, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Tapered tail boom & horizontal stabilizer
    ctx.beginPath();
    ctx.moveTo(-s * 0.085, s * 0.26);
    ctx.lineTo(s * 0.085, s * 0.26);
    ctx.lineTo(s * 0.048, s * 0.88);
    ctx.lineTo(s * 0.27, s * 0.84);
    ctx.lineTo(s * 0.26, s * 0.935);
    ctx.lineTo(-s * 0.26, s * 0.935);
    ctx.lineTo(-s * 0.27, s * 0.84);
    ctx.lineTo(-s * 0.048, s * 0.88);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Multi-pane armored cockpit canopy + mullions + dual reflections
    const glassGrad = ctx.createLinearGradient(-s * 0.14, -s * 0.52, s * 0.14, -s * 0.22);
    glassGrad.addColorStop(0, "#7dd3fc");
    glassGrad.addColorStop(0.42, "#0369a1");
    glassGrad.addColorStop(1, "#020617");
    ctx.fillStyle = glassGrad;
    ctx.strokeStyle = "rgba(226, 232, 240, 0.55)";
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.37, s * 0.155, s * 0.165, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      // Cockpit center frame mullion
      ctx.strokeStyle = "rgba(30, 41, 59, 0.72)";
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.53);
      ctx.lineTo(0, -s * 0.22);
      ctx.moveTo(-s * 0.14, -s * 0.39);
      ctx.lineTo(s * 0.14, -s * 0.39);
      ctx.stroke();

      ctx.fillStyle = "rgba(224, 242, 254, 0.80)";
      ctx.beginPath();
      ctx.ellipse(-s * 0.055, -s * 0.43, s * 0.036, s * 0.072, -0.22, 0, Math.PI * 2);
      ctx.fill();

      // Twin turboshaft engine nacelles + dark intake grills + side exhaust stubs
      for (const side of [-1, 1]) {
        ctx.fillStyle = "#1e293b";
        ctx.strokeStyle = "rgba(148, 163, 184, 0.48)";
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.roundRect(side === -1 ? -s * 0.15 : s * 0.035, -s * 0.14, s * 0.115, s * 0.24, s * 0.04);
        ctx.fill();
        ctx.stroke();
        // Side exhaust stub
        ctx.fillStyle = "#090d16";
        ctx.fillRect(side === -1 ? -s * 0.19 : s * 0.15, s * 0.02, s * 0.04, s * 0.07);
      }
      // Tail rotor housing cap
      ctx.fillStyle = "#cbd5e1";
      ctx.beginPath();
      ctx.arc(0, s * 0.88, s * 0.045, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "uav_recon") {
    // High-aspect composite recon UAV (Orlan-10 / Supercam / ZALA): sculpted airfoil wings + winglets + EO/IR glass ball
    const wingGrad = ctx.createLinearGradient(-s * 1.06, -s * 0.2, s * 1.06, s * 0.2);
    wingGrad.addColorStop(0, "#f8fafc");
    wingGrad.addColorStop(0.45, "#e2e8f0");
    wingGrad.addColorStop(0.75, "#cbd5e1");
    wingGrad.addColorStop(1, "#94a3b8");
    ctx.fillStyle = isLowTier ? "#e2e8f0" : wingGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(71, 85, 105, 0.78)";
    ctx.lineWidth = isSelected ? 1.35 : 0.72;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.91);
    ctx.quadraticCurveTo(s * 0.105, -s * 0.70, s * 0.105, -s * 0.18);
    ctx.quadraticCurveTo(s * 0.56, -s * 0.15, s * 1.07, -s * 0.06);
    ctx.lineTo(s * 1.05, s * 0.07);
    ctx.lineTo(s * 0.09, s * 0.08);
    ctx.lineTo(s * 0.072, s * 0.63);
    ctx.lineTo(s * 0.39, s * 0.69);
    ctx.lineTo(s * 0.37, s * 0.82);
    ctx.lineTo(0, s * 0.76);
    ctx.lineTo(-s * 0.37, s * 0.82);
    ctx.lineTo(-s * 0.39, s * 0.69);
    ctx.lineTo(-s * 0.072, s * 0.63);
    ctx.lineTo(-s * 0.09, s * 0.08);
    ctx.lineTo(-s * 1.05, s * 0.07);
    ctx.lineTo(-s * 1.07, -s * 0.06);
    ctx.quadraticCurveTo(-s * 0.56, -s * 0.15, -s * 0.105, -s * 0.18);
    ctx.quadraticCurveTo(-s * 0.105, -s * 0.70, 0, -s * 0.91);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      // Subtle airfoil rib/spar seams & wingtip warning accent
      ctx.strokeStyle = "rgba(100, 116, 139, 0.42)";
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(-s * 0.14, -s * 0.03);
      ctx.lineTo(-s * 1.00, s * 0.01);
      ctx.moveTo(s * 0.14, -s * 0.03);
      ctx.lineTo(s * 1.00, s * 0.01);
      ctx.moveTo(-s * 0.34, -s * 0.14);
      ctx.lineTo(-s * 0.34, s * 0.06);
      ctx.moveTo(s * 0.34, -s * 0.14);
      ctx.lineTo(s * 0.34, s * 0.06);
      ctx.moveTo(-s * 0.68, -s * 0.11);
      ctx.lineTo(-s * 0.68, s * 0.06);
      ctx.moveTo(s * 0.68, -s * 0.11);
      ctx.lineTo(s * 0.68, s * 0.06);
      ctx.stroke();

      // Wing-mount fuselage collar & amber wingtip glint
      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(-s * 1.05, -s * 0.055, s * 0.06, s * 0.115);
      ctx.fillRect(s * 0.99, -s * 0.055, s * 0.06, s * 0.115);
    }

    // Dark gimballed EO/IR glass ball turret with dual sapphire glints
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.68)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.arc(0, -s * 0.54, s * 0.088, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (!isLowTier) {
      ctx.fillStyle = "rgba(125, 211, 252, 0.90)";
      ctx.beginPath();
      ctx.arc(-s * 0.026, -s * 0.568, s * 0.03, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(224, 242, 254, 0.72)";
      ctx.beginPath();
      ctx.arc(s * 0.028, -s * 0.514, s * 0.015, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "uav_geran5") {
    // Geran-5: sleek bright titanium-slate jet strike UAV with dorsal NACA scoop, V-tail & red leading bevel
    const g5Grad = ctx.createLinearGradient(-s * 0.75, -s * 1.0, s * 0.75, s * 0.8);
    g5Grad.addColorStop(0, "#ffffff");
    g5Grad.addColorStop(0.32, "#dbe3ed");
    g5Grad.addColorStop(0.68, "#94a3b8");
    g5Grad.addColorStop(1, "#475569");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : g5Grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(15, 23, 42, 0.62)";
    ctx.lineWidth = isSelected ? 1.5 : 0.62;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.13);
    ctx.bezierCurveTo(s * 0.085, -s * 0.82, s * 0.115, -s * 0.42, s * 0.145, -s * 0.08);
    ctx.lineTo(s * 0.92, s * 0.34);
    ctx.lineTo(s * 0.89, s * 0.50);
    ctx.lineTo(s * 0.145, s * 0.32);
    ctx.lineTo(s * 0.145, s * 0.60);
    ctx.lineTo(s * 0.42, s * 0.82);
    ctx.lineTo(s * 0.37, s * 0.93);
    ctx.lineTo(s * 0.10, s * 0.76);
    ctx.lineTo(-s * 0.10, s * 0.76);
    ctx.lineTo(-s * 0.37, s * 0.93);
    ctx.lineTo(-s * 0.42, s * 0.82);
    ctx.lineTo(-s * 0.145, s * 0.60);
    ctx.lineTo(-s * 0.145, s * 0.32);
    ctx.lineTo(-s * 0.89, s * 0.50);
    ctx.lineTo(-s * 0.92, s * 0.34);
    ctx.lineTo(-s * 0.145, -s * 0.08);
    ctx.bezierCurveTo(-s * 0.115, -s * 0.42, -s * 0.085, -s * 0.82, 0, -s * 1.13);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      // Realistic recessed dorsal NACA turbine intake duct with cowl lip & fairing hump
      const scoopGrad = ctx.createLinearGradient(0, s * 0.0, 0, s * 0.28);
      scoopGrad.addColorStop(0, "#020617");
      scoopGrad.addColorStop(0.55, "#1e293b");
      scoopGrad.addColorStop(1, "#64748b");
      ctx.fillStyle = scoopGrad;
      ctx.strokeStyle = "rgba(241, 245, 249, 0.55)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.ellipse(0, s * 0.14, s * 0.072, s * 0.14, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "rgba(148, 163, 184, 0.45)";
      ctx.beginPath();
      ctx.ellipse(0, s * 0.34, s * 0.068, s * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();
      // Subtle crimson leading-edge stripe (authentic threat accent without neon sticker outline)
      ctx.strokeStyle = "rgba(244, 63, 94, 0.80)";
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(-s * 0.13, -s * 0.30);
      ctx.lineTo(s * 0.13, -s * 0.30);
      ctx.stroke();

      // Sunlit spine highlight & V-tail hinge grooves
      ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
      ctx.lineWidth = 0.82;
      ctx.beginPath();
      ctx.moveTo(-s * 0.025, -s * 0.98);
      ctx.lineTo(-s * 0.025, -s * 0.06);
      ctx.stroke();

      ctx.strokeStyle = "rgba(15, 23, 42, 0.45)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.18, s * 0.25);
      ctx.lineTo(-s * 0.84, s * 0.44);
      ctx.moveTo(s * 0.18, s * 0.25);
      ctx.lineTo(s * 0.84, s * 0.44);
      ctx.moveTo(-s * 0.14, s * 0.68);
      ctx.lineTo(-s * 0.36, s * 0.88);
      ctx.moveTo(s * 0.14, s * 0.68);
      ctx.lineTo(s * 0.36, s * 0.88);
      ctx.stroke();

      // Brushed nozzle ring
      ctx.fillStyle = "#334155";
      ctx.fillRect(-s * 0.095, s * 0.71, s * 0.19, s * 0.075);
    }
    return;
  }

  if (variant === "uav_geran4") {
    // Geran-4: wide warm-stone composite delta, riveted nose band, twin wing servo fairings & orange wingtip fences
    const g4Grad = ctx.createLinearGradient(-s * 0.85, -s * 0.95, s * 0.85, s * 0.72);
    g4Grad.addColorStop(0, "#fafaf9");
    g4Grad.addColorStop(0.32, "#e7e5e4");
    g4Grad.addColorStop(0.68, "#c2bdb8");
    g4Grad.addColorStop(1, "#78716c");
    ctx.fillStyle = isLowTier ? "#d6d3d1" : g4Grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(28, 25, 23, 0.62)";
    ctx.lineWidth = isSelected ? 1.5 : 0.62;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.bezierCurveTo(s * 0.135, -s * 0.74, s * 0.20, -s * 0.46, s * 0.26, -s * 0.22);
    ctx.quadraticCurveTo(s * 0.54, s * 0.02, s * 0.96, s * 0.38);
    ctx.lineTo(s * 0.96, s * 0.71);
    ctx.lineTo(s * 0.77, s * 0.71);
    ctx.lineTo(s * 0.75, s * 0.50);
    ctx.lineTo(s * 0.22, s * 0.48);
    ctx.lineTo(s * 0.14, s * 0.67);
    ctx.lineTo(-s * 0.14, s * 0.67);
    ctx.lineTo(-s * 0.22, s * 0.48);
    ctx.lineTo(-s * 0.75, s * 0.50);
    ctx.lineTo(-s * 0.77, s * 0.71);
    ctx.lineTo(-s * 0.96, s * 0.71);
    ctx.lineTo(-s * 0.96, s * 0.38);
    ctx.quadraticCurveTo(-s * 0.54, s * 0.02, -s * 0.26, -s * 0.22);
    ctx.bezierCurveTo(-s * 0.20, -s * 0.46, -s * 0.135, -s * 0.74, 0, -s * 1.05);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Matte-dark nose cap & riveted band
    ctx.fillStyle = "#292524";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.03);
    ctx.quadraticCurveTo(s * 0.11, -s * 0.78, s * 0.12, -s * 0.66);
    ctx.lineTo(-s * 0.12, -s * 0.66);
    ctx.quadraticCurveTo(-s * 0.11, -s * 0.78, 0, -s * 1.03);
    ctx.closePath();
    ctx.fill();

    // Orange high-visibility wingtip fences
    ctx.fillStyle = "#f97316";
    ctx.fillRect(-s * 0.90, s * 0.42, s * 0.068, s * 0.24);
    ctx.fillRect(s * 0.832, s * 0.42, s * 0.068, s * 0.24);

    if (!isLowTier) {
      // Twin wing servo pods, panel seams & elevon hinge grooves
      ctx.strokeStyle = "rgba(41, 37, 36, 0.45)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.24, s * 0.38);
      ctx.lineTo(-s * 0.72, s * 0.47);
      ctx.moveTo(s * 0.24, s * 0.38);
      ctx.lineTo(s * 0.72, s * 0.47);
      ctx.moveTo(-s * 0.14, -s * 0.40);
      ctx.lineTo(s * 0.14, -s * 0.40);
      ctx.stroke();

      ctx.fillStyle = "#44403c";
      ctx.beginPath();
      ctx.roundRect(-s * 0.47, s * 0.33, s * 0.055, s * 0.15, s * 0.02);
      ctx.roundRect(s * 0.415, s * 0.33, s * 0.055, s * 0.15, s * 0.02);
      ctx.fill();

      // Rear pusher engine cowl
      ctx.fillStyle = "#1c1917";
      ctx.beginPath();
      ctx.roundRect(-s * 0.10, s * 0.49, s * 0.20, s * 0.16, s * 0.03);
      ctx.fill();
    }
    return;
  }

  if (variant === "uav_decoy") {
    // Gerbera / Parodiya / Molniya: lightweight ribbed foam-composite frame with seam tape
    const decoyGrad = ctx.createLinearGradient(-s * 0.9, -s * 0.4, s * 0.9, s * 0.6);
    decoyGrad.addColorStop(0, "#f1f5f9");
    decoyGrad.addColorStop(0.55, "#cbd5e1");
    decoyGrad.addColorStop(1, "#94a3b8");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : decoyGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(100, 116, 139, 0.80)";
    ctx.lineWidth = isSelected ? 1.35 : 0.78;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.96);
    ctx.lineTo(s * 0.09, -s * 0.32);
    ctx.lineTo(s * 0.96, s * 0.14);
    ctx.lineTo(s * 0.94, s * 0.28);
    ctx.lineTo(s * 0.08, s * 0.16);
    ctx.lineTo(s * 0.07, s * 0.68);
    ctx.lineTo(s * 0.31, s * 0.78);
    ctx.lineTo(s * 0.29, s * 0.86);
    ctx.lineTo(-s * 0.29, s * 0.86);
    ctx.lineTo(-s * 0.31, s * 0.78);
    ctx.lineTo(-s * 0.07, s * 0.68);
    ctx.lineTo(-s * 0.08, s * 0.16);
    ctx.lineTo(-s * 0.94, s * 0.28);
    ctx.lineTo(-s * 0.96, s * 0.14);
    ctx.lineTo(-s * 0.09, -s * 0.32);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(71, 85, 105, 0.42)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.88);
      ctx.lineTo(0, s * 0.76);
      ctx.moveTo(-s * 0.22, s * 0.02);
      ctx.lineTo(-s * 0.90, s * 0.21);
      ctx.moveTo(s * 0.22, s * 0.02);
      ctx.lineTo(s * 0.90, s * 0.21);
      ctx.stroke();
    }
    return;
  }

  if (variant === "uav_jet") {
    // Jet-powered Strike UAV (Shahed-238 / Geran-3): bright titanium-slate swept delta, dorsal oval intake & nozzle petals
    const jetGrad = ctx.createLinearGradient(-s * 0.75, -s * 0.9, s * 0.75, s * 0.7);
    jetGrad.addColorStop(0, "#f8fafc");
    jetGrad.addColorStop(0.28, "#cbd5e1");
    jetGrad.addColorStop(0.64, "#8a9ab0");
    jetGrad.addColorStop(1, "#475569");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : jetGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(15, 23, 42, 0.68)";
    ctx.lineWidth = isSelected ? 1.5 : 0.62;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.bezierCurveTo(s * 0.11, -s * 0.78, s * 0.15, -s * 0.45, s * 0.25, -s * 0.18);
    ctx.quadraticCurveTo(s * 0.45, s * 0.08, s * 0.86, s * 0.42);
    ctx.lineTo(s * 0.86, s * 0.67);
    ctx.lineTo(s * 0.71, s * 0.67);
    ctx.lineTo(s * 0.69, s * 0.48);
    ctx.quadraticCurveTo(s * 0.36, s * 0.44, s * 0.21, s * 0.47);
    ctx.lineTo(s * 0.15, s * 0.68);
    ctx.lineTo(-s * 0.15, s * 0.68);
    ctx.lineTo(-s * 0.21, s * 0.47);
    ctx.quadraticCurveTo(-s * 0.36, s * 0.44, -s * 0.69, s * 0.48);
    ctx.lineTo(-s * 0.71, s * 0.67);
    ctx.lineTo(-s * 0.86, s * 0.67);
    ctx.lineTo(-s * 0.86, s * 0.42);
    ctx.quadraticCurveTo(-s * 0.45, s * 0.08, -s * 0.25, -s * 0.18);
    ctx.bezierCurveTo(-s * 0.15, -s * 0.45, -s * 0.11, -s * 0.78, 0, -s * 1.05);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Matte-dark nose cone
    ctx.fillStyle = "#18181b";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.03);
    ctx.quadraticCurveTo(s * 0.085, -s * 0.80, s * 0.095, -s * 0.67);
    ctx.lineTo(-s * 0.095, -s * 0.67);
    ctx.quadraticCurveTo(-s * 0.085, -s * 0.80, 0, -s * 1.03);
    ctx.closePath();
    ctx.fill();

    if (!isLowTier) {
      // Sunlit spine bevel + starboard fillet crease
      ctx.fillStyle = "rgba(15, 23, 42, 0.18)";
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.62);
      ctx.lineTo(s * 0.25, -s * 0.16);
      ctx.lineTo(s * 0.84, s * 0.42);
      ctx.lineTo(s * 0.15, s * 0.47);
      ctx.lineTo(0, s * 0.47);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.68)";
      ctx.lineWidth = 0.82;
      ctx.beginPath();
      ctx.moveTo(-s * 0.035, -s * 0.66);
      ctx.lineTo(-s * 0.035, s * 0.0);
      ctx.moveTo(-s * 0.24, -s * 0.16);
      ctx.lineTo(-s * 0.83, s * 0.41);
      ctx.stroke();

      // Realistic recessed dorsal oval turbine intake duct with cowl lip, dark throat & rear fairing
      const intakeGrad = ctx.createLinearGradient(0, s * 0.0, 0, s * 0.30);
      intakeGrad.addColorStop(0, "#020617");
      intakeGrad.addColorStop(0.5, "#1e293b");
      intakeGrad.addColorStop(1, "#64748b");
      ctx.fillStyle = intakeGrad;
      ctx.strokeStyle = "rgba(241, 245, 249, 0.58)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.ellipse(0, s * 0.13, s * 0.088, s * 0.145, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "rgba(100, 116, 139, 0.42)";
      ctx.beginPath();
      ctx.ellipse(0, s * 0.33, s * 0.085, s * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();
      // Subtle crimson nose-band accent
      ctx.strokeStyle = "rgba(244, 63, 94, 0.85)";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-s * 0.105, -s * 0.65);
      ctx.lineTo(s * 0.105, -s * 0.65);
      ctx.stroke();

      // Wing spars & elevon hinge grooves
      ctx.strokeStyle = "rgba(15, 23, 42, 0.45)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.28, s * 0.36);
      ctx.lineTo(-s * 0.67, s * 0.46);
      ctx.moveTo(s * 0.28, s * 0.36);
      ctx.lineTo(s * 0.67, s * 0.46);
      ctx.moveTo(-s * 0.42, s * 0.08);
      ctx.lineTo(-s * 0.74, s * 0.44);
      ctx.moveTo(s * 0.42, s * 0.08);
      ctx.lineTo(s * 0.74, s * 0.44);
      ctx.stroke();
    }

    // Brushed titanium rear jet nozzle ring with petal ticks
    ctx.fillStyle = "#334155";
    ctx.strokeStyle = "rgba(203, 213, 225, 0.68)";
    ctx.lineWidth = 0.55;
    ctx.fillRect(-s * 0.115, s * 0.61, s * 0.23, s * 0.075);
    ctx.strokeRect(-s * 0.115, s * 0.61, s * 0.23, s * 0.075);
    return;
  }

  // Default: Strike UAV (Shahed-136 / Geran-2)
  // Authentic pale-composite cropped delta, charcoal dielectric nose cone, avionics hatches,
  // internal wing-root creases, hinged elevons, canted wingtip endplates & MD-550 boxer engine cowl.
  const shahedGrad = ctx.createLinearGradient(-s * 0.78, -s * 0.95, s * 0.78, s * 0.68);
  shahedGrad.addColorStop(0, "#ffffff");
  shahedGrad.addColorStop(0.28, "#f1f5f9");
  shahedGrad.addColorStop(0.62, "#d8e0ea");
  shahedGrad.addColorStop(1, "#94a3b8");
  ctx.fillStyle = isLowTier ? "#e2e8f0" : shahedGrad;
  ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(15, 23, 42, 0.56)";
  ctx.lineWidth = isSelected ? 1.5 : 0.62;

  ctx.beginPath();
  ctx.moveTo(0, -s * 1.02); // Smooth curved ogive warhead dome (never spiky arrow)
  ctx.bezierCurveTo(s * 0.115, -s * 0.76, s * 0.145, -s * 0.50, s * 0.205, -s * 0.30);
  ctx.quadraticCurveTo(s * 0.45, -s * 0.02, s * 0.85, s * 0.40);
  ctx.lineTo(s * 0.85, s * 0.68); // Starboard wingtip endplate
  ctx.lineTo(s * 0.71, s * 0.68);
  ctx.lineTo(s * 0.69, s * 0.49);
  ctx.quadraticCurveTo(s * 0.38, s * 0.45, s * 0.185, s * 0.46);
  ctx.lineTo(s * 0.11, s * 0.63); // Tapered pusher engine nacelle
  ctx.lineTo(-s * 0.11, s * 0.63);
  ctx.lineTo(-s * 0.185, s * 0.46);
  ctx.quadraticCurveTo(-s * 0.38, s * 0.45, -s * 0.69, s * 0.49);
  ctx.lineTo(-s * 0.71, s * 0.68);
  ctx.lineTo(-s * 0.85, s * 0.68); // Port wingtip endplate
  ctx.lineTo(-s * 0.85, s * 0.40);
  ctx.quadraticCurveTo(-s * 0.45, -s * 0.02, -s * 0.205, -s * 0.30);
  ctx.bezierCurveTo(-s * 0.145, -s * 0.50, -s * 0.115, -s * 0.76, 0, -s * 1.02);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Matte-charcoal dielectric warhead nose cap with metallic ring seam
  const noseGrad = ctx.createLinearGradient(-s * 0.10, -s * 0.90, s * 0.10, -s * 0.66);
  noseGrad.addColorStop(0, "#3f3f46");
  noseGrad.addColorStop(0.5, "#18181b");
  noseGrad.addColorStop(1, "#09090b");
  ctx.fillStyle = noseGrad;
  ctx.beginPath();
  ctx.moveTo(0, -s * 1.005);
  ctx.quadraticCurveTo(s * 0.095, -s * 0.78, s * 0.108, -s * 0.65);
  ctx.lineTo(-s * 0.108, -s * 0.65);
  ctx.quadraticCurveTo(-s * 0.095, -s * 0.78, 0, -s * 1.005);
  ctx.closePath();
  ctx.fill();

  if (!isLowTier) {
    // Subtle overhead-port directional wing-root self-shading (starboard half slightly cooler)
    ctx.fillStyle = "rgba(30, 41, 59, 0.12)";
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.64);
    ctx.lineTo(s * 0.205, -s * 0.30);
    ctx.quadraticCurveTo(s * 0.45, -s * 0.02, s * 0.83, s * 0.40);
    ctx.lineTo(s * 0.185, s * 0.46);
    ctx.lineTo(0, s * 0.46);
    ctx.closePath();
    ctx.fill();

    // Sunlit spine specular ridge & port leading-edge bevel
    ctx.strokeStyle = "rgba(255, 255, 255, 0.82)";
    ctx.lineWidth = 0.92;
    ctx.beginPath();
    ctx.moveTo(-s * 0.035, -s * 0.62);
    ctx.lineTo(-s * 0.035, s * 0.45);
    ctx.moveTo(-s * 0.21, -s * 0.28);
    ctx.quadraticCurveTo(-s * 0.45, 0, -s * 0.82, s * 0.39);
    ctx.stroke();

    // Flush avionics/fuel access hatches on blended central fuselage
    ctx.strokeStyle = "rgba(51, 65, 85, 0.36)";
    ctx.lineWidth = 0.5;
    ctx.strokeRect(-s * 0.09, -s * 0.46, s * 0.18, s * 0.20);
    ctx.strokeRect(-s * 0.10, -s * 0.18, s * 0.20, s * 0.24);
    ctx.beginPath();
    ctx.moveTo(-s * 0.135, -s * 0.64);
    ctx.lineTo(s * 0.135, -s * 0.64);
    ctx.stroke();

    // Recessed twin-cylinder MD-550 boxer pusher engine cowl with cooling fin lines
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.62)";
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.roundRect(-s * 0.105, s * 0.47, s * 0.21, s * 0.155, s * 0.032);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = "rgba(203, 213, 225, 0.42)";
    ctx.lineWidth = 0.45;
    ctx.beginPath();
    ctx.moveTo(-s * 0.08, s * 0.51); ctx.lineTo(s * 0.08, s * 0.51);
    ctx.moveTo(-s * 0.08, s * 0.55); ctx.lineTo(s * 0.08, s * 0.55);
    ctx.moveTo(-s * 0.08, s * 0.59); ctx.lineTo(s * 0.08, s * 0.59);
    ctx.stroke();

    // Wing trailing elevon seam lines & twin actuator fairings
    ctx.strokeStyle = "rgba(15, 23, 42, 0.46)";
    ctx.lineWidth = 0.65;
    ctx.beginPath();
    ctx.moveTo(-s * 0.22, s * 0.37);
    ctx.lineTo(-s * 0.66, s * 0.45);
    ctx.moveTo(s * 0.22, s * 0.37);
    ctx.lineTo(s * 0.66, s * 0.45);
    ctx.stroke();
    ctx.fillStyle = "#475569";
    ctx.fillRect(-s * 0.45, s * 0.35, s * 0.036, s * 0.10);
    ctx.fillRect(s * 0.414, s * 0.35, s * 0.036, s * 0.10);
    // Authentic red tactical wingtip endplate accent (replaces neon outline)
    ctx.fillStyle = isSelected ? "#ffffff" : (color || "#ef4444");
    ctx.fillRect(-s * 0.835, s * 0.43, s * 0.052, s * 0.21);
    ctx.fillRect(s * 0.783, s * 0.43, s * 0.052, s * 0.21);
  }

  if (isDetailed && !isLowTier) {
    // Wingtip antenna stubs & inner composite panel spars
    ctx.strokeStyle = "rgba(71, 85, 105, 0.34)";
    ctx.lineWidth = 0.48;
    ctx.beginPath();
    ctx.moveTo(-s * 0.44, s * 0.05);
    ctx.lineTo(-s * 0.74, s * 0.45);
    ctx.moveTo(s * 0.44, s * 0.05);
    ctx.lineTo(s * 0.74, s * 0.45);
    ctx.moveTo(-s * 0.24, -s * 0.22);
    ctx.lineTo(-s * 0.24, s * 0.38);
    ctx.moveTo(s * 0.24, -s * 0.22);
    ctx.lineTo(s * 0.24, s * 0.38);
    ctx.stroke();
  }
}

function getOrBakeSprite(
  variant: GlyphVariant,
  color: string,
  isSelected: boolean,
  isLowTier: boolean
): CachedSprite | null {
  if (typeof document === "undefined") return null;
  const tierTag = isLowTier ? "L" : "H";
  const key = `${variant}:${color}:${isSelected ? 1 : 0}:${tierTag}`;
  const hit = SPRITE_CACHE.get(key);
  if (hit) {
    // Refresh LRU order
    SPRITE_CACHE.delete(key);
    SPRITE_CACHE.set(key, hit);
    return hit;
  }

  // 3x supersampled 40px master sprites for desktop/modern phones (razor-sharp on DPR-3 & high zoom),
  // compact 2x 28px sprites on low-tier devices for minimal RAM & instant startup.
  const canonicalSize = isLowTier ? 28 : 40;
  const dpr = isLowTier ? 2 : 3;
  const logicalHalf = Math.ceil(canonicalSize * 1.38 + 6);
  const pixelDim = Math.ceil(logicalHalf * 2 * dpr);
  const off = document.createElement("canvas");
  off.width = pixelDim;
  off.height = pixelDim;
  const octx = off.getContext("2d");
  if (!octx) return null;

  octx.setTransform(dpr, 0, 0, dpr, logicalHalf * dpr, logicalHalf * dpr);
  drawStaticAirframe(octx, variant, canonicalSize, color, isSelected, isLowTier, !isLowTier);

  if (SPRITE_CACHE.size >= MAX_SPRITE_CACHE) {
    const oldest = SPRITE_CACHE.keys().next().value;
    if (oldest) SPRITE_CACHE.delete(oldest);
  }
  const entry: CachedSprite = { canvas: off, logicalHalf, canonicalSize };
  SPRITE_CACHE.set(key, entry);
  return entry;
}

function drawMachPlume(
  ctx: CanvasRenderingContext2D,
  tailY: number,
  halfWidth: number,
  length: number,
  outerColor: string,
  midColor: string,
  coreColor: string,
  withDiamonds: boolean
): void {
  // Soft radial nozzle heat glow (zero harsh polygon edges)
  const glow = ctx.createRadialGradient(0, tailY + length * 0.14, 0, 0, tailY + length * 0.14, halfWidth * 2.5);
  glow.addColorStop(0, coreColor);
  glow.addColorStop(0.38, midColor);
  glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, tailY + length * 0.14, halfWidth * 2.5, 0, Math.PI * 2);
  ctx.fill();

  // Outer tapered plasma flame gradient
  const flameGrad = ctx.createLinearGradient(0, tailY, 0, tailY + length);
  flameGrad.addColorStop(0, coreColor);
  flameGrad.addColorStop(0.32, midColor);
  flameGrad.addColorStop(0.75, outerColor);
  flameGrad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = flameGrad;
  ctx.beginPath();
  ctx.moveTo(-halfWidth, tailY);
  ctx.quadraticCurveTo(-halfWidth * 0.55, tailY + length * 0.55, 0, tailY + length);
  ctx.quadraticCurveTo(halfWidth * 0.55, tailY + length * 0.55, halfWidth, tailY);
  ctx.closePath();
  ctx.fill();

  if (withDiamonds) {
    // Subtle animated Mach shock diamonds
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
    for (const frac of [0.22, 0.48]) {
      const cy = tailY + length * frac;
      const dx = halfWidth * (0.48 - frac * 0.55);
      const dy = length * 0.11;
      ctx.beginPath();
      ctx.moveTo(0, cy - dy);
      ctx.lineTo(dx, cy);
      ctx.lineTo(0, cy + dy);
      ctx.lineTo(-dx, cy);
      ctx.closePath();
      ctx.fill();
    }
  }
}

/**
 * Renders a bright, unshaded, photorealistic top-down aerial target silhouette at (0, 0) oriented along -Y (0 deg).
 * Uses a zero-allocation supersampled canonical HiDPI sprite cache so pinch-zoom stays silky on phones and 4K screens.
 */
export function renderTacticalGlyph(
  ctx: CanvasRenderingContext2D,
  options: GlyphRenderOptions
): void {
  const {
    size,
    type,
    color,
    isSelected = false,
    model = "",
    speedKmh = 0,
    isLowTier = false,
    zoom = 6,
    timeMs = 0
  } = options;

  ctx.save();

  const isDetailed = zoom >= 7.5 && !isLowTier;
  const s = Math.max(16, Math.min(34, size * 1.06));
  const variant = resolveGlyphVariant(type, model);

  // Subtle selection lock ring strictly when tapped/selected
  if (isSelected) {
    const pulse = 0.5 + 0.5 * Math.sin(timeMs / 240);
    const ringR = s * 1.24 + pulse * 2.4;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.90)";
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Uncategorized contact reticle
  if (variant === "unknown_contact") {
    const pulse = 0.5 + 0.5 * Math.sin(timeMs / 360);
    const r = s * 0.72;

    ctx.beginPath();
    ctx.arc(0, 0, r * (1.15 + pulse * 0.18), 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(245, 158, 11, 0.55)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(245, 158, 11, 0.28)";
    ctx.fill();
    ctx.strokeStyle = isSelected ? "#ffffff" : "#fbbf24";
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.strokeStyle = "#fde68a";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, -r); ctx.lineTo(0, -r * 0.45);
    ctx.moveTo(0, r); ctx.lineTo(0, r * 0.45);
    ctx.moveTo(-r, 0); ctx.lineTo(-r * 0.45, 0);
    ctx.moveTo(r, 0); ctx.lineTo(r * 0.45, 0);
    ctx.stroke();

    ctx.fillStyle = "#f59e0b";
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.17, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // 1. Dynamic volumetric propulsion plumes BEHIND airframe tail (zero flat opaque triangles)
  if (variant === "uav_jet" || variant === "uav_geran5") {
    const baseTailY = variant === "uav_geran5" ? s * 0.78 : s * 0.67;
    const flicker = 1 + 0.16 * Math.sin(timeMs / 82);
    drawMachPlume(
      ctx,
      baseTailY,
      s * 0.105,
      s * 0.56 * flicker,
      "rgba(244, 63, 94, 0.45)",
      "rgba(251, 146, 60, 0.85)",
      "rgba(224, 242, 254, 0.96)",
      !isLowTier
    );
  } else if (variant === "missile_aeroballistic" || variant === "missile_ballistic") {
    const flare = 1 + 0.18 * Math.sin(timeMs / 68);
    drawMachPlume(
      ctx,
      s * 0.89,
      s * 0.11,
      s * 0.50 * flare,
      variant === "missile_aeroballistic" ? "rgba(244, 63, 94, 0.42)" : "rgba(249, 115, 22, 0.42)",
      variant === "missile_aeroballistic" ? "rgba(251, 113, 133, 0.78)" : "rgba(251, 191, 36, 0.80)",
      "rgba(254, 249, 195, 0.94)",
      !isLowTier
    );
  } else if (variant === "missile_cruise") {
    const cFlicker = 1 + 0.12 * Math.sin(timeMs / 95);
    drawMachPlume(
      ctx,
      s * 0.87,
      s * 0.068,
      s * 0.30 * cFlicker,
      "rgba(234, 88, 12, 0.32)",
      "rgba(251, 146, 60, 0.74)",
      "rgba(255, 247, 237, 0.92)",
      false
    );
  } else if ((variant === "aircraft_fighter") && !isLowTier && speedKmh >= 650) {
    const abFlicker = 1 + 0.14 * Math.sin(timeMs / 72);
    for (const nx of [-s * 0.062, s * 0.062]) {
      ctx.save();
      ctx.translate(nx, 0);
      drawMachPlume(
        ctx,
        s * 0.88,
        s * 0.042,
        s * 0.28 * abFlicker,
        "rgba(59, 130, 246, 0.35)",
        "rgba(125, 211, 252, 0.72)",
        "rgba(240, 249, 255, 0.95)",
        false
      );
      ctx.restore();
    }
  }

  // 2. Fast single-drawImage supersampled canonical HiDPI sprite blit
  const sprite = getOrBakeSprite(variant, color, isSelected, isLowTier);
  if (sprite) {
    const prevSmooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in ctx) {
      ctx.imageSmoothingQuality = "high";
    }
    const drawHalf = sprite.logicalHalf * (s / sprite.canonicalSize);
    ctx.drawImage(
      sprite.canvas,
      -drawHalf,
      -drawHalf,
      drawHalf * 2,
      drawHalf * 2
    );
    ctx.imageSmoothingEnabled = prevSmooth;
  } else {
    drawStaticAirframe(ctx, variant, s, color, isSelected, isLowTier, isDetailed);
  }

  // 3. Animated spinning propellers, 5-blade helicopter rotor disc, tail rotor, AWACS sweep & nav beacons
  if (variant === "shahed_prop" || variant === "uav_geran4" || variant === "uav_recon" || variant === "uav_decoy") {
    const propY = s * (variant === "uav_recon" ? -0.93 : variant === "uav_decoy" ? 0.88 : 0.67);
    const bladeLen = s * (0.26 + 0.025 * Math.sin(timeMs / 24));
    ctx.fillStyle = "rgba(226, 232, 240, 0.16)";
    ctx.beginPath();
    ctx.ellipse(0, propY, s * 0.28, s * 0.055, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(248, 250, 252, 0.68)";
    ctx.lineWidth = 0.78;
    ctx.beginPath();
    ctx.moveTo(-bladeLen, propY);
    ctx.lineTo(bladeLen, propY);
    ctx.stroke();
  } else if (variant === "fpv_quad") {
    const spin = ((timeMs / 5) % 360) * (Math.PI / 180);
    let idx = 0;
    for (const [rx, ry] of [
      [-s * 0.61, -s * 0.61],
      [s * 0.61, -s * 0.61],
      [-s * 0.61, s * 0.61],
      [s * 0.61, s * 0.61]
    ]) {
      const a0 = spin + (idx % 2 === 0 ? 0 : Math.PI / 2);
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(a0);
      // Translucent blurred curved prop-wash sectors + tapered composite tips
      ctx.fillStyle = "rgba(226, 232, 240, 0.20)";
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, s * 0.265, -0.42, 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, s * 0.265, Math.PI - 0.42, Math.PI + 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(248, 250, 252, 0.72)";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-s * 0.255, 0);
      ctx.lineTo(s * 0.255, 0);
      ctx.stroke();
      ctx.restore();
      idx++;
    }
  } else if (variant === "helicopter") {
    const rotAngle = ((timeMs / 10) % 360) * (Math.PI / 180);
    ctx.save();
    ctx.translate(0, -s * 0.15);
    // Feathered subtle rotor wash radial gradient so fuselage/cockpit stay crystal-clear
    const washGrad = ctx.createRadialGradient(0, 0, s * 0.10, 0, 0, s * 0.88);
    washGrad.addColorStop(0, "rgba(226, 232, 240, 0.02)");
    washGrad.addColorStop(0.78, "rgba(226, 232, 240, 0.08)");
    washGrad.addColorStop(1, "rgba(226, 232, 240, 0.14)");
    ctx.fillStyle = washGrad;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.88, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(226, 232, 240, 0.16)";
    ctx.lineWidth = 0.7;
    ctx.stroke();

    // 5-blade realistic main rotor with subtle leading blur sector
    ctx.rotate(rotAngle);
    for (let b = 0; b < 5; b++) {
      const a = (b * Math.PI * 2) / 5;
      ctx.save();
      ctx.rotate(a);
      if (!isLowTier) {
        ctx.fillStyle = "rgba(226, 232, 240, 0.14)";
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, s * 0.86, -0.18, 0);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = "rgba(241, 245, 249, 0.80)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(s * 0.08, 0);
      ctx.lineTo(s * 0.87, 0);
      ctx.stroke();
      ctx.restore();
    }
    // Main rotor swashplate hub cap
    ctx.fillStyle = "#1e293b";
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.085, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Animated spinning tail rotor blur
    if (!isLowTier) {
      const tailLen = s * (0.14 + 0.03 * Math.sin(timeMs / 18));
      ctx.strokeStyle = "rgba(241, 245, 249, 0.72)";
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(-s * 0.14, s * 0.88 - tailLen);
      ctx.lineTo(-s * 0.14, s * 0.88 + tailLen);
      ctx.stroke();
    }
  } else if (variant === "aircraft_awacs" && !isLowTier) {
    // Rotating live radar sweep glint on AWACS rotodome
    const sweepAngle = ((timeMs / 14) % 360) * (Math.PI / 180);
    ctx.save();
    ctx.translate(0, s * 0.14);
    ctx.rotate(sweepAngle);
    const sweepGrad = ctx.createLinearGradient(0, -s * 0.34, 0, s * 0.34);
    sweepGrad.addColorStop(0, "rgba(56, 189, 248, 0.0)");
    sweepGrad.addColorStop(0.5, "rgba(56, 189, 248, 0.45)");
    sweepGrad.addColorStop(1, "rgba(56, 189, 248, 0.0)");
    ctx.fillStyle = sweepGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, s * 0.35, -0.35, 0.35);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Subtle authentic wingtip navigation beacons (port red / starboard green + periodic white strobe)
  if (!isLowTier && (variant === "aircraft_fighter" || variant === "aircraft_awacs" || variant === "helicopter")) {
    const navX = variant === "helicopter" ? s * 0.54 : s * 0.96;
    const navY = variant === "helicopter" ? s * 0.025 : s * 0.21;
    const r = Math.max(1.05, s * 0.040);
    ctx.fillStyle = "rgba(239, 68, 68, 0.95)";
    ctx.beginPath();
    ctx.arc(-navX, navY, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(34, 197, 94, 0.95)";
    ctx.beginPath();
    ctx.arc(navX, navY, r, 0, Math.PI * 2);
    ctx.fill();

    // Soft white anti-collision strobe pulse every ~1.8s
    const phase = timeMs % 1800;
    if (phase < 110) {
      const a = 1 - phase / 110;
      ctx.fillStyle = `rgba(255, 255, 255, ${(0.95 * a).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(0, variant === "helicopter" ? s * 0.91 : s * 0.80, r * 1.45, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}
