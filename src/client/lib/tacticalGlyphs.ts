// src/client/lib/tacticalGlyphs.ts
// Realistic top-down aerospace silhouettes oriented strictly nose-forward (-Y = 0°),
// backed by a 2x HiDPI offscreen sprite cache for silky 60/120 FPS rendering on budget phones.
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
    ctx.shadowColor = "rgba(0, 0, 0, 0.90)";
    ctx.shadowBlur = 5.5;
    ctx.shadowOffsetY = 1.4;
  }

  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  if (variant === "aircraft_fighter" || variant === "aircraft_awacs") {
    const grad = ctx.createLinearGradient(0, -s, 0, s);
    grad.addColorStop(0, "#e0f2fe");
    grad.addColorStop(0.28, color);
    grad.addColorStop(1, "#0369a1");
    ctx.fillStyle = isLowTier ? color : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#082f49";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.02); // Radome nose
    ctx.lineTo(s * 0.13, -s * 0.56);
    ctx.lineTo(s * 0.24, -s * 0.28); // Forward LERX / air intake shoulder
    ctx.lineTo(s * 0.96, s * 0.14);  // Swept main wing leading edge
    ctx.lineTo(s * 0.96, s * 0.30);  // Wingtip
    ctx.lineTo(s * 0.22, s * 0.12);
    ctx.lineTo(s * 0.18, s * 0.54);
    ctx.lineTo(s * 0.48, s * 0.80);  // Swept horizontal stabilizer
    ctx.lineTo(s * 0.48, s * 0.94);
    ctx.lineTo(s * 0.15, s * 0.78);
    ctx.lineTo(s * 0.08, s * 0.88);  // Right twin engine nozzle
    ctx.lineTo(0, s * 0.78);
    ctx.lineTo(-s * 0.08, s * 0.88); // Left twin engine nozzle
    ctx.lineTo(-s * 0.15, s * 0.78);
    ctx.lineTo(-s * 0.48, s * 0.94);
    ctx.lineTo(-s * 0.48, s * 0.80);
    ctx.lineTo(-s * 0.18, s * 0.54);
    ctx.lineTo(-s * 0.22, s * 0.12);
    ctx.lineTo(-s * 0.96, s * 0.30);
    ctx.lineTo(-s * 0.96, s * 0.14);
    ctx.lineTo(-s * 0.24, -s * 0.28);
    ctx.lineTo(-s * 0.13, -s * 0.56);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Cockpit glass canopy glint
    ctx.fillStyle = "#f0f9ff";
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.52, s * 0.065, s * 0.20, 0, 0, Math.PI * 2);
    ctx.fill();

    // Twin vertical tail spine highlights
    ctx.strokeStyle = "rgba(224, 242, 254, 0.8)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(s * 0.12, s * 0.38); ctx.lineTo(s * 0.14, s * 0.78);
    ctx.moveTo(-s * 0.12, s * 0.38); ctx.lineTo(-s * 0.14, s * 0.78);
    ctx.stroke();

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
    // Aeroballistic / Hypersonic missile (Кинджал / Циркон / Х-47М2):
    // Razor-sleek crimson-magenta hypersonic lifting-body dart with double-swept tail fins
    const grad = ctx.createLinearGradient(0, -s * 1.16, 0, s * 0.92);
    grad.addColorStop(0, "#fff1f2");
    grad.addColorStop(0.22, "#ff1e56");
    grad.addColorStop(0.75, "#be123c");
    grad.addColorStop(1, "#4c0519");
    ctx.fillStyle = isLowTier ? "#ff1e56" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#ffe4e6";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.16);
    ctx.lineTo(s * 0.14, -s * 0.56);
    ctx.lineTo(s * 0.23, s * 0.32);
    ctx.lineTo(s * 0.58, s * 0.78);
    ctx.lineTo(s * 0.58, s * 0.94);
    ctx.lineTo(s * 0.18, s * 0.80);
    ctx.lineTo(0, s * 0.90);
    ctx.lineTo(-s * 0.18, s * 0.80);
    ctx.lineTo(-s * 0.58, s * 0.94);
    ctx.lineTo(-s * 0.58, s * 0.78);
    ctx.lineTo(-s * 0.23, s * 0.32);
    ctx.lineTo(-s * 0.14, -s * 0.56);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.fillStyle = "#fff1f2";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.06);
    ctx.lineTo(s * 0.08, -s * 0.58);
    ctx.lineTo(-s * 0.08, -s * 0.58);
    ctx.closePath();
    ctx.fill();

    if (isDetailed) {
      ctx.strokeStyle = "rgba(255, 228, 230, 0.85)";
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.55);
      ctx.lineTo(0, s * 0.72);
      ctx.moveTo(-s * 0.17, 0);
      ctx.lineTo(s * 0.17, 0);
      ctx.stroke();
    }
    return;
  }

  if (variant === "missile_ballistic") {
    // Ballistic / Aeroballistic missile (Iskander-M / Kinzhal / Zircon):
    // Conical hypersonic ogive warhead + cylindrical booster + 4 cropped tail steering fins (NO wide cruise wings!)
    const grad = ctx.createLinearGradient(0, -s * 1.1, 0, s * 0.9);
    grad.addColorStop(0, "#fed7aa");
    grad.addColorStop(0.24, "#ff4500");
    grad.addColorStop(0.75, "#dc2626");
    grad.addColorStop(1, "#7f1d1d");
    ctx.fillStyle = isLowTier ? "#ff3b1f" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#450a0a";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.10); // Sharp ballistic nose cone (ПЕРЕД)
    ctx.lineTo(s * 0.20, -s * 0.54);
    ctx.lineTo(s * 0.20, s * 0.42);
    ctx.lineTo(s * 0.52, s * 0.76); // Cropped delta tail stabilizer
    ctx.lineTo(s * 0.52, s * 0.92);
    ctx.lineTo(s * 0.17, s * 0.80);
    ctx.lineTo(0, s * 0.88);
    ctx.lineTo(-s * 0.17, s * 0.80);
    ctx.lineTo(-s * 0.52, s * 0.92);
    ctx.lineTo(-s * 0.52, s * 0.76);
    ctx.lineTo(-s * 0.20, s * 0.42);
    ctx.lineTo(-s * 0.20, -s * 0.54);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Warhead metallic separation band & nose highlight
    ctx.fillStyle = "#ffedd5";
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.98);
    ctx.lineTo(s * 0.10, -s * 0.56);
    ctx.lineTo(-s * 0.10, -s * 0.56);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(254, 240, 138, 0.85)";
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.moveTo(-s * 0.18, -s * 0.22);
    ctx.lineTo(s * 0.18, -s * 0.22);
    ctx.stroke();
    return;
  }

  if (variant === "missile_cruise") {
    // Cruise missile (Kh-101 / Kalibr / Kh-32 / Kh-59):
    // Slim cylindrical stealth/fuselage body + long swept mid-body folding cruise wings + cruciform tail fins
    const grad = ctx.createLinearGradient(0, -s * 1.06, 0, s * 0.96);
    grad.addColorStop(0, "#ffedd5");
    grad.addColorStop(0.22, "#fb923c");
    grad.addColorStop(0.70, "#ea580c");
    grad.addColorStop(1, "#9a3412");
    ctx.fillStyle = isLowTier ? "#f97316" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#431407";
    ctx.lineWidth = 1.1;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.06); // Pointed cruise nose (ПЕРЕД)
    ctx.lineTo(s * 0.14, -s * 0.58);
    ctx.lineTo(s * 0.14, -s * 0.12);
    ctx.lineTo(s * 0.82, s * 0.20); // Swept cruise wing leading edge
    ctx.lineTo(s * 0.82, s * 0.34); // Cruise wingtip
    ctx.lineTo(s * 0.14, s * 0.16);
    ctx.lineTo(s * 0.13, s * 0.66);
    ctx.lineTo(s * 0.42, s * 0.86); // Cruciform tail stabilizer
    ctx.lineTo(s * 0.42, s * 0.96);
    ctx.lineTo(0, s * 0.82);
    ctx.lineTo(-s * 0.42, s * 0.96);
    ctx.lineTo(-s * 0.42, s * 0.86);
    ctx.lineTo(-s * 0.13, s * 0.66);
    ctx.lineTo(-s * 0.14, s * 0.16);
    ctx.lineTo(-s * 0.82, s * 0.34);
    ctx.lineTo(-s * 0.82, s * 0.20);
    ctx.lineTo(-s * 0.14, -s * 0.12);
    ctx.lineTo(-s * 0.14, -s * 0.58);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.strokeStyle = "#fff7ed";
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.88);
    ctx.lineTo(0, s * 0.64);
    ctx.stroke();
    return;
  }

  if (variant === "kab_bomb") {
    // Guided glide bomb (КАБ / УМПК): heavy blunt aerial bomb body + swept pop-out UMPK wing kit + box tail
    const grad = ctx.createLinearGradient(0, -s * 0.92, 0, s * 0.88);
    grad.addColorStop(0, "#fef08a");
    grad.addColorStop(0.28, "#f59e0b");
    grad.addColorStop(1, "#92400e");
    ctx.fillStyle = isLowTier ? "#f59e0b" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#451a03";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.90); // Heavy bomb nose (ПЕРЕД)
    ctx.lineTo(s * 0.23, -s * 0.50);
    ctx.lineTo(s * 0.23, -s * 0.14);
    ctx.lineTo(s * 0.84, s * 0.16); // Deployed swept UMPK glide wing
    ctx.lineTo(s * 0.84, s * 0.32);
    ctx.lineTo(s * 0.20, s * 0.14);
    ctx.lineTo(s * 0.19, s * 0.60);
    ctx.lineTo(s * 0.40, s * 0.80); // Tail fin box
    ctx.lineTo(s * 0.40, s * 0.88);
    ctx.lineTo(-s * 0.40, s * 0.88);
    ctx.lineTo(-s * 0.40, s * 0.80);
    ctx.lineTo(-s * 0.19, s * 0.60);
    ctx.lineTo(-s * 0.20, s * 0.14);
    ctx.lineTo(-s * 0.84, s * 0.32);
    ctx.lineTo(-s * 0.84, s * 0.16);
    ctx.lineTo(-s * 0.23, -s * 0.14);
    ctx.lineTo(-s * 0.23, -s * 0.50);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Warhead collar band
    ctx.strokeStyle = "#fef9c3";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-s * 0.19, -s * 0.34);
    ctx.lineTo(s * 0.19, -s * 0.34);
    ctx.stroke();
    return;
  }

  if (variant === "fpv_quad") {
    // Tactical 4-rotor FPV quadcopter
    ctx.strokeStyle = isSelected ? "#ffffff" : "#c084fc";
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    ctx.moveTo(-s * 0.58, -s * 0.58);
    ctx.lineTo(s * 0.58, s * 0.58);
    ctx.moveTo(s * 0.58, -s * 0.58);
    ctx.lineTo(-s * 0.58, s * 0.58);
    ctx.stroke();

    ctx.fillStyle = "#7e22ce";
    ctx.strokeStyle = "#f3e8ff";
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.roundRect(-s * 0.18, -s * 0.26, s * 0.36, s * 0.52, s * 0.08);
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    ctx.fillStyle = "rgba(192, 132, 252, 0.38)";
    ctx.strokeStyle = "#f3e8ff";
    ctx.lineWidth = 1.0;
    for (const [rx, ry] of [
      [-s * 0.58, -s * 0.58],
      [s * 0.58, -s * 0.58],
      [-s * 0.58, s * 0.58],
      [s * 0.58, s * 0.58]
    ]) {
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    return;
  }

  if (variant === "helicopter") {
    // Military helicopter body + stub wings + tail boom + horizontal tailplane (rotor drawn animated on top)
    const grad = ctx.createLinearGradient(0, -s * 0.65, 0, s * 0.90);
    grad.addColorStop(0, "#6ee7b7");
    grad.addColorStop(0.4, "#10b981");
    grad.addColorStop(1, "#065f46");
    ctx.fillStyle = isLowTier ? "#10b981" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#064e3b";
    ctx.lineWidth = 1.1;

    // Stub weapon/gear wings
    ctx.beginPath();
    ctx.moveTo(-s * 0.50, -s * 0.06);
    ctx.lineTo(s * 0.50, -s * 0.06);
    ctx.lineTo(s * 0.44, s * 0.10);
    ctx.lineTo(-s * 0.44, s * 0.10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Fuselage pod
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.14, s * 0.26, s * 0.48, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Tail boom & tail stabilizer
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
    ctx.fillStyle = "#d1fae5";
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.36, s * 0.14, s * 0.15, 0, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (variant === "uav_recon") {
    // Reconnaissance UAV (Orlan-10 / Supercam / ZALA):
    // High-aspect-ratio straight fixed wing + slender tubular fuselage + T-tail + EO/IR optical nose turret
    const grad = ctx.createLinearGradient(0, -s * 0.90, 0, s * 0.84);
    grad.addColorStop(0, "#fde68a");
    grad.addColorStop(0.35, "#f59e0b");
    grad.addColorStop(1, "#b45309");
    ctx.fillStyle = isLowTier ? "#f59e0b" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#451a03";
    ctx.lineWidth = 1.1;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.90); // Optical gimbal nose (ПЕРЕД)
    ctx.lineTo(s * 0.11, -s * 0.48);
    ctx.lineTo(s * 0.11, -s * 0.18);
    ctx.lineTo(s * 1.02, -s * 0.10); // High-aspect straight wing leading edge
    ctx.lineTo(s * 1.02, s * 0.07);  // Straight wing trailing edge
    ctx.lineTo(s * 0.10, s * 0.07);
    ctx.lineTo(s * 0.08, s * 0.62);
    ctx.lineTo(s * 0.40, s * 0.68);  // Straight T-tail stabilizer
    ctx.lineTo(s * 0.40, s * 0.82);
    ctx.lineTo(0, s * 0.76);
    ctx.lineTo(-s * 0.40, s * 0.82);
    ctx.lineTo(-s * 0.40, s * 0.68);
    ctx.lineTo(-s * 0.08, s * 0.62);
    ctx.lineTo(-s * 0.10, s * 0.07);
    ctx.lineTo(-s * 1.02, s * 0.07);
    ctx.lineTo(-s * 1.02, -s * 0.10);
    ctx.lineTo(-s * 0.11, -s * 0.18);
    ctx.lineTo(-s * 0.11, -s * 0.48);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.shadowColor = "transparent";
    // Nose EO/IR camera turret glint
    ctx.fillStyle = "#fef3c7";
    ctx.beginPath();
    ctx.arc(0, -s * 0.56, s * 0.08, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (variant === "uav_jet") {
    // Jet-powered Strike UAV (Реактивний БпЛА / Geran-3 / Shahed-238):
    // Sleek dark-crimson swept delta-jet with side air-intake strakes, needle radome nose, canted stabilizer fins
    const grad = ctx.createLinearGradient(0, -s * 1.06, 0, s * 0.74);
    grad.addColorStop(0, "#fda4af");
    grad.addColorStop(0.24, "#f43f5e");
    grad.addColorStop(0.75, "#be123c");
    grad.addColorStop(1, "#881337");
    ctx.fillStyle = isLowTier ? "#f43f5e" : grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#4c0519";
    ctx.lineWidth = 1.15;

    ctx.beginPath();
    ctx.moveTo(0, -s * 1.06); // Needle jet nose cone (ПЕРЕД)
    ctx.lineTo(s * 0.15, -s * 0.46);
    ctx.lineTo(s * 0.29, -s * 0.16); // Side air-intake strake
    ctx.lineTo(s * 0.86, s * 0.42);  // Swept jet delta wingtip
    ctx.lineTo(s * 0.86, s * 0.66);  // Canted stabilizer endplate
    ctx.lineTo(s * 0.72, s * 0.66);
    ctx.lineTo(s * 0.24, s * 0.44);
    ctx.lineTo(s * 0.16, s * 0.68);  // Turbojet nozzle shroud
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
    // Dorsal air-intake + spine highlight
    ctx.strokeStyle = "#ffe4e6";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.90);
    ctx.lineTo(0, s * 0.50);
    ctx.stroke();
    ctx.fillStyle = "#4c0519";
    ctx.beginPath();
    ctx.ellipse(0, s * 0.12, s * 0.08, s * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  // Default: Strike UAV (Ударний БпЛА / Shahed-136 / Geran-2)
  // Authentic cropped delta-wing planform with prominent vertical wingtip endplates + rear pusher prop
  const grad = ctx.createLinearGradient(0, -s * 1.0, 0, s * 0.72);
  grad.addColorStop(0, "#fca5a5");
  grad.addColorStop(0.26, color);
  grad.addColorStop(0.78, "#b91c1c");
  grad.addColorStop(1, "#7f1d1d");
  ctx.fillStyle = isLowTier ? color : grad;
  ctx.strokeStyle = isSelected ? "#ffffff" : "#450a0a";
  ctx.lineWidth = 1.15;

  ctx.beginPath();
  ctx.moveTo(0, -s * 1.00); // Forward warhead nose (ПЕРЕД)
  ctx.lineTo(s * 0.17, -s * 0.44);
  ctx.lineTo(s * 0.82, s * 0.40); // Blended delta wing leading edge
  ctx.lineTo(s * 0.82, s * 0.68); // Prominent vertical wingtip endplate
  ctx.lineTo(s * 0.69, s * 0.68);
  ctx.lineTo(s * 0.69, s * 0.50);
  ctx.lineTo(s * 0.18, s * 0.46);
  ctx.lineTo(0, s * 0.60);        // Rear pusher motor nacelle
  ctx.lineTo(-s * 0.18, s * 0.46);
  ctx.lineTo(-s * 0.69, s * 0.50);
  ctx.lineTo(-s * 0.69, s * 0.68);
  ctx.lineTo(-s * 0.82, s * 0.68);
  ctx.lineTo(-s * 0.82, s * 0.40);
  ctx.lineTo(-s * 0.17, -s * 0.44);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.shadowColor = "transparent";
  // Fuselage spine & leading-edge highlights
  ctx.strokeStyle = "#fee2e2";
  ctx.lineWidth = 1.05;
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.82);
  ctx.lineTo(0, s * 0.42);
  ctx.stroke();

  // Rear pusher propeller disc line
  ctx.strokeStyle = "rgba(254, 226, 226, 0.80)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-s * 0.24, s * 0.66);
  ctx.lineTo(s * 0.24, s * 0.66);
  ctx.stroke();

  if (isDetailed) {
    // High-zoom panel ribs & wingtip fin highlights
    ctx.strokeStyle = "rgba(254, 202, 202, 0.55)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(-s * 0.44, s * 0.05);
    ctx.lineTo(-s * 0.76, s * 0.46);
    ctx.moveTo(s * 0.44, s * 0.05);
    ctx.lineTo(s * 0.76, s * 0.46);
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

  const dpr = isLowTier ? 1.5 : isDetailed ? 2.5 : 2;
  const logicalHalf = Math.ceil(quantizedSize * 1.45 + 6);
  const pixelDim = Math.ceil(logicalHalf * 2 * dpr);
  const off = document.createElement("canvas");
  off.width = pixelDim;
  off.height = pixelDim;
  const octx = off.getContext("2d");
  if (!octx) return null;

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
  const s = Math.max(11, Math.min(20, size * 0.68));
  const quantizedS = Math.round(s * 2) / 2;
  const variant = resolveGlyphVariant(type, model);

  // 1. Selection lock ring ONLY when clicked/selected, OR subtle dashed sector ring for unoriented area fixes
  if (isSelected) {
    const pulse = 0.5 + 0.5 * Math.sin(timeMs / 240);
    const ringR = s * 1.28 + pulse * 2.5;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  } else if (!hasDirection && variant !== "unknown_contact") {
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, s * 1.08, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(251, 191, 36, 0.72)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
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
  if (variant === "uav_jet") {
    const flicker = 1 + 0.18 * Math.sin(timeMs / 95);
    ctx.fillStyle = "#fde047";
    ctx.beginPath();
    ctx.moveTo(-s * 0.12, s * 0.66);
    ctx.lineTo(0, s * (1.02 * flicker));
    ctx.lineTo(s * 0.12, s * 0.66);
    ctx.closePath();
    ctx.fill();
  } else if (variant === "missile_aeroballistic" || variant === "missile_ballistic") {
    const flare = 1 + 0.24 * Math.sin(timeMs / 75);
    ctx.fillStyle = variant === "missile_aeroballistic" ? "#fda4af" : "#fef08a";
    ctx.beginPath();
    ctx.moveTo(-s * 0.14, s * 0.84);
    ctx.lineTo(0, s * (1.26 * flare));
    ctx.lineTo(s * 0.14, s * 0.84);
    ctx.closePath();
    ctx.fill();
  } else if (variant === "missile_cruise") {
    ctx.fillStyle = "#fef08a";
    ctx.beginPath();
    ctx.arc(0, s * 0.90, s * 0.12, 0, Math.PI * 2);
    ctx.fill();
  } else if (variant === "helicopter") {
    const rotAngle = ((timeMs / 9) % 360) * (Math.PI / 180);
    ctx.save();
    ctx.translate(0, -s * 0.14);
    ctx.rotate(rotAngle);
    ctx.strokeStyle = "#ecfdf5";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(-s * 0.80, 0);
    ctx.lineTo(s * 0.80, 0);
    ctx.moveTo(0, -s * 0.80);
    ctx.lineTo(0, s * 0.80);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}
