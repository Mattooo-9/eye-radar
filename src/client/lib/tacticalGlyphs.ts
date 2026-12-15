// src/client/lib/tacticalGlyphs.ts
// Photorealistic top-down miniature aerospace silhouettes oriented strictly nose-forward (-Y = 0 deg),
// backed by a 3x HiDPI offscreen sprite cache with detached ground shadow silhouettes and physical
// metallic/composite shading for silky 60/120 FPS rendering on budget phones and desktops.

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
}

const SPRITE_CACHE = new Map<string, CachedSprite>();
const MAX_SPRITE_CACHE = 96;

function resolveGlyphVariant(type: string, model: string): GlyphVariant {
  if (type === "aircraft") {
    return /E-3|E-7|SENTRY|AWACS|ДРЛВ/i.test(model) ? "aircraft_awacs" : "aircraft_fighter";
  }
  if (type === "munition") {
    if (/кинджал|циркон|аеробаліст|kinzhal|zircon|aeroballistic|х-47/i.test(model)) {
      return "missile_aeroballistic";
    }
    return /баліст|іскандер|ballistic|iskander|kn-23/i.test(model)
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
  if (!isLowTier) {
    ctx.shadowColor = "rgba(2, 6, 23, 0.56)";
    ctx.shadowBlur = isDetailed ? 5.5 : 4.0;
    ctx.shadowOffsetX = s * 0.10;
    ctx.shadowOffsetY = s * 0.16;
  }

  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  if (variant === "aircraft_fighter" || variant === "aircraft_awacs") {
    // Swept-wing jet fighter / NATO AWACS (smooth blended LERX, dorsal airframe, glass bubble canopy)
    const bodyGrad = ctx.createLinearGradient(-s * 0.9, -s * 0.6, s * 0.9, s * 0.8);
    bodyGrad.addColorStop(0, "#e2e8f0");
    bodyGrad.addColorStop(0.38, "#94a3b8");
    bodyGrad.addColorStop(0.75, "#475569");
    bodyGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = isLowTier ? "#64748b" : bodyGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(226, 232, 240, 0.42)";
    ctx.lineWidth = isSelected ? 1.4 : 0.75;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.bezierCurveTo(s * 0.11, -s * 0.82, s * 0.16, -s * 0.55, s * 0.23, -s * 0.30);
    ctx.quadraticCurveTo(s * 0.27, -s * 0.18, s * 0.98, s * 0.14);
    ctx.lineTo(s * 0.98, s * 0.30);
    ctx.lineTo(s * 0.23, s * 0.13);
    ctx.lineTo(s * 0.20, s * 0.50);
    ctx.lineTo(s * 0.52, s * 0.79);
    ctx.lineTo(s * 0.50, s * 0.93);
    ctx.lineTo(s * 0.17, s * 0.77);
    ctx.lineTo(s * 0.09, s * 0.89);
    ctx.lineTo(0, s * 0.81);
    ctx.lineTo(-s * 0.09, s * 0.89);
    ctx.lineTo(-s * 0.17, s * 0.77);
    ctx.lineTo(-s * 0.50, s * 0.93);
    ctx.lineTo(-s * 0.52, s * 0.79);
    ctx.lineTo(-s * 0.20, s * 0.50);
    ctx.lineTo(-s * 0.23, s * 0.13);
    ctx.lineTo(-s * 0.98, s * 0.30);
    ctx.lineTo(-s * 0.98, s * 0.14);
    ctx.quadraticCurveTo(-s * 0.27, -s * 0.18, -s * 0.23, -s * 0.30);
    ctx.bezierCurveTo(-s * 0.16, -s * 0.55, -s * 0.11, -s * 0.82, 0, -s * 1.05);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Dielectric radome cone
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.04);
    ctx.quadraticCurveTo(s * 0.08, -s * 0.84, s * 0.075, -s * 0.75);
    ctx.lineTo(-s * 0.075, -s * 0.75);
    ctx.quadraticCurveTo(-s * 0.08, -s * 0.84, 0, -s * 1.04);
    ctx.closePath();
    ctx.fill();

    // Tinted glass bubble canopy + specular reflection
    const canopyGrad = ctx.createLinearGradient(-s * 0.06, -s * 0.70, s * 0.06, -s * 0.32);
    canopyGrad.addColorStop(0, "#38bdf8");
    canopyGrad.addColorStop(0.55, "#0369a1");
    canopyGrad.addColorStop(1, "#0f172a");
    ctx.fillStyle = canopyGrad;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.50, s * 0.068, s * 0.20, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(224, 242, 254, 0.78)";
    ctx.beginPath();
    ctx.ellipse(-s * 0.018, -s * 0.55, s * 0.022, s * 0.10, -0.08, 0, Math.PI * 2);
    ctx.fill();

    if (!isLowTier) {
      // Sunlit wing & fuselage seams + twin jet tailcones
      ctx.strokeStyle = "rgba(248, 250, 252, 0.48)";
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(-s * 0.12, -s * 0.36);
      ctx.lineTo(-s * 0.90, s * 0.16);
      ctx.moveTo(-s * 0.12, s * 0.42);
      ctx.lineTo(-s * 0.14, s * 0.78);
      ctx.moveTo(s * 0.12, s * 0.42);
      ctx.lineTo(s * 0.14, s * 0.78);
      ctx.stroke();

      ctx.fillStyle = "#090d16";
      ctx.beginPath();
      ctx.roundRect(-s * 0.10, s * 0.76, s * 0.07, s * 0.13, 1.2);
      ctx.roundRect(s * 0.03, s * 0.76, s * 0.07, s * 0.13, 1.2);
      ctx.fill();
    }

    if (variant === "aircraft_awacs") {
      const dishGrad = ctx.createRadialGradient(-s * 0.08, s * 0.08, s * 0.04, 0, s * 0.15, s * 0.36);
      dishGrad.addColorStop(0, "#334155");
      dishGrad.addColorStop(1, "#0f172a");
      ctx.fillStyle = dishGrad;
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.arc(0, s * 0.15, s * 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(-s * 0.24, s * 0.12, s * 0.48, s * 0.06);
    }
    return;
  }

  if (variant === "missile_aeroballistic") {
    // Kh-47M2 Kinzhal / Zircon: smooth titanium ogive lifting-body fuselage + glowing thermal cone + subtle crimson rim
    const bodyGrad = ctx.createLinearGradient(-s * 0.24, 0, s * 0.24, 0);
    bodyGrad.addColorStop(0, "#334155");
    bodyGrad.addColorStop(0.32, "#cbd5e1");
    bodyGrad.addColorStop(0.62, "#64748b");
    bodyGrad.addColorStop(1, "#0f172a");
    ctx.fillStyle = isLowTier ? "#334155" : bodyGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(244, 63, 94, 0.55)";
    ctx.lineWidth = isSelected ? 1.4 : 0.75;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.15);
    ctx.bezierCurveTo(s * 0.10, -s * 0.85, s * 0.15, -s * 0.56, s * 0.16, -s * 0.18);
    ctx.lineTo(s * 0.21, s * 0.36);
    ctx.lineTo(s * 0.52, s * 0.78);
    ctx.lineTo(s * 0.50, s * 0.92);
    ctx.lineTo(s * 0.17, s * 0.80);
    ctx.lineTo(s * 0.11, s * 0.89);
    ctx.lineTo(-s * 0.11, s * 0.89);
    ctx.lineTo(-s * 0.17, s * 0.80);
    ctx.lineTo(-s * 0.50, s * 0.92);
    ctx.lineTo(-s * 0.52, s * 0.78);
    ctx.lineTo(-s * 0.21, s * 0.36);
    ctx.lineTo(-s * 0.16, -s * 0.18);
    ctx.bezierCurveTo(-s * 0.15, -s * 0.56, -s * 0.10, -s * 0.85, 0, -s * 1.15);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // White-silver plasma-shielded nose cone
    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.12);
    ctx.quadraticCurveTo(s * 0.08, -s * 0.82, s * 0.09, -s * 0.62);
    ctx.lineTo(-s * 0.09, -s * 0.62);
    ctx.quadraticCurveTo(-s * 0.08, -s * 0.82, 0, -s * 1.12);
    ctx.closePath();
    ctx.fill();

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(-s * 0.04, -s * 0.60);
      ctx.lineTo(-s * 0.04, s * 0.78);
      ctx.stroke();
      ctx.fillStyle = "#090d16";
      ctx.fillRect(-s * 0.10, s * 0.82, s * 0.20, s * 0.09);
    }
    return;
  }

  if (variant === "missile_ballistic") {
    // Iskander-M / KN-23: smooth 3D brushed steel booster cylinder + dark graphite MaRV cone + cropped control fins
    const cylGrad = ctx.createLinearGradient(-s * 0.20, 0, s * 0.20, 0);
    cylGrad.addColorStop(0, "#475569");
    cylGrad.addColorStop(0.32, "#f8fafc");
    cylGrad.addColorStop(0.65, "#94a3b8");
    cylGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = isLowTier ? "#94a3b8" : cylGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(249, 115, 22, 0.50)";
    ctx.lineWidth = isSelected ? 1.4 : 0.75;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.08);
    ctx.quadraticCurveTo(s * 0.16, -s * 0.78, s * 0.17, -s * 0.52);
    ctx.lineTo(s * 0.18, s * 0.44);
    ctx.lineTo(s * 0.48, s * 0.76);
    ctx.lineTo(s * 0.47, s * 0.90);
    ctx.lineTo(s * 0.16, s * 0.78);
    ctx.lineTo(s * 0.12, s * 0.88);
    ctx.lineTo(-s * 0.12, s * 0.88);
    ctx.lineTo(-s * 0.16, s * 0.78);
    ctx.lineTo(-s * 0.47, s * 0.90);
    ctx.lineTo(-s * 0.48, s * 0.76);
    ctx.lineTo(-s * 0.18, s * 0.44);
    ctx.lineTo(-s * 0.17, -s * 0.52);
    ctx.quadraticCurveTo(-s * 0.16, -s * 0.78, 0, -s * 1.08);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Graphite reentry warhead section
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.06);
    ctx.quadraticCurveTo(s * 0.13, -s * 0.78, s * 0.14, -s * 0.56);
    ctx.lineTo(-s * 0.14, -s * 0.56);
    ctx.quadraticCurveTo(-s * 0.13, -s * 0.78, 0, -s * 1.06);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(220, 38, 38, 0.85)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(-s * 0.16, -s * 0.24);
    ctx.lineTo(s * 0.16, -s * 0.24);
    ctx.stroke();
    return;
  }

  if (variant === "missile_cruise") {
    // Kh-101 / Kalibr: faceted metallic fuselage with rounded seeker nose, airfoil-swept folding mid-wings & tail
    const cylGrad = ctx.createLinearGradient(-s * 0.16, 0, s * 0.16, 0);
    cylGrad.addColorStop(0, "#475569");
    cylGrad.addColorStop(0.35, "#f1f5f9");
    cylGrad.addColorStop(0.68, "#94a3b8");
    cylGrad.addColorStop(1, "#334155");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : cylGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(251, 146, 60, 0.45)";
    ctx.lineWidth = isSelected ? 1.4 : 0.7;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.04);
    ctx.bezierCurveTo(s * 0.10, -s * 0.90, s * 0.12, -s * 0.66, s * 0.12, -s * 0.14);
    ctx.quadraticCurveTo(s * 0.20, -s * 0.04, s * 0.85, s * 0.22);
    ctx.lineTo(s * 0.84, s * 0.34);
    ctx.lineTo(s * 0.13, s * 0.15);
    ctx.lineTo(s * 0.11, s * 0.65);
    ctx.lineTo(s * 0.40, s * 0.86);
    ctx.lineTo(s * 0.39, s * 0.95);
    ctx.lineTo(s * 0.08, s * 0.84);
    ctx.lineTo(0, s * 0.88);
    ctx.lineTo(-s * 0.08, s * 0.84);
    ctx.lineTo(-s * 0.39, s * 0.95);
    ctx.lineTo(-s * 0.40, s * 0.86);
    ctx.lineTo(-s * 0.11, s * 0.65);
    ctx.lineTo(-s * 0.13, s * 0.15);
    ctx.lineTo(-s * 0.84, s * 0.34);
    ctx.lineTo(-s * 0.85, s * 0.22);
    ctx.quadraticCurveTo(-s * 0.20, -s * 0.04, -s * 0.12, -s * 0.14);
    ctx.bezierCurveTo(-s * 0.12, -s * 0.66, -s * 0.10, -s * 0.90, 0, -s * 1.04);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    if (!isLowTier) {
      // Dark optical nose sensor lens + sunlit spine glint + wing chord seams
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.arc(0, -s * 0.82, s * 0.055, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(-s * 0.03, -s * 0.72);
      ctx.lineTo(-s * 0.03, s * 0.62);
      ctx.stroke();
      ctx.strokeStyle = "rgba(71, 85, 105, 0.55)";
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(-s * 0.16, s * 0.08);
      ctx.lineTo(-s * 0.78, s * 0.30);
      ctx.moveTo(s * 0.16, s * 0.08);
      ctx.lineTo(s * 0.78, s * 0.30);
      ctx.stroke();
    }
    return;
  }

  if (variant === "kab_bomb") {
    // Guided glide bomb (КАБ / УМПК): matte olive-drab warhead + brushed silver UMPK glide wing kit
    const wingGrad = ctx.createLinearGradient(-s * 0.8, 0, s * 0.8, s * 0.3);
    wingGrad.addColorStop(0, "#94a3b8");
    wingGrad.addColorStop(0.5, "#e2e8f0");
    wingGrad.addColorStop(1, "#64748b");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : wingGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(51, 65, 85, 0.85)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(-s * 0.16, -s * 0.14);
    ctx.lineTo(-s * 0.86, s * 0.17);
    ctx.lineTo(-s * 0.84, s * 0.32);
    ctx.lineTo(-s * 0.16, s * 0.12);
    ctx.lineTo(s * 0.16, s * 0.12);
    ctx.lineTo(s * 0.84, s * 0.32);
    ctx.lineTo(s * 0.86, s * 0.17);
    ctx.lineTo(s * 0.16, -s * 0.14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const bodyGrad = ctx.createLinearGradient(-s * 0.22, 0, s * 0.22, 0);
    bodyGrad.addColorStop(0, "#2f3827");
    bodyGrad.addColorStop(0.45, "#657452");
    bodyGrad.addColorStop(1, "#242b1d");
    ctx.fillStyle = isLowTier ? "#4d5d3f" : bodyGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(234, 179, 8, 0.55)";
    ctx.lineWidth = isSelected ? 1.4 : 0.75;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.90);
    ctx.bezierCurveTo(s * 0.16, -s * 0.74, s * 0.21, -s * 0.52, s * 0.21, s * 0.56);
    ctx.lineTo(s * 0.38, s * 0.80);
    ctx.lineTo(s * 0.38, s * 0.88);
    ctx.lineTo(-s * 0.38, s * 0.88);
    ctx.lineTo(-s * 0.38, s * 0.80);
    ctx.lineTo(-s * 0.21, s * 0.56);
    ctx.bezierCurveTo(-s * 0.21, -s * 0.52, -s * 0.16, -s * 0.74, 0, -s * 0.90);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.fillStyle = "#d4d4d8";
    ctx.beginPath();
    ctx.arc(0, -s * 0.84, s * 0.05, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (variant === "fpv_quad") {
    ctx.strokeStyle = isSelected ? "#ffffff" : "#334155";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(-s * 0.60, -s * 0.60);
    ctx.lineTo(s * 0.60, s * 0.60);
    ctx.moveTo(s * 0.60, -s * 0.60);
    ctx.lineTo(-s * 0.60, s * 0.60);
    ctx.stroke();

    ctx.fillStyle = "#1e293b";
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(192, 132, 252, 0.65)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.roundRect(-s * 0.18, -s * 0.26, s * 0.36, s * 0.52, s * 0.08);
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.fillStyle = "rgba(30, 41, 59, 0.42)";
    ctx.strokeStyle = "rgba(192, 132, 252, 0.55)";
    ctx.lineWidth = 0.85;
    for (const [rx, ry] of [
      [-s * 0.60, -s * 0.60],
      [s * 0.60, -s * 0.60],
      [-s * 0.60, s * 0.60],
      [s * 0.60, s * 0.60]
    ]) {
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    return;
  }

  if (variant === "helicopter") {
    // Olive-slate helicopter with stub wings, sculpted teardrop cabin, twin turbine cowls & horizontal stabilizer
    const heliGrad = ctx.createLinearGradient(-s * 0.24, -s * 0.6, s * 0.24, s * 0.6);
    heliGrad.addColorStop(0, "#64748b");
    heliGrad.addColorStop(0.5, "#3f4a56");
    heliGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = isLowTier ? "#374151" : heliGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(203, 213, 225, 0.38)";
    ctx.lineWidth = isSelected ? 1.4 : 0.75;

    // Stub weapon wings
    ctx.beginPath();
    ctx.moveTo(-s * 0.54, -s * 0.05);
    ctx.lineTo(s * 0.54, -s * 0.05);
    ctx.lineTo(s * 0.46, s * 0.10);
    ctx.lineTo(-s * 0.46, s * 0.10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Sculpted fuselage pod
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.15, s * 0.23, s * 0.46, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Tapered tail boom & stabilizer
    ctx.beginPath();
    ctx.moveTo(-s * 0.08, s * 0.28);
    ctx.lineTo(s * 0.08, s * 0.28);
    ctx.lineTo(s * 0.045, s * 0.88);
    ctx.lineTo(s * 0.26, s * 0.84);
    ctx.lineTo(s * 0.25, s * 0.93);
    ctx.lineTo(-s * 0.25, s * 0.93);
    ctx.lineTo(-s * 0.26, s * 0.84);
    ctx.lineTo(-s * 0.045, s * 0.88);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Glazed greenhouse canopy + twin overhead engine nacelles
    const glassGrad = ctx.createLinearGradient(-s * 0.12, -s * 0.50, s * 0.12, -s * 0.22);
    glassGrad.addColorStop(0, "#38bdf8");
    glassGrad.addColorStop(0.5, "#0c4a6e");
    glassGrad.addColorStop(1, "#020617");
    ctx.fillStyle = glassGrad;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.37, s * 0.15, s * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
    if (!isLowTier) {
      ctx.fillStyle = "rgba(186, 230, 253, 0.70)";
      ctx.beginPath();
      ctx.ellipse(-s * 0.04, -s * 0.41, s * 0.05, s * 0.09, -0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#1e293b";
      ctx.beginPath();
      ctx.roundRect(-s * 0.14, -s * 0.14, s * 0.11, s * 0.22, s * 0.04);
      ctx.roundRect(s * 0.03, -s * 0.14, s * 0.11, s * 0.22, s * 0.04);
      ctx.fill();
    }
    return;
  }

  if (variant === "uav_recon") {
    // High-aspect composite recon UAV (Orlan-10 / Supercam / ZALA): light sky-gray airfoil wings + dark EO/IR glass ball
    const wingGrad = ctx.createLinearGradient(-s, -s * 0.2, s, s * 0.3);
    wingGrad.addColorStop(0, "#f8fafc");
    wingGrad.addColorStop(0.45, "#cbd5e1");
    wingGrad.addColorStop(1, "#64748b");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : wingGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(71, 85, 105, 0.72)";
    ctx.lineWidth = isSelected ? 1.4 : 0.75;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.90);
    ctx.quadraticCurveTo(s * 0.10, -s * 0.70, s * 0.10, -s * 0.18);
    ctx.quadraticCurveTo(s * 0.55, -s * 0.15, s * 1.06, -s * 0.07);
    ctx.lineTo(s * 1.04, s * 0.06);
    ctx.lineTo(s * 0.09, s * 0.07);
    ctx.lineTo(s * 0.07, s * 0.63);
    ctx.lineTo(s * 0.38, s * 0.69);
    ctx.lineTo(s * 0.37, s * 0.81);
    ctx.lineTo(0, s * 0.76);
    ctx.lineTo(-s * 0.37, s * 0.81);
    ctx.lineTo(-s * 0.38, s * 0.69);
    ctx.lineTo(-s * 0.07, s * 0.63);
    ctx.lineTo(-s * 0.09, s * 0.07);
    ctx.lineTo(-s * 1.04, s * 0.06);
    ctx.lineTo(-s * 1.06, -s * 0.07);
    ctx.quadraticCurveTo(-s * 0.55, -s * 0.15, -s * 0.10, -s * 0.18);
    ctx.quadraticCurveTo(-s * 0.10, -s * 0.70, 0, -s * 0.90);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(0, -s * 0.54, s * 0.082, 0, Math.PI * 2);
    ctx.fill();
    if (!isLowTier) {
      ctx.fillStyle = "rgba(186, 230, 253, 0.78)";
      ctx.beginPath();
      ctx.arc(-s * 0.025, -s * 0.565, s * 0.028, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "uav_geran5") {
    // Geran-5: elongated streamlined dark graphite jet-strike fuselage with swept wings & V-tail stabilizers
    const g5Grad = ctx.createLinearGradient(-s * 0.75, -s * 1.0, s * 0.75, s * 0.8);
    g5Grad.addColorStop(0, "#64748b");
    g5Grad.addColorStop(0.3, "#1f2937");
    g5Grad.addColorStop(0.75, "#0f172a");
    g5Grad.addColorStop(1, "#030712");
    ctx.fillStyle = isLowTier ? "#111827" : g5Grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(244, 63, 94, 0.70)";
    ctx.lineWidth = isSelected ? 1.45 : 0.85;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.12);
    ctx.bezierCurveTo(s * 0.08, -s * 0.82, s * 0.11, -s * 0.42, s * 0.14, -s * 0.08);
    ctx.lineTo(s * 0.90, s * 0.34);
    ctx.lineTo(s * 0.88, s * 0.50);
    ctx.lineTo(s * 0.14, s * 0.32);
    ctx.lineTo(s * 0.14, s * 0.60);
    ctx.lineTo(s * 0.40, s * 0.82);
    ctx.lineTo(s * 0.36, s * 0.92);
    ctx.lineTo(s * 0.10, s * 0.76);
    ctx.lineTo(-s * 0.10, s * 0.76);
    ctx.lineTo(-s * 0.36, s * 0.92);
    ctx.lineTo(-s * 0.40, s * 0.82);
    ctx.lineTo(-s * 0.14, s * 0.60);
    ctx.lineTo(-s * 0.14, s * 0.32);
    ctx.lineTo(-s * 0.88, s * 0.50);
    ctx.lineTo(-s * 0.90, s * 0.34);
    ctx.lineTo(-s * 0.14, -s * 0.08);
    ctx.bezierCurveTo(-s * 0.11, -s * 0.42, -s * 0.08, -s * 0.82, 0, -s * 1.12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.strokeStyle = "rgba(248, 250, 252, 0.55)";
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.96);
    ctx.lineTo(0, s * 0.72);
    ctx.stroke();
    return;
  }

  if (variant === "uav_geran4") {
    // Geran-4: widened heavy composite delta with olive-charcoal armored nose, dual pod wingtips & pusher cowling
    const g4Grad = ctx.createLinearGradient(-s * 0.8, -s * 0.95, s * 0.8, s * 0.7);
    g4Grad.addColorStop(0, "#78716c");
    g4Grad.addColorStop(0.32, "#44403c");
    g4Grad.addColorStop(0.75, "#292524");
    g4Grad.addColorStop(1, "#1c1917");
    ctx.fillStyle = isLowTier ? "#44403c" : g4Grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(251, 146, 60, 0.55)";
    ctx.lineWidth = isSelected ? 1.45 : 0.85;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.bezierCurveTo(s * 0.13, -s * 0.74, s * 0.19, -s * 0.46, s * 0.25, -s * 0.22);
    ctx.quadraticCurveTo(s * 0.52, s * 0.02, s * 0.94, s * 0.38);
    ctx.lineTo(s * 0.94, s * 0.70);
    ctx.lineTo(s * 0.76, s * 0.70);
    ctx.lineTo(s * 0.74, s * 0.50);
    ctx.lineTo(s * 0.22, s * 0.48);
    ctx.lineTo(s * 0.14, s * 0.66);
    ctx.lineTo(-s * 0.14, s * 0.66);
    ctx.lineTo(-s * 0.22, s * 0.48);
    ctx.lineTo(-s * 0.74, s * 0.50);
    ctx.lineTo(-s * 0.76, s * 0.70);
    ctx.lineTo(-s * 0.94, s * 0.70);
    ctx.lineTo(-s * 0.94, s * 0.38);
    ctx.quadraticCurveTo(-s * 0.52, s * 0.02, -s * 0.25, -s * 0.22);
    ctx.bezierCurveTo(-s * 0.19, -s * 0.46, -s * 0.13, -s * 0.74, 0, -s * 1.05);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.fillStyle = "#f97316";
    ctx.fillRect(-s * 0.88, s * 0.42, s * 0.06, s * 0.22);
    ctx.fillRect(s * 0.82, s * 0.42, s * 0.06, s * 0.22);
    return;
  }

  if (variant === "uav_decoy") {
    // Gerbera / Parodiya / Molniya: lightweight light-gray slender fuselage with swept mid-wings
    ctx.fillStyle = "#cbd5e1";
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(100, 116, 139, 0.75)";
    ctx.lineWidth = isSelected ? 1.4 : 0.8;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.96);
    ctx.lineTo(s * 0.09, -s * 0.32);
    ctx.lineTo(s * 0.96, s * 0.14);
    ctx.lineTo(s * 0.94, s * 0.28);
    ctx.lineTo(s * 0.08, s * 0.16);
    ctx.lineTo(s * 0.07, s * 0.68);
    ctx.lineTo(s * 0.30, s * 0.78);
    ctx.lineTo(s * 0.28, s * 0.86);
    ctx.lineTo(-s * 0.28, s * 0.86);
    ctx.lineTo(-s * 0.30, s * 0.78);
    ctx.lineTo(-s * 0.07, s * 0.68);
    ctx.lineTo(-s * 0.08, s * 0.16);
    ctx.lineTo(-s * 0.94, s * 0.28);
    ctx.lineTo(-s * 0.96, s * 0.14);
    ctx.lineTo(-s * 0.09, -s * 0.32);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    return;
  }

  if (variant === "uav_jet") {
    // Jet-powered Strike UAV (Shahed-238 / Geran-3):
    // Realistic matte obsidian stealth carbon blended delta + curved ogive nose + side ducts + metallic exhaust cowl
    const carbonGrad = ctx.createLinearGradient(-s * 0.7, -s * 0.9, s * 0.7, s * 0.7);
    carbonGrad.addColorStop(0, "#475569");
    carbonGrad.addColorStop(0.28, "#1e293b");
    carbonGrad.addColorStop(0.70, "#111827");
    carbonGrad.addColorStop(1, "#09090b");
    ctx.fillStyle = isLowTier ? "#18181b" : carbonGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(244, 63, 94, 0.52)";
    ctx.lineWidth = isSelected ? 1.4 : 0.75;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.bezierCurveTo(s * 0.11, -s * 0.78, s * 0.15, -s * 0.45, s * 0.25, -s * 0.18);
    ctx.quadraticCurveTo(s * 0.45, s * 0.08, s * 0.86, s * 0.42);
    ctx.lineTo(s * 0.86, s * 0.66);
    ctx.lineTo(s * 0.71, s * 0.66);
    ctx.lineTo(s * 0.69, s * 0.48);
    ctx.quadraticCurveTo(s * 0.36, s * 0.44, s * 0.21, s * 0.47);
    ctx.lineTo(s * 0.15, s * 0.67);
    ctx.lineTo(-s * 0.15, s * 0.67);
    ctx.lineTo(-s * 0.21, s * 0.47);
    ctx.quadraticCurveTo(-s * 0.36, s * 0.44, -s * 0.69, s * 0.48);
    ctx.lineTo(-s * 0.71, s * 0.66);
    ctx.lineTo(-s * 0.86, s * 0.66);
    ctx.lineTo(-s * 0.86, s * 0.42);
    ctx.quadraticCurveTo(-s * 0.45, s * 0.08, -s * 0.25, -s * 0.18);
    ctx.bezierCurveTo(-s * 0.15, -s * 0.45, -s * 0.11, -s * 0.78, 0, -s * 1.05);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Sunlit fuselage spine highlight + twin intake scoops + flush dorsal turbine duct + brushed nozzle ring
    ctx.strokeStyle = "rgba(226, 232, 240, 0.52)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-s * 0.03, -s * 0.88);
    ctx.lineTo(-s * 0.03, s * 0.50);
    ctx.stroke();

    if (!isLowTier) {
      ctx.fillStyle = "#020617";
      ctx.beginPath();
      ctx.ellipse(0, s * 0.14, s * 0.085, s * 0.15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
      ctx.lineWidth = 0.7;
      ctx.stroke();

      ctx.strokeStyle = "rgba(226, 232, 240, 0.30)";
      ctx.beginPath();
      ctx.moveTo(-s * 0.26, -s * 0.14);
      ctx.lineTo(-s * 0.82, s * 0.41);
      ctx.moveTo(-s * 0.28, s * 0.36);
      ctx.lineTo(-s * 0.66, s * 0.46);
      ctx.moveTo(s * 0.28, s * 0.36);
      ctx.lineTo(s * 0.66, s * 0.46);
      ctx.stroke();
    }

    // Metallic titanium rear jet nozzle ring
    ctx.fillStyle = "#64748b";
    ctx.fillRect(-s * 0.11, s * 0.61, s * 0.22, s * 0.07);
    return;
  }

  // Default: Strike UAV (Shahed-136 / Geran-2)
  // Photorealistic composite matte slate-gray blended cropped delta with smooth curved nose cone,
  // sculpted wingtip vertical endplates, rear pusher cowling & realistic composite panel lines (zero loud arcade outline)
  const shahedGrad = ctx.createLinearGradient(-s * 0.75, -s * 0.95, s * 0.75, s * 0.65);
  shahedGrad.addColorStop(0, "#9ca3af");
  shahedGrad.addColorStop(0.28, "#64748b");
  shahedGrad.addColorStop(0.68, "#334155");
  shahedGrad.addColorStop(1, "#1e293b");
  ctx.fillStyle = isLowTier ? "#475569" : shahedGrad;
  const subtleRim = color && isSelected ? "#ffffff" : "rgba(226, 232, 240, 0.36)";
  ctx.strokeStyle = subtleRim;
  ctx.lineWidth = isSelected ? 1.45 : 0.75;

  ctx.beginPath();
  ctx.moveTo(0, -s * 1.02); // Smooth curved ogive warhead tip
  ctx.bezierCurveTo(s * 0.11, -s * 0.76, s * 0.14, -s * 0.50, s * 0.20, -s * 0.30);
  ctx.quadraticCurveTo(s * 0.44, -s * 0.02, s * 0.84, s * 0.40);
  ctx.lineTo(s * 0.84, s * 0.67); // Starboard wingtip endplate
  ctx.lineTo(s * 0.71, s * 0.67);
  ctx.lineTo(s * 0.69, s * 0.49);
  ctx.quadraticCurveTo(s * 0.38, s * 0.45, s * 0.18, s * 0.46);
  ctx.lineTo(s * 0.10, s * 0.62); // Tapered pusher engine nacelle
  ctx.lineTo(-s * 0.10, s * 0.62);
  ctx.lineTo(-s * 0.18, s * 0.46);
  ctx.quadraticCurveTo(-s * 0.38, s * 0.45, -s * 0.69, s * 0.49);
  ctx.lineTo(-s * 0.71, s * 0.67);
  ctx.lineTo(-s * 0.84, s * 0.67); // Port wingtip endplate
  ctx.lineTo(-s * 0.84, s * 0.40);
  ctx.quadraticCurveTo(-s * 0.44, -s * 0.02, -s * 0.20, -s * 0.30);
  ctx.bezierCurveTo(-s * 0.14, -s * 0.50, -s * 0.11, -s * 0.76, 0, -s * 1.02);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent";
  // Dark dielectric warhead nose cap
  ctx.fillStyle = "#18181b";
  ctx.beginPath();
  ctx.moveTo(0, -s * 1.00);
  ctx.quadraticCurveTo(s * 0.09, -s * 0.78, s * 0.10, -s * 0.66);
  ctx.lineTo(-s * 0.10, -s * 0.66);
  ctx.quadraticCurveTo(-s * 0.09, -s * 0.78, 0, -s * 1.00);
  ctx.closePath();
  ctx.fill();

  if (!isLowTier) {
    // Cylindrical blended fuselage spine highlight + port wingtip sunlit leading bevel + rear engine cowl
    ctx.strokeStyle = "rgba(241, 245, 249, 0.52)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-s * 0.03, -s * 0.64);
    ctx.lineTo(-s * 0.03, s * 0.45);
    ctx.moveTo(-s * 0.21, -s * 0.28);
    ctx.quadraticCurveTo(-s * 0.44, 0, -s * 0.82, s * 0.39);
    ctx.stroke();

    // Recessed brushed pusher engine cowl housing
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.roundRect(-s * 0.09, s * 0.47, s * 0.18, s * 0.15, s * 0.03);
    ctx.fill();
    ctx.stroke();

    // Wing trailing elevon seam lines
    ctx.strokeStyle = "rgba(15, 23, 42, 0.48)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(-s * 0.22, s * 0.37);
    ctx.lineTo(-s * 0.66, s * 0.45);
    ctx.moveTo(s * 0.22, s * 0.37);
    ctx.lineTo(s * 0.66, s * 0.45);
    ctx.stroke();
  }

  if (isDetailed) {
    ctx.strokeStyle = "rgba(226, 232, 240, 0.38)";
    ctx.lineWidth = 0.65;
    ctx.beginPath();
    ctx.moveTo(-s * 0.12, -s * 0.54);
    ctx.lineTo(s * 0.12, -s * 0.54);
    ctx.moveTo(-s * 0.44, s * 0.06);
    ctx.lineTo(-s * 0.75, s * 0.44);
    ctx.moveTo(s * 0.44, s * 0.06);
    ctx.lineTo(s * 0.75, s * 0.44);
    ctx.stroke();
  }
}

function getOrBakeSprite(
  variant: GlyphVariant,
  quantizedSize: number,
  color: string,
  isSelected: boolean,
  isLowTier: boolean,
  isDetailed: boolean
): CachedSprite | null {
  if (typeof document === "undefined") return null;
  const key = `${variant}:${quantizedSize}:${color}:${isSelected ? 1 : 0}:${isLowTier ? 1 : 0}:${isDetailed ? "hi" : "std"}`;
  const hit = SPRITE_CACHE.get(key);
  if (hit) return hit;

  const dpr = isLowTier ? 1.5 : isDetailed ? 3 : 2.5;
  const logicalHalf = Math.ceil(quantizedSize * 1.65 + 8);
  const pixelDim = Math.ceil(logicalHalf * 2 * dpr);
  const off = document.createElement("canvas");
  off.width = pixelDim;
  off.height = pixelDim;
  const octx = off.getContext("2d");
  if (!octx) return null;

  // Projected semi-transparent ground silhouette pass under aerial airframes on non-low-tier devices
  if (!isLowTier) {
    const silCanvas = document.createElement("canvas");
    silCanvas.width = pixelDim;
    silCanvas.height = pixelDim;
    const sctx = silCanvas.getContext("2d");
    if (sctx) {
      sctx.setTransform(dpr, 0, 0, dpr, logicalHalf * dpr, logicalHalf * dpr);
      drawStaticAirframe(sctx, variant, quantizedSize, color, isSelected, true, false);
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.globalCompositeOperation = "source-in";
      sctx.fillStyle = "rgba(2, 6, 23, 0.34)";
      sctx.fillRect(0, 0, pixelDim, pixelDim);

      octx.save();
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.drawImage(silCanvas, Math.round(quantizedSize * 0.16 * dpr), Math.round(quantizedSize * 0.22 * dpr));
      octx.restore();
    }
  }

  octx.setTransform(dpr, 0, 0, dpr, logicalHalf * dpr, logicalHalf * dpr);
  drawStaticAirframe(octx, variant, quantizedSize, color, isSelected, isLowTier, isDetailed);

  if (SPRITE_CACHE.size >= MAX_SPRITE_CACHE) {
    const oldest = SPRITE_CACHE.keys().next().value;
    if (oldest) SPRITE_CACHE.delete(oldest);
  }
  const entry: CachedSprite = { canvas: off, logicalHalf };
  SPRITE_CACHE.set(key, entry);
  return entry;
}

/**
 * Renders a photorealistic freestanding top-down aerial target silhouette at (0, 0) oriented along -Y (0 deg).
 * Uses a 3x HiDPI offscreen sprite cache for the airframe body and draws lightweight animated rotor/plume cues on top.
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
    isLowTier = false,
    zoom = 6,
    timeMs = 0
  } = options;

  ctx.save();

  const isDetailed = zoom >= 8.5 && !isLowTier;
  const s = Math.max(16, Math.min(30, size * 1.02));
  const quantizedS = Math.round(s * 2) / 2;
  const variant = resolveGlyphVariant(type, model);

  // Subtle selection lock ring strictly when tapped/selected
  if (isSelected) {
    const pulse = 0.5 + 0.5 * Math.sin(timeMs / 240);
    const ringR = s * 1.25 + pulse * 2.2;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.88)";
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Uncategorized radar contact reticle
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

  // Fast single-drawImage HiDPI cached silhouette blit (falls back to direct draw in non-DOM test env)
  const sprite = getOrBakeSprite(variant, quantizedS, color, isSelected, isLowTier, isDetailed);
  if (sprite) {
    ctx.drawImage(
      sprite.canvas,
      -sprite.logicalHalf,
      -sprite.logicalHalf,
      sprite.logicalHalf * 2,
      sprite.logicalHalf * 2
    );
  } else {
    drawStaticAirframe(ctx, variant, quantizedS, color, isSelected, isLowTier, isDetailed);
  }

  // Lightweight animated spinning props, blurred rotor discs & subtle Mach-diamond plumes
  if (variant === "shahed_prop" || variant === "uav_geran4" || variant === "uav_recon" || variant === "uav_decoy") {
    const propY = s * (variant === "uav_recon" ? -0.92 : variant === "uav_decoy" ? 0.88 : 0.66);
    const bladeLen = s * (0.28 + 0.03 * Math.sin(timeMs / 26));
    // Translucent spinning propeller blur ellipse + rotating 2-blade strobe
    ctx.fillStyle = "rgba(226, 232, 240, 0.18)";
    ctx.beginPath();
    ctx.ellipse(0, propY, s * 0.29, s * 0.07, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(241, 245, 249, 0.85)";
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(-bladeLen, propY);
    ctx.lineTo(bladeLen, propY);
    ctx.stroke();
  } else if (variant === "uav_jet" || variant === "uav_geran5") {
    const baseTailY = variant === "uav_geran5" ? s * 0.78 : s * 0.67;
    const flicker = 1 + 0.16 * Math.sin(timeMs / 95);
    ctx.fillStyle = "rgba(251, 146, 60, 0.78)";
    ctx.beginPath();
    ctx.moveTo(-s * 0.10, baseTailY);
    ctx.quadraticCurveTo(0, baseTailY + s * (0.42 * flicker), s * 0.10, baseTailY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(186, 230, 253, 0.88)";
    ctx.beginPath();
    ctx.moveTo(-s * 0.05, baseTailY);
    ctx.quadraticCurveTo(0, baseTailY + s * (0.22 * flicker), s * 0.05, baseTailY);
    ctx.closePath();
    ctx.fill();
  } else if (variant === "missile_aeroballistic" || variant === "missile_ballistic") {
    const flare = 1 + 0.22 * Math.sin(timeMs / 75);
    ctx.fillStyle = variant === "missile_aeroballistic" ? "rgba(244, 63, 94, 0.85)" : "rgba(249, 115, 22, 0.85)";
    ctx.beginPath();
    ctx.moveTo(-s * 0.13, s * 0.88);
    ctx.quadraticCurveTo(0, s * (1.34 * flare), s * 0.13, s * 0.88);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#fef9c3";
    ctx.beginPath();
    ctx.moveTo(-s * 0.06, s * 0.88);
    ctx.quadraticCurveTo(0, s * (1.08 * flare), s * 0.06, s * 0.88);
    ctx.closePath();
    ctx.fill();
  } else if (variant === "missile_cruise") {
    const cFlicker = 1 + 0.12 * Math.sin(timeMs / 100);
    ctx.fillStyle = "rgba(249, 115, 22, 0.78)";
    ctx.beginPath();
    ctx.moveTo(-s * 0.075, s * 0.87);
    ctx.quadraticCurveTo(0, s * (1.12 * cFlicker), s * 0.075, s * 0.87);
    ctx.closePath();
    ctx.fill();
  } else if (variant === "fpv_quad") {
    const spin = ((timeMs / 6) % 360) * (Math.PI / 180);
    const cosS = Math.cos(spin) * s * 0.24;
    const sinS = Math.sin(spin) * s * 0.24;
    ctx.strokeStyle = "rgba(233, 213, 255, 0.72)";
    ctx.lineWidth = 1.05;
    for (const [rx, ry] of [
      [-s * 0.60, -s * 0.60],
      [s * 0.60, -s * 0.60],
      [-s * 0.60, s * 0.60],
      [s * 0.60, s * 0.60]
    ]) {
      ctx.beginPath();
      ctx.moveTo(rx - cosS, ry - sinS);
      ctx.lineTo(rx + cosS, ry + sinS);
      ctx.stroke();
    }
  } else if (variant === "helicopter") {
    const rotAngle = ((timeMs / 9) % 360) * (Math.PI / 180);
    ctx.save();
    ctx.translate(0, -s * 0.15);
    // Translucent spinning main rotor disc + 4 rotor blades
    ctx.fillStyle = "rgba(226, 232, 240, 0.12)";
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.86, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(rotAngle);
    ctx.strokeStyle = "rgba(226, 232, 240, 0.72)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-s * 0.86, 0);
    ctx.lineTo(s * 0.86, 0);
    ctx.moveTo(0, -s * 0.86);
    ctx.lineTo(0, s * 0.86);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}
