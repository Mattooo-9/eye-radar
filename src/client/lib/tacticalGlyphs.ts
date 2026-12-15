// src/client/lib/tacticalGlyphs.ts
// Realistic top-down aerospace silhouettes oriented strictly nose-forward (-Y = 0°),
// backed by a 3x HiDPI offscreen sprite cache with projected ground shadows and sunlit bevels
// for silky 60/120 FPS rendering on budget phones and high-DPI desktops.
// Zero sticking-out arrows, zero generic diamond markers, zero dark circular button boxes.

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
  | "uav_jet"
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
    // Ground drop shadow under aerial vehicle over satellite imagery
    ctx.shadowColor = "rgba(2, 6, 23, 0.72)";
    ctx.shadowBlur = isDetailed ? 6.5 : 4.8;
    ctx.shadowOffsetX = s * 0.14;
    ctx.shadowOffsetY = s * 0.22;
  }

  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  if (variant === "aircraft_fighter" || variant === "aircraft_awacs") {
    const grad = ctx.createLinearGradient(-s, -s, s, s);
    grad.addColorStop(0, "#cbd5e1");
    grad.addColorStop(0.35, "#64748b");
    grad.addColorStop(0.75, "#334155");
    grad.addColorStop(1, "#1e293b");
    ctx.fillStyle = isLowTier ? "#475569" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(56, 189, 248, 0.90)";
    ctx.lineWidth = 1.1;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.04); // Radome nose
    ctx.lineTo(s * 0.13, -s * 0.56);
    ctx.lineTo(s * 0.25, -s * 0.26); // LERX intake shoulder
    ctx.lineTo(s * 0.98, s * 0.14);  // Swept main wing leading edge
    ctx.lineTo(s * 0.98, s * 0.30);  // Wingtip
    ctx.lineTo(s * 0.22, s * 0.12);
    ctx.lineTo(s * 0.19, s * 0.52);
    ctx.lineTo(s * 0.50, s * 0.80);  // Swept horizontal tailplane
    ctx.lineTo(s * 0.50, s * 0.94);
    ctx.lineTo(s * 0.16, s * 0.78);
    ctx.lineTo(s * 0.08, s * 0.89);  // Right twin jet nozzle
    ctx.lineTo(0, s * 0.79);
    ctx.lineTo(-s * 0.08, s * 0.89); // Left twin jet nozzle
    ctx.lineTo(-s * 0.16, s * 0.78);
    ctx.lineTo(-s * 0.50, s * 0.94);
    ctx.lineTo(-s * 0.50, s * 0.80);
    ctx.lineTo(-s * 0.19, s * 0.52);
    ctx.lineTo(-s * 0.22, s * 0.12);
    ctx.lineTo(-s * 0.98, s * 0.30);
    ctx.lineTo(-s * 0.98, s * 0.14);
    ctx.lineTo(-s * 0.25, -s * 0.26);
    ctx.lineTo(-s * 0.13, -s * 0.56);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Nose radome dielectric cone + tinted glass bubble canopy
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.03);
    ctx.lineTo(s * 0.08, -s * 0.78);
    ctx.lineTo(-s * 0.08, -s * 0.78);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#0ea5e9";
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.52, s * 0.068, s * 0.21, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(224, 242, 254, 0.72)";
    ctx.beginPath();
    ctx.ellipse(-s * 0.015, -s * 0.56, s * 0.025, s * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();

    // Sunlit upper-left fuselage bevel, twin intake cowls, vertical tail spines, and control-surface seams
    if (!isLowTier) {
      ctx.strokeStyle = "rgba(241, 245, 249, 0.55)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(-s * 0.11, -s * 0.42);
      ctx.lineTo(-s * 0.92, s * 0.15);
      ctx.moveTo(-s * 0.04, -s * 0.28);
      ctx.lineTo(-s * 0.04, s * 0.68);
      ctx.stroke();
      // Twin dark engine intake shoulders & exhaust nozzles
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.rect(-s * 0.21, -s * 0.22, s * 0.08, s * 0.16);
      ctx.rect(s * 0.13, -s * 0.22, s * 0.08, s * 0.16);
      ctx.fill();
    }
    ctx.strokeStyle = "rgba(226, 232, 240, 0.65)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(s * 0.12, s * 0.38); ctx.lineTo(s * 0.14, s * 0.78);
    ctx.moveTo(-s * 0.12, s * 0.38); ctx.lineTo(-s * 0.14, s * 0.78);
    ctx.stroke();
    if (isDetailed) {
      ctx.fillStyle = "#ef4444";
      ctx.beginPath(); ctx.arc(-s * 0.96, s * 0.22, 1.3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#22c55e";
      ctx.beginPath(); ctx.arc(s * 0.96, s * 0.22, 1.3, 0, Math.PI * 2); ctx.fill();
    }

    if (variant === "aircraft_awacs") {
      ctx.fillStyle = "#0f172a";
      ctx.strokeStyle = "#f8fafc";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(0, s * 0.16, s * 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = "#38bdf8";
      ctx.beginPath();
      ctx.moveTo(-s * 0.25, s * 0.16);
      ctx.lineTo(s * 0.25, s * 0.16);
      ctx.stroke();
    }
    return;
  }

  if (variant === "missile_aeroballistic") {
    // Aeroballistic / Hypersonic missile (Kinzhal / Zircon):
    // Dark titanium lifting-body fuselage + glowing thermal nose tip + double-swept fins + crimson tactical rim
    const grad = ctx.createLinearGradient(-s * 0.3, -s * 1.16, s * 0.3, s * 0.92);
    grad.addColorStop(0, "#cbd5e1");
    grad.addColorStop(0.24, "#334155");
    grad.addColorStop(0.75, "#1e293b");
    grad.addColorStop(1, "#0f172a");
    ctx.fillStyle = isLowTier ? "#334155" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#ff1e56";
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.16);
    ctx.lineTo(s * 0.14, -s * 0.56);
    ctx.lineTo(s * 0.22, s * 0.32);
    ctx.lineTo(s * 0.56, s * 0.78);
    ctx.lineTo(s * 0.56, s * 0.94);
    ctx.lineTo(s * 0.18, s * 0.80);
    ctx.lineTo(0, s * 0.90);
    ctx.lineTo(-s * 0.18, s * 0.80);
    ctx.lineTo(-s * 0.56, s * 0.94);
    ctx.lineTo(-s * 0.56, s * 0.78);
    ctx.lineTo(-s * 0.22, s * 0.32);
    ctx.lineTo(-s * 0.14, -s * 0.56);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Nose thermal-coated tip + sunlit upper-left lifting-body bevel + optical ridge
    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.08);
    ctx.lineTo(s * 0.08, -s * 0.58);
    ctx.lineTo(-s * 0.08, -s * 0.58);
    ctx.closePath();
    ctx.fill();

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(255, 228, 230, 0.80)";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-s * 0.05, -s * 0.58);
      ctx.lineTo(-s * 0.05, s * 0.74);
      ctx.stroke();
      ctx.strokeStyle = "rgba(244, 63, 94, 0.65)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(-s * 0.16, 0);
      ctx.lineTo(s * 0.16, 0);
      ctx.moveTo(-s * 0.17, s * 0.28);
      ctx.lineTo(s * 0.17, s * 0.28);
      ctx.stroke();
    }
    return;
  }

  if (variant === "missile_ballistic") {
    // Ballistic missile (Iskander-M / KN-23):
    // Brushed metallic steel booster body + dark graphite seeker cone + interstage rings + cropped control fins
    const grad = ctx.createLinearGradient(-s * 0.22, 0, s * 0.22, 0);
    grad.addColorStop(0, "#64748b");
    grad.addColorStop(0.45, "#e2e8f0");
    grad.addColorStop(0.7, "#cbd5e1");
    grad.addColorStop(1, "#475569");
    ctx.fillStyle = isLowTier ? "#94a3b8" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#ff3b1f";
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.10);
    ctx.lineTo(s * 0.19, -s * 0.54);
    ctx.lineTo(s * 0.19, s * 0.42);
    ctx.lineTo(s * 0.50, s * 0.76);
    ctx.lineTo(s * 0.50, s * 0.92);
    ctx.lineTo(s * 0.17, s * 0.80);
    ctx.lineTo(0, s * 0.88);
    ctx.lineTo(-s * 0.17, s * 0.80);
    ctx.lineTo(-s * 0.50, s * 0.92);
    ctx.lineTo(-s * 0.50, s * 0.76);
    ctx.lineTo(-s * 0.19, s * 0.42);
    ctx.lineTo(-s * 0.19, -s * 0.54);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Graphite reentry nose cone + telemetry band
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.04);
    ctx.lineTo(s * 0.13, -s * 0.58);
    ctx.lineTo(-s * 0.13, -s * 0.58);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#dc2626";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(-s * 0.17, -s * 0.22);
    ctx.lineTo(s * 0.17, -s * 0.22);
    ctx.stroke();
    return;
  }

  if (variant === "missile_cruise") {
    // Cruise missile (Kh-101 / Kalibr):
    // Faceted metallic low-observable fuselage + long swept folding wings + cruciform tail + dorsal intake
    const grad = ctx.createLinearGradient(-s * 0.2, 0, s * 0.2, 0);
    grad.addColorStop(0, "#475569");
    grad.addColorStop(0.5, "#cbd5e1");
    grad.addColorStop(1, "#334155");
    ctx.fillStyle = isLowTier ? "#94a3b8" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#f97316";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.06);
    ctx.lineTo(s * 0.13, -s * 0.58);
    ctx.lineTo(s * 0.13, -s * 0.12);
    ctx.lineTo(s * 0.84, s * 0.20);
    ctx.lineTo(s * 0.84, s * 0.34);
    ctx.lineTo(s * 0.13, s * 0.16);
    ctx.lineTo(s * 0.12, s * 0.66);
    ctx.lineTo(s * 0.42, s * 0.86);
    ctx.lineTo(s * 0.42, s * 0.96);
    ctx.lineTo(0, s * 0.82);
    ctx.lineTo(-s * 0.42, s * 0.96);
    ctx.lineTo(-s * 0.42, s * 0.86);
    ctx.lineTo(-s * 0.12, s * 0.66);
    ctx.lineTo(-s * 0.13, s * 0.16);
    ctx.lineTo(-s * 0.84, s * 0.34);
    ctx.lineTo(-s * 0.84, s * 0.20);
    ctx.lineTo(-s * 0.13, -s * 0.12);
    ctx.lineTo(-s * 0.13, -s * 0.58);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Nose seeker lens, upper-left fuselage ridge highlight & swept wing trailing elevon seams
    if (!isLowTier) {
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.arc(0, -s * 0.78, s * 0.055, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(251, 146, 60, 0.55)";
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(-s * 0.20, s * 0.06);
      ctx.lineTo(-s * 0.78, s * 0.30);
      ctx.moveTo(s * 0.20, s * 0.06);
      ctx.lineTo(s * 0.78, s * 0.30);
      ctx.stroke();
    }
    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 0.95;
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.88);
    ctx.lineTo(0, s * 0.64);
    ctx.stroke();
    return;
  }

  if (variant === "kab_bomb") {
    // Guided glide bomb (КАБ / УМПК): matte olive FAB-500 warhead + metallic silver deployed glide wing kit
    ctx.fillStyle = "#d9f99d";
    const grad = ctx.createLinearGradient(-s * 0.22, 0, s * 0.22, 0);
    grad.addColorStop(0, "#3f4a36");
    grad.addColorStop(0.5, "#657452");
    grad.addColorStop(1, "#2f3827");
    ctx.fillStyle = isLowTier ? "#4d5d3f" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#eab308";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.90);
    ctx.lineTo(s * 0.22, -s * 0.50);
    ctx.lineTo(s * 0.22, -s * 0.14);
    ctx.lineTo(s * 0.84, s * 0.16);
    ctx.lineTo(s * 0.84, s * 0.32);
    ctx.lineTo(s * 0.20, s * 0.14);
    ctx.lineTo(s * 0.18, s * 0.60);
    ctx.lineTo(s * 0.40, s * 0.80);
    ctx.lineTo(s * 0.40, s * 0.88);
    ctx.lineTo(-s * 0.40, s * 0.88);
    ctx.lineTo(-s * 0.40, s * 0.80);
    ctx.lineTo(-s * 0.18, s * 0.60);
    ctx.lineTo(-s * 0.20, s * 0.14);
    ctx.lineTo(-s * 0.84, s * 0.32);
    ctx.lineTo(-s * 0.84, s * 0.16);
    ctx.lineTo(-s * 0.22, -s * 0.14);
    ctx.lineTo(-s * 0.22, -s * 0.50);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.strokeStyle = "#fde047";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-s * 0.18, -s * 0.34);
    ctx.lineTo(s * 0.18, -s * 0.34);
    ctx.stroke();
    return;
  }

  if (variant === "fpv_quad") {
    // Tactical carbon-fiber quadcopter X-frame + central battery/camera body + 4 prop guards
    ctx.strokeStyle = isSelected ? "#ffffff" : "#334155";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(-s * 0.60, -s * 0.60);
    ctx.lineTo(s * 0.60, s * 0.60);
    ctx.moveTo(s * 0.60, -s * 0.60);
    ctx.lineTo(-s * 0.60, s * 0.60);
    ctx.stroke();

    ctx.fillStyle = "#1e293b";
    ctx.strokeStyle = isSelected ? "#ffffff" : "#a855f7";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(-s * 0.18, -s * 0.26, s * 0.36, s * 0.52, s * 0.08);
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.fillStyle = "rgba(30, 41, 59, 0.45)";
    ctx.strokeStyle = "rgba(192, 132, 252, 0.85)";
    ctx.lineWidth = 1.05;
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
    // Realistic military helicopter: olive-slate fuselage + dark canopy + stub wings + tail boom (animated rotor on top)
    const grad = ctx.createLinearGradient(-s * 0.25, -s * 0.6, s * 0.25, s * 0.6);
    grad.addColorStop(0, "#4b5563");
    grad.addColorStop(0.5, "#374151");
    grad.addColorStop(1, "#1f2937");
    ctx.fillStyle = isLowTier ? "#374151" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#34d399";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(-s * 0.52, -s * 0.06);
    ctx.lineTo(s * 0.52, -s * 0.06);
    ctx.lineTo(s * 0.44, s * 0.10);
    ctx.lineTo(-s * 0.44, s * 0.10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(0, -s * 0.14, s * 0.25, s * 0.48, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-s * 0.09, s * 0.30);
    ctx.lineTo(s * 0.09, s * 0.30);
    ctx.lineTo(s * 0.05, s * 0.88);
    ctx.lineTo(s * 0.26, s * 0.84);
    ctx.lineTo(s * 0.26, s * 0.93);
    ctx.lineTo(-s * 0.26, s * 0.93);
    ctx.lineTo(-s * 0.26, s * 0.84);
    ctx.lineTo(-s * 0.05, s * 0.88);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Dual-layer sunlit tinted helicopter cockpit canopy + twin overhead turbine cowlings
    ctx.fillStyle = "#0c4a6e";
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.37, s * 0.15, s * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
    if (!isLowTier) {
      ctx.fillStyle = "rgba(186, 230, 253, 0.65)";
      ctx.beginPath();
      ctx.ellipse(-s * 0.04, -s * 0.41, s * 0.055, s * 0.09, -0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#1f2937";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.roundRect(-s * 0.14, -s * 0.14, s * 0.11, s * 0.22, s * 0.04);
      ctx.roundRect(s * 0.03, -s * 0.14, s * 0.11, s * 0.22, s * 0.04);
      ctx.fill();
      ctx.stroke();
    }
    return;
  }

  if (variant === "uav_recon") {
    // Reconnaissance UAV (Orlan-10 / Supercam S350 / ZALA):
    // Realistic light sky-gray composite airframe with straight glider wings, T-tail, and dark EO/IR nose ball
    const grad = ctx.createLinearGradient(-s * 0.2, -s * 0.9, s * 0.2, s * 0.84);
    grad.addColorStop(0, "#f1f5f9");
    grad.addColorStop(0.5, "#cbd5e1");
    grad.addColorStop(1, "#64748b");
    ctx.fillStyle = isLowTier ? "#cbd5e1" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#f59e0b";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.90);
    ctx.lineTo(s * 0.11, -s * 0.48);
    ctx.lineTo(s * 0.11, -s * 0.18);
    ctx.lineTo(s * 1.04, -s * 0.10);
    ctx.lineTo(s * 1.04, s * 0.07);
    ctx.lineTo(s * 0.10, s * 0.07);
    ctx.lineTo(s * 0.08, s * 0.62);
    ctx.lineTo(s * 0.40, s * 0.68);
    ctx.lineTo(s * 0.40, s * 0.82);
    ctx.lineTo(0, s * 0.76);
    ctx.lineTo(-s * 0.40, s * 0.82);
    ctx.lineTo(-s * 0.40, s * 0.68);
    ctx.lineTo(-s * 0.08, s * 0.62);
    ctx.lineTo(-s * 0.10, s * 0.07);
    ctx.lineTo(-s * 1.04, s * 0.07);
    ctx.lineTo(-s * 1.04, -s * 0.10);
    ctx.lineTo(-s * 0.11, -s * 0.18);
    ctx.lineTo(-s * 0.11, -s * 0.48);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // EO/IR reconnaissance turret with sunlit upper-left glass glint & wing leading-edge bevel
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(0, -s * 0.56, s * 0.085, 0, Math.PI * 2);
    ctx.fill();
    if (!isLowTier) {
      ctx.fillStyle = "rgba(186, 230, 253, 0.72)";
      ctx.beginPath();
      ctx.arc(-s * 0.025, -s * 0.585, s * 0.028, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.60)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(-s * 0.98, -s * 0.08);
      ctx.lineTo(s * 0.98, -s * 0.08);
      ctx.stroke();
    }
    return;
  }

  if (variant === "uav_jet") {
    // Jet-powered Strike UAV (Shahed-238 / Geran-3):
    // Realistic matte obsidian stealth carbon airframe + side air intakes + sculpted nose + crimson tactical rim
    const grad = ctx.createLinearGradient(-s * 0.5, -s * 1.0, s * 0.5, s * 0.74);
    grad.addColorStop(0, "#334155");
    grad.addColorStop(0.35, "#18181b");
    grad.addColorStop(1, "#09090b");
    ctx.fillStyle = isLowTier ? "#18181b" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#f43f5e";
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.06);
    ctx.lineTo(s * 0.15, -s * 0.46);
    ctx.lineTo(s * 0.29, -s * 0.16);
    ctx.lineTo(s * 0.86, s * 0.42);
    ctx.lineTo(s * 0.86, s * 0.66);
    ctx.lineTo(s * 0.72, s * 0.66);
    ctx.lineTo(s * 0.24, s * 0.44);
    ctx.lineTo(s * 0.16, s * 0.68);
    ctx.lineTo(-s * 0.16, s * 0.68);
    ctx.lineTo(-s * 0.24, s * 0.44);
    ctx.lineTo(-s * 0.72, s * 0.66);
    ctx.lineTo(-s * 0.86, s * 0.66);
    ctx.lineTo(-s * 0.86, s * 0.42);
    ctx.lineTo(-s * 0.29, -s * 0.16);
    ctx.lineTo(-s * 0.15, -s * 0.46);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Sunlit upper-left composite spine bevel, twin NACA side intakes, dorsal engine cowl & wing seams
    ctx.strokeStyle = "rgba(226, 232, 240, 0.70)";
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.moveTo(-s * 0.03, -s * 0.90);
    ctx.lineTo(-s * 0.03, s * 0.52);
    ctx.stroke();
    if (!isLowTier) {
      ctx.strokeStyle = "rgba(244, 63, 94, 0.50)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(-s * 0.34, s * 0.08);
      ctx.lineTo(-s * 0.78, s * 0.48);
      ctx.moveTo(s * 0.34, s * 0.08);
      ctx.lineTo(s * 0.78, s * 0.48);
      ctx.stroke();
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.roundRect(-s * 0.25, -s * 0.08, s * 0.08, s * 0.20, s * 0.03);
      ctx.roundRect(s * 0.17, -s * 0.08, s * 0.08, s * 0.20, s * 0.03);
      ctx.fill();
    }
    ctx.fillStyle = "#020617";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.65)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.ellipse(0, s * 0.14, s * 0.09, s * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    return;
  }

  // Default: Strike UAV (Shahed-136 / Geran-2)
  // Authentic composite slate-graphite cropped delta airframe + warhead nose cap + wingtip vertical fins + rear pusher cowl
  const grad = ctx.createLinearGradient(-s * 0.6, -s * 1.0, s * 0.6, s * 0.72);
  grad.addColorStop(0, "#6b7280");
  grad.addColorStop(0.32, "#374151");
  grad.addColorStop(0.78, "#1f2937");
  grad.addColorStop(1, "#111827");
  ctx.fillStyle = isLowTier ? "#374151" : grad;
  ctx.strokeStyle = isSelected ? "#ffffff" : color;
  ctx.lineWidth = 1.25;

  ctx.beginPath();
  ctx.moveTo(0, -s * 1.02); // Forward warhead nose
  ctx.lineTo(s * 0.17, -s * 0.44);
  ctx.lineTo(s * 0.84, s * 0.40);
  ctx.lineTo(s * 0.84, s * 0.68);
  ctx.lineTo(s * 0.70, s * 0.68);
  ctx.lineTo(s * 0.70, s * 0.50);
  ctx.lineTo(s * 0.18, s * 0.46);
  ctx.lineTo(s * 0.10, s * 0.62);
  ctx.lineTo(-s * 0.10, s * 0.62);
  ctx.lineTo(-s * 0.18, s * 0.46);
  ctx.lineTo(-s * 0.70, s * 0.50);
  ctx.lineTo(-s * 0.70, s * 0.68);
  ctx.lineTo(-s * 0.84, s * 0.68);
  ctx.lineTo(-s * 0.84, s * 0.40);
  ctx.lineTo(-s * 0.17, -s * 0.44);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent";
  // Dark dielectric nose cone + blended fuselage spine highlight
  ctx.fillStyle = "#111827";
  ctx.beginPath();
  ctx.moveTo(0, -s * 1.00);
  ctx.lineTo(s * 0.10, -s * 0.68);
  ctx.lineTo(-s * 0.10, -s * 0.68);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "rgba(226, 232, 240, 0.62)";
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.moveTo(-s * 0.02, -s * 0.68);
  ctx.lineTo(-s * 0.02, s * 0.46);
  ctx.stroke();

  if (!isLowTier) {
    // Sunlit upper-left wing leading bevel + rear pusher cowling housing + control-surface seams
    ctx.strokeStyle = "rgba(241, 245, 249, 0.45)";
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(-s * 0.16, -s * 0.42);
    ctx.lineTo(-s * 0.80, s * 0.39);
    ctx.stroke();
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.60)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.roundRect(-s * 0.09, s * 0.48, s * 0.18, s * 0.14, s * 0.03);
    ctx.fill();
    ctx.stroke();
  }

  if (isDetailed) {
    // Wing structural panel seams & warhead collar band
    ctx.strokeStyle = "rgba(203, 213, 225, 0.48)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(-s * 0.44, s * 0.05);
    ctx.lineTo(-s * 0.76, s * 0.46);
    ctx.moveTo(s * 0.44, s * 0.05);
    ctx.lineTo(s * 0.76, s * 0.46);
    ctx.moveTo(-s * 0.13, -s * 0.56);
    ctx.lineTo(s * 0.13, -s * 0.56);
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
  const logicalHalf = Math.ceil(quantizedSize * 1.6 + 8);
  const pixelDim = Math.ceil(logicalHalf * 2 * dpr);
  const off = document.createElement("canvas");
  off.width = pixelDim;
  off.height = pixelDim;
  const octx = off.getContext("2d");
  if (!octx) return null;

  // Projected semi-transparent offset ground silhouette pass under aerial airframes on non-low-tier devices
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
      sctx.fillStyle = "rgba(2, 6, 23, 0.36)";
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
 * Renders a realistic freestanding aerial target silhouette at (0, 0) oriented along -Y (0 deg).
 * Uses a 2x HiDPI offscreen sprite cache for the airframe body and draws lightweight animated cues on top.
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
    timeMs = 0,
    hasDirection = true
  } = options;

  ctx.save();

  const isDetailed = zoom >= 8.5 && !isLowTier;
  const s = Math.max(13.5, Math.min(25, size * 0.84));
  const quantizedS = Math.round(s * 2) / 2;
  const variant = resolveGlyphVariant(type, model);

  // Selection lock ring strictly when tapped/selected (zero dashed circles cluttering airframes)
  if (isSelected) {
    const pulse = 0.5 + 0.5 * Math.sin(timeMs / 240);
    const ringR = s * 1.25 + pulse * 2.2;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 2. Uncategorized radar contact reticle (fully animated)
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
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.strokeStyle = "#fde68a";
    ctx.lineWidth = 1.3;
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

  // 3. Fast single-drawImage HiDPI cached silhouette blit (falls back to direct draw in non-DOM test env)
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

  // 4. Lightweight animated propulsion overlays (zero shadowBlur overhead!)
  if (variant === "shahed_prop" || variant === "uav_recon") {
    const bladeLen = s * (0.28 + 0.04 * Math.sin(timeMs / 28));
    ctx.strokeStyle = "rgba(241, 245, 249, 0.88)";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(-bladeLen, s * (variant === "shahed_prop" ? 0.65 : 0.79));
    ctx.lineTo(bladeLen, s * (variant === "shahed_prop" ? 0.65 : 0.79));
    ctx.stroke();
  } else if (variant === "uav_jet") {
    const flicker = 1 + 0.20 * Math.sin(timeMs / 95);
    ctx.fillStyle = "rgba(251, 146, 60, 0.9)";
    ctx.beginPath();
    ctx.moveTo(-s * 0.13, s * 0.68);
    ctx.lineTo(0, s * (1.06 * flicker));
    ctx.lineTo(s * 0.13, s * 0.68);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#fef9c3";
    ctx.beginPath();
    ctx.moveTo(-s * 0.06, s * 0.68);
    ctx.lineTo(0, s * (0.90 * flicker));
    ctx.lineTo(s * 0.06, s * 0.68);
    ctx.closePath();
    ctx.fill();
  } else if (variant === "missile_aeroballistic" || variant === "missile_ballistic") {
    const flare = 1 + 0.25 * Math.sin(timeMs / 75);
    ctx.fillStyle = variant === "missile_aeroballistic" ? "#ff1e56" : "#f97316";
    ctx.beginPath();
    ctx.moveTo(-s * 0.15, s * 0.84);
    ctx.lineTo(0, s * (1.32 * flare));
    ctx.lineTo(s * 0.15, s * 0.84);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#fef9c3";
    ctx.beginPath();
    ctx.moveTo(-s * 0.07, s * 0.84);
    ctx.lineTo(0, s * (1.08 * flare));
    ctx.lineTo(s * 0.07, s * 0.84);
    ctx.closePath();
    ctx.fill();
  } else if (variant === "missile_cruise") {
    const cFlicker = 1 + 0.14 * Math.sin(timeMs / 100);
    ctx.fillStyle = "#f97316";
    ctx.beginPath();
    ctx.moveTo(-s * 0.09, s * 0.86);
    ctx.lineTo(0, s * (1.10 * cFlicker));
    ctx.lineTo(s * 0.09, s * 0.86);
    ctx.closePath();
    ctx.fill();
  } else if (variant === "fpv_quad") {
    const spin = ((timeMs / 6) % 360) * (Math.PI / 180);
    const cosS = Math.cos(spin) * s * 0.24;
    const sinS = Math.sin(spin) * s * 0.24;
    ctx.strokeStyle = "rgba(233, 213, 255, 0.78)";
    ctx.lineWidth = 1.1;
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
    ctx.translate(0, -s * 0.14);
    ctx.rotate(rotAngle);
    ctx.strokeStyle = "rgba(226, 232, 240, 0.90)";
    ctx.lineWidth = 1.4;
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
