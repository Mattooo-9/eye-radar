// src/client/lib/tacticalGlyphs.ts
// Photorealistic top-down miniature aerospace silhouettes oriented strictly nose-forward (-Y = 0 deg),
// with authentic real-world military paint/material palettes (matte black/anthracite Geran-2/Shahed-238,
// olive-drab Iskander-M/FAB/helicopter, tactical slate Kh-101/Kinzhal, foam-beige Gerbera decoy,
// sky-camo Orlan-10, two-tone blue-gray fighter camo, cool-gray AWACS with dark rotodome),
// backed by a 3x HiDPI supersampled canonical offscreen sprite cache.
// Zero dark ground shadow blotches, zero forward arrows, zero neon sticker outlines.

export function drawRoundRectPath(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  if (typeof (ctx as any).roundRect === "function") {
    ctx.roundRect(x, y, w, h, rad);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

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

// Photorealistic studio-lit orthographic top-down transparent WebP sprites (256x256, ~46 KB total).
// Centered strictly at (128, 128) nose-up (12 o'clock) with zero cartoon outlines or cast shadows.
const PHOTO_SPRITE_VARIANTS = new Set<GlyphVariant>([
  "uav_geran5",
  "shahed_prop",
  "uav_jet",
  "uav_geran4",
  "uav_recon",
  "uav_decoy",
  "fpv_quad",
  "missile_aeroballistic",
  "missile_ballistic",
  "missile_cruise",
  "kab_bomb",
  "aircraft_fighter",
  "aircraft_awacs",
  "helicopter"
]);
const PHOTO_SPRITE_CACHE = new Map<GlyphVariant, HTMLImageElement | "failed">();
let photoPreloadStarted = false;

function loadPhotoSprite(variant: GlyphVariant): HTMLImageElement | null {
  if (!PHOTO_SPRITE_VARIANTS.has(variant)) return null;
  if (typeof window === "undefined" || typeof Image === "undefined") return null;
  const existing = PHOTO_SPRITE_CACHE.get(variant);
  if (existing === "failed") return null;
  if (existing) {
    return existing.complete && existing.naturalWidth > 0 ? existing : null;
  }
  const img = new Image();
  img.decoding = "async";
  img.onload = () => {
    try {
      (window as any).__eyeRadarWakeCanvas?.();
    } catch {}
  };
  img.onerror = () => {
    PHOTO_SPRITE_CACHE.set(variant, "failed");
  };
  img.src = `/sprites/${variant}.webp`;
  PHOTO_SPRITE_CACHE.set(variant, img);
  return null;
}

function ensurePhotoSpritesPreloaded(): void {
  if (photoPreloadStarted || typeof window === "undefined" || typeof Image === "undefined") return;
  photoPreloadStarted = true;
  for (const v of PHOTO_SPRITE_VARIANTS) {
    loadPhotoSprite(v);
  }
}

export function resolveGlyphVariant(type: string, model: string): GlyphVariant {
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
  if (/геран[ьі]?\s*[_-]?\s*5(?!\d)|geran\s*[_-]?\s*5(?!\d)/i.test(model)) return "uav_geran5";
  if (/геран[ьі]?\s*[_-]?\s*4(?!\d)|geran\s*[_-]?\s*4(?!\d)/i.test(model)) return "uav_geran4";
  if (/shahed\s*[_-]?\s*238|шахед\s*[_-]?\s*238|\b238\b|геран[ьі]?\s*[_-]?\s*3(?!\d)|geran\s*[_-]?\s*3(?!\d)/i.test(model)) {
    return "uav_jet";
  }
  if (/реактив|\bjet\b|drone_jet|shahed_jet/i.test(model)) return "uav_geran5";
  if (/гербер|пароді|імітат/i.test(model)) return "uav_decoy";
  if (/молні|молния|molniya|ланцет|lancet|розвід|recon|orlan|zala|supercam|орлан|суперкам/i.test(model)) {
    return "uav_recon";
  }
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
    const isAwacs = variant === "aircraft_awacs";
    // Fighter: matte tactical two-tone blue-gray air-superiority finish.
    // AWACS: authentic matte tanker cool-gray airframe.
    const bodyGrad = ctx.createLinearGradient(-s * 0.95, -s * 0.65, s * 0.95, s * 0.85);
    if (isAwacs) {
      bodyGrad.addColorStop(0, "#aab6c2");
      bodyGrad.addColorStop(0.38, "#83909d");
      bodyGrad.addColorStop(0.75, "#5c6875");
      bodyGrad.addColorStop(1, "#3b4550");
    } else {
      bodyGrad.addColorStop(0, "#7c91a6");
      bodyGrad.addColorStop(0.30, "#5c7084");
      bodyGrad.addColorStop(0.65, "#425264");
      bodyGrad.addColorStop(1, "#2a3542");
    }
    ctx.fillStyle = isLowTier ? (isAwacs ? "#7c8996" : "#56687c") : bodyGrad;
    ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0)";
    ctx.lineWidth = isSelected ? 1.35 : 0.65;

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

    if (!isLowTier) {
      // Tactical splinter camo patches on fighter wings/spine (authentic Russian/NATO low-viz contrast)
      if (!isAwacs) {
        ctx.fillStyle = "rgba(42, 54, 68, 0.48)";
        ctx.beginPath();
        ctx.moveTo(-s * 0.22, -s * 0.06);
        ctx.lineTo(-s * 0.76, s * 0.11);
        ctx.lineTo(-s * 0.58, s * 0.22);
        ctx.lineTo(-s * 0.22, s * 0.12);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(s * 0.22, -s * 0.12);
        ctx.lineTo(s * 0.66, s * 0.06);
        ctx.lineTo(s * 0.90, s * 0.22);
        ctx.lineTo(s * 0.46, s * 0.18);
        ctx.closePath();
        ctx.fill();
      }

      // Sunlit port LERX bevel
      ctx.strokeStyle = "rgba(226, 232, 240, 0.38)";
      ctx.lineWidth = 0.68;
      ctx.beginPath();
      ctx.moveTo(-s * 0.13, -s * 0.42);
      ctx.quadraticCurveTo(-s * 0.26, -s * 0.20, -s * 0.95, s * 0.15);
      ctx.stroke();

      // Wing trailing control surfaces (flaperons / slats)
      ctx.strokeStyle = "rgba(15, 23, 42, 0.42)";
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
        nacGrad.addColorStop(0, isAwacs ? "#8d9aa7" : "#6c7f92");
        nacGrad.addColorStop(0.5, isAwacs ? "#65717e" : "#495867");
        nacGrad.addColorStop(1, "#2a333e");
        ctx.fillStyle = nacGrad;
        ctx.beginPath();
        drawRoundRectPath(ctx, side === -1 ? -s * 0.16 : s * 0.03, s * 0.04, s * 0.13, s * 0.72, s * 0.04);
        ctx.fill();

        ctx.strokeStyle = side === -1 ? "rgba(226, 232, 240, 0.54)" : "rgba(148, 163, 184, 0.36)";
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(side * s * 0.17, s * 0.36);
        ctx.lineTo(side * s * 0.23, s * 0.78);
        ctx.stroke();
      }

      // Twin burnt-titanium afterburner exhaust petals
      for (const nx of [-s * 0.095, s * 0.03]) {
        ctx.fillStyle = "#1c1f26";
        ctx.strokeStyle = "rgba(148, 163, 184, 0.48)";
        ctx.lineWidth = 0.55;
        ctx.beginPath();
        drawRoundRectPath(ctx, nx, s * 0.76, s * 0.068, s * 0.13, s * 0.018);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Matte dark-charcoal dielectric radar nose cone
    const coneGrad = ctx.createLinearGradient(-s * 0.07, -s * 0.90, s * 0.07, -s * 0.72);
    coneGrad.addColorStop(0, "#3b424c");
    coneGrad.addColorStop(1, "#12151a");
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.quadraticCurveTo(s * 0.08, -s * 0.85, s * 0.076, -s * 0.74);
    ctx.lineTo(-s * 0.076, -s * 0.74);
    ctx.quadraticCurveTo(-s * 0.08, -s * 0.85, 0, -s * 1.05);
    ctx.closePath();
    ctx.fill();

    // Tinted glass bubble canopy (subtle amber-gold anti-radar tint for fighter, sky tint for AWACS)
    const canopyGrad = ctx.createLinearGradient(-s * 0.07, -s * 0.72, s * 0.07, -s * 0.28);
    if (isAwacs) {
      canopyGrad.addColorStop(0, "#7dd3fc");
      canopyGrad.addColorStop(0.42, "#0369a1");
      canopyGrad.addColorStop(1, "#0b1929");
    } else {
      canopyGrad.addColorStop(0, "#cbd5e1");
      canopyGrad.addColorStop(0.28, "#8c7a4c");
      canopyGrad.addColorStop(0.65, "#334155");
      canopyGrad.addColorStop(1, "#0f172a");
    }
    ctx.fillStyle = canopyGrad;
    ctx.strokeStyle = "rgba(203, 213, 225, 0.50)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.49, s * 0.068, s * 0.21, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = "rgba(15, 23, 42, 0.65)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.moveTo(-s * 0.064, -s * 0.54);
    ctx.quadraticCurveTo(0, -s * 0.57, s * 0.064, -s * 0.54);
    ctx.stroke();
    ctx.fillStyle = "rgba(240, 249, 255, 0.72)";
    ctx.beginPath();
    ctx.ellipse(-s * 0.020, -s * 0.58, s * 0.020, s * 0.078, -0.1, 0, Math.PI * 2);
    ctx.fill();

    if (isDetailed && !isLowTier) {
      ctx.strokeStyle = "rgba(15, 23, 42, 0.45)";
      ctx.lineWidth = 0.45;
      ctx.strokeRect(-s * 0.045, -s * 0.18, s * 0.09, s * 0.14);
    }

    if (isAwacs) {
      // Matte dark-charcoal E-3A rotodome dish with pale identification stripes
      const dishGrad = ctx.createRadialGradient(-s * 0.10, s * 0.05, s * 0.04, 0, s * 0.14, s * 0.38);
      dishGrad.addColorStop(0, "#475569");
      dishGrad.addColorStop(0.55, "#1f252e");
      dishGrad.addColorStop(1, "#0d1117");
      ctx.fillStyle = dishGrad;
      ctx.strokeStyle = "rgba(203, 213, 225, 0.72)";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(0, s * 0.14, s * 0.36, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = "rgba(148, 163, 184, 0.38)";
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.arc(0, s * 0.14, s * 0.25, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = "#cbd5e1";
      ctx.fillRect(-s * 0.26, s * 0.108, s * 0.52, s * 0.064);
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(0, s * 0.14, s * 0.055, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "missile_aeroballistic") {
    // Kh-47M2 Kinzhal / Zircon: matte tactical slate-gunmetal lifting body, off-white/cream dielectric nose tip & red stencil bands
    const bodyGrad = ctx.createLinearGradient(-s * 0.24, 0, s * 0.24, 0);
    bodyGrad.addColorStop(0, "#2d333b");
    bodyGrad.addColorStop(0.28, "#7b8491");
    bodyGrad.addColorStop(0.54, "#58616e");
    bodyGrad.addColorStop(0.82, "#353c46");
    bodyGrad.addColorStop(1, "#1e232a");
    ctx.fillStyle = isLowTier ? "#56606d" : bodyGrad;
    ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0)";
    ctx.lineWidth = isSelected ? 1.35 : 0.65;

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

    // Cream/ceramic thermal-shielded nose cone (realistic matte radome tone, not pure white)
    const tipGrad = ctx.createLinearGradient(-s * 0.09, -s * 0.90, s * 0.09, -s * 0.62);
    tipGrad.addColorStop(0, "#d8d1c2");
    tipGrad.addColorStop(0.55, "#b3ab9c");
    tipGrad.addColorStop(1, "#6f695f");
    ctx.fillStyle = tipGrad;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.13);
    ctx.quadraticCurveTo(s * 0.085, -s * 0.82, s * 0.095, -s * 0.60);
    ctx.lineTo(-s * 0.095, -s * 0.60);
    ctx.quadraticCurveTo(-s * 0.085, -s * 0.82, 0, -s * 1.13);
    ctx.closePath();
    ctx.fill();

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(220, 38, 38, 0.88)";
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(-s * 0.10, -s * 0.58);
      ctx.lineTo(s * 0.10, -s * 0.58);
      ctx.moveTo(-s * 0.16, s * 0.18);
      ctx.lineTo(s * 0.16, s * 0.18);
      ctx.stroke();

      ctx.strokeStyle = "rgba(226, 232, 240, 0.34)";
      ctx.lineWidth = 0.72;
      ctx.beginPath();
      ctx.moveTo(-s * 0.04, -s * 0.56);
      ctx.lineTo(-s * 0.04, s * 0.80);
      ctx.stroke();

      // Rear dark titanium fin leading bevels & thrust nozzle
      ctx.strokeStyle = "rgba(203, 213, 225, 0.30)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.21, s * 0.36);
      ctx.lineTo(-s * 0.51, s * 0.78);
      ctx.moveTo(s * 0.21, s * 0.36);
      ctx.lineTo(s * 0.51, s * 0.78);
      ctx.stroke();

      ctx.fillStyle = "#0e1116";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.50)";
      ctx.lineWidth = 0.55;
      ctx.fillRect(-s * 0.11, s * 0.82, s * 0.22, s * 0.09);
      ctx.strokeRect(-s * 0.11, s * 0.82, s * 0.22, s * 0.09);
    }
    return;
  }

  if (variant === "missile_ballistic") {
    // Iskander-M 9M723 / KN-23 / S-300 / S-400: matte Russian military olive-green booster cylinder + dark graphite MaRV cone
    const cylGrad = ctx.createLinearGradient(-s * 0.20, 0, s * 0.20, 0);
    cylGrad.addColorStop(0, "#2f3626");
    cylGrad.addColorStop(0.28, "#72805d");
    cylGrad.addColorStop(0.55, "#556145");
    cylGrad.addColorStop(0.82, "#39422e");
    cylGrad.addColorStop(1, "#22271b");
    ctx.fillStyle = isLowTier ? "#566246" : cylGrad;
    ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0)";
    ctx.lineWidth = isSelected ? 1.35 : 0.65;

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

    // Dark matte graphite MaRV reentry warhead section
    const warheadGrad = ctx.createLinearGradient(-s * 0.14, -s * 0.85, s * 0.14, -s * 0.54);
    warheadGrad.addColorStop(0, "#4b5058");
    warheadGrad.addColorStop(0.45, "#23262b");
    warheadGrad.addColorStop(1, "#111316");
    ctx.fillStyle = warheadGrad;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.07);
    ctx.quadraticCurveTo(s * 0.13, -s * 0.78, s * 0.145, -s * 0.54);
    ctx.lineTo(-s * 0.145, -s * 0.54);
    ctx.quadraticCurveTo(-s * 0.13, -s * 0.78, 0, -s * 1.07);
    ctx.closePath();
    ctx.fill();

    // Red tactical warhead stencil band & steel separation collar
    ctx.strokeStyle = "rgba(220, 38, 38, 0.90)";
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(-s * 0.165, -s * 0.24);
    ctx.lineTo(s * 0.165, -s * 0.24);
    ctx.stroke();

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(18, 22, 14, 0.70)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(-s * 0.15, -s * 0.53);
      ctx.lineTo(s * 0.15, -s * 0.53);
      ctx.moveTo(-s * 0.175, s * 0.40);
      ctx.lineTo(s * 0.175, s * 0.40);
      ctx.stroke();

      // Dark metallic dorsal cable raceway conduit & subtle olive highlight
      ctx.fillStyle = "rgba(20, 24, 18, 0.58)";
      ctx.fillRect(-s * 0.024, -s * 0.50, s * 0.048, s * 1.18);
      ctx.strokeStyle = "rgba(214, 224, 194, 0.36)";
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.moveTo(-s * 0.078, -s * 0.52);
      ctx.lineTo(-s * 0.078, s * 0.72);
      ctx.stroke();
    }
    return;
  }

  if (variant === "missile_cruise") {
    // Kh-101 / Kalibr: matte medium-dark tactical slate-gray stealth fuselage + charcoal nose tip + brushed steel tail duct
    const cylGrad = ctx.createLinearGradient(-s * 0.16, 0, s * 0.16, 0);
    cylGrad.addColorStop(0, "#343b43");
    cylGrad.addColorStop(0.30, "#838d97");
    cylGrad.addColorStop(0.62, "#5b646e");
    cylGrad.addColorStop(1, "#2a3036");
    ctx.fillStyle = isLowTier ? "#626b75" : cylGrad;
    ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0)";
    ctx.lineWidth = isSelected ? 1.35 : 0.65;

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

    // Matte dark-charcoal dielectric nose cone cap
    ctx.fillStyle = "#1f242b";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.04);
    ctx.quadraticCurveTo(s * 0.088, -s * 0.84, s * 0.102, -s * 0.70);
    ctx.lineTo(-s * 0.102, -s * 0.70);
    ctx.quadraticCurveTo(-s * 0.088, -s * 0.84, 0, -s * 1.04);
    ctx.closePath();
    ctx.fill();

    if (!isLowTier) {
      // Sapphire electro-optical nose seeker lens
      ctx.fillStyle = "#090d12";
      ctx.beginPath();
      ctx.arc(0, -s * 0.82, s * 0.048, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(125, 211, 252, 0.75)";
      ctx.beginPath();
      ctx.arc(-s * 0.015, -s * 0.835, s * 0.018, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "rgba(226, 232, 240, 0.34)";
      ctx.lineWidth = 0.72;
      ctx.beginPath();
      ctx.moveTo(-s * 0.04, -s * 0.66);
      ctx.lineTo(-s * 0.04, s * 0.64);
      ctx.stroke();

      ctx.strokeStyle = "rgba(15, 23, 42, 0.50)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.16, s * 0.07);
      ctx.lineTo(-s * 0.80, s * 0.30);
      ctx.moveTo(s * 0.16, s * 0.07);
      ctx.lineTo(s * 0.80, s * 0.30);
      ctx.moveTo(-s * 0.12, -s * 0.24);
      ctx.lineTo(s * 0.12, -s * 0.24);
      ctx.stroke();

      ctx.fillStyle = "#181c22";
      ctx.beginPath();
      drawRoundRectPath(ctx, -s * 0.055, s * 0.34, s * 0.11, s * 0.20, s * 0.04);
      ctx.fill();

      ctx.strokeStyle = "rgba(249, 115, 22, 0.76)";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-s * 0.11, -s * 0.58);
      ctx.lineTo(s * 0.11, -s * 0.58);
      ctx.stroke();
    }
    return;
  }

  if (variant === "kab_bomb") {
    // FAB-500/1500 + UMPK: matte olive-drab warhead + matte anodized gray-aluminum folding wing kit + steel clamps
    const wingGrad = ctx.createLinearGradient(-s * 0.86, 0, s * 0.86, s * 0.32);
    wingGrad.addColorStop(0, "#818b96");
    wingGrad.addColorStop(0.35, "#9ea8b3");
    wingGrad.addColorStop(0.72, "#636c77");
    wingGrad.addColorStop(1, "#3f464e");
    ctx.fillStyle = isLowTier ? "#7b8590" : wingGrad;
    ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0)";
    ctx.lineWidth = 0.65;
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
      ctx.strokeStyle = "rgba(15, 23, 42, 0.48)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.24, s * 0.08);
      ctx.lineTo(-s * 0.82, s * 0.28);
      ctx.moveTo(s * 0.24, s * 0.08);
      ctx.lineTo(s * 0.82, s * 0.28);
      ctx.stroke();
    }

    // Matte Russian olive-green warhead cylinder
    const bodyGrad = ctx.createLinearGradient(-s * 0.22, 0, s * 0.22, 0);
    bodyGrad.addColorStop(0, "#313b27");
    bodyGrad.addColorStop(0.35, "#697751");
    bodyGrad.addColorStop(0.68, "#4c573c");
    bodyGrad.addColorStop(1, "#252c1e");
    ctx.fillStyle = isLowTier ? "#4d593e" : bodyGrad;
    ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0)";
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

    if (!isLowTier) {
      // Steel UMPK mounting clamp bands
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(-s * 0.21, -s * 0.18);
      ctx.lineTo(s * 0.21, -s * 0.18);
      ctx.moveTo(-s * 0.21, s * 0.20);
      ctx.lineTo(s * 0.21, s * 0.20);
      ctx.stroke();

      ctx.strokeStyle = "rgba(15, 23, 42, 0.5)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(-s * 0.36, s * 0.82);
      ctx.lineTo(s * 0.36, s * 0.82);
      ctx.stroke();
    }

    // Brushed brass/steel nose fuze ring
    ctx.fillStyle = "#c9a84c";
    ctx.beginPath();
    ctx.arc(0, -s * 0.84, s * 0.056, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#64748b";
    ctx.beginPath();
    ctx.arc(0, -s * 0.84, s * 0.028, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (variant === "fpv_quad") {
    // Matte dark carbon-weave X-frame arms, dark blue-wrapped LiPo pack, amber strap & anodized motor bells
    ctx.strokeStyle = isSelected ? "#ffffff" : "#3a404a";
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(-s * 0.61, -s * 0.61);
    ctx.lineTo(s * 0.61, s * 0.61);
    ctx.moveTo(s * 0.61, -s * 0.61);
    ctx.lineTo(-s * 0.61, s * 0.61);
    ctx.stroke();

    ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(-s * 0.61, -s * 0.61);
    ctx.lineTo(s * 0.61, s * 0.61);
    ctx.moveTo(s * 0.61, -s * 0.61);
    ctx.lineTo(-s * 0.61, s * 0.61);
    ctx.stroke();

    ctx.fillStyle = "#181b21";
    ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0)";
    ctx.lineWidth = 0.68;
    ctx.beginPath();
    drawRoundRectPath(ctx, -s * 0.19, -s * 0.28, s * 0.38, s * 0.56, s * 0.08);
    ctx.fill();
    ctx.stroke();

    // Matte dark-navy LiPo heatshrink battery pack + Velcro strap
    ctx.fillStyle = "#2b3a4f";
    ctx.fillRect(-s * 0.13, -s * 0.16, s * 0.26, s * 0.34);
    ctx.fillStyle = "#d97706";
    ctx.fillRect(-s * 0.14, -s * 0.02, s * 0.28, s * 0.045);

    ctx.fillStyle = "#090b0f";
    ctx.beginPath();
    ctx.arc(0, -s * 0.24, s * 0.068, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#38bdf8";
    ctx.beginPath();
    ctx.arc(-s * 0.018, -s * 0.255, s * 0.022, 0, Math.PI * 2);
    ctx.fill();

    for (const [rx, ry] of [
      [-s * 0.61, -s * 0.61],
      [s * 0.61, -s * 0.61],
      [-s * 0.61, s * 0.61],
      [s * 0.61, s * 0.61]
    ]) {
      ctx.fillStyle = "rgba(30, 36, 44, 0.22)";
      ctx.strokeStyle = "rgba(203, 213, 225, 0.28)";
      ctx.lineWidth = 0.62;
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.29, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#64748b";
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.085, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#1e2329";
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.036, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "helicopter") {
    // Authentic matte dark olive-green / forest-gray military helicopter (Mi-8 / Mi-24 / Ka-52)
    const heliGrad = ctx.createLinearGradient(-s * 0.28, -s * 0.62, s * 0.28, s * 0.62);
    heliGrad.addColorStop(0, "#667458");
    heliGrad.addColorStop(0.36, "#4c5742");
    heliGrad.addColorStop(0.72, "#353d2e");
    heliGrad.addColorStop(1, "#22271e");
    ctx.fillStyle = isLowTier ? "#434e3a" : heliGrad;
    ctx.strokeStyle = isSelected ? "rgba(255,255,255,0.72)" : "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = isSelected ? 1.35 : 0.65;

    ctx.beginPath();
    ctx.moveTo(-s * 0.56, -s * 0.06);
    ctx.lineTo(s * 0.56, -s * 0.06);
    ctx.lineTo(s * 0.48, s * 0.11);
    ctx.lineTo(-s * 0.48, s * 0.11);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      ctx.fillStyle = "#262b22";
      for (const px of [-s * 0.42, -s * 0.27, s * 0.27, s * 0.42]) {
        ctx.fillRect(px - s * 0.025, -s * 0.09, s * 0.05, s * 0.21);
      }
      ctx.fillStyle = heliGrad;
    }

    ctx.beginPath();
    ctx.ellipse(0, -s * 0.15, s * 0.235, s * 0.47, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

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

    const glassGrad = ctx.createLinearGradient(-s * 0.14, -s * 0.52, s * 0.14, -s * 0.22);
    glassGrad.addColorStop(0, "#60a5fa");
    glassGrad.addColorStop(0.42, "#1e3a5f");
    glassGrad.addColorStop(1, "#080d14");
    ctx.fillStyle = glassGrad;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.42)";
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.37, s * 0.155, s * 0.165, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(25, 30, 22, 0.80)";
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.53);
      ctx.lineTo(0, -s * 0.22);
      ctx.moveTo(-s * 0.14, -s * 0.39);
      ctx.lineTo(s * 0.14, -s * 0.39);
      ctx.stroke();

      ctx.fillStyle = "rgba(224, 242, 254, 0.68)";
      ctx.beginPath();
      ctx.ellipse(-s * 0.055, -s * 0.43, s * 0.036, s * 0.070, -0.22, 0, Math.PI * 2);
      ctx.fill();

      for (const side of [-1, 1]) {
        ctx.fillStyle = "#1c201a";
        ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        drawRoundRectPath(ctx, side === -1 ? -s * 0.15 : s * 0.035, -s * 0.14, s * 0.115, s * 0.24, s * 0.04);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#090b08";
        ctx.fillRect(side === -1 ? -s * 0.19 : s * 0.15, s * 0.02, s * 0.04, s * 0.07);
      }
      ctx.fillStyle = "#64748b";
      ctx.beginPath();
      ctx.arc(0, s * 0.88, s * 0.045, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "uav_recon") {
    // Orlan-10 / Supercam / ZALA: authentic overcast-sky pale blue-gray composite (NOT harsh white)
    const wingGrad = ctx.createLinearGradient(-s * 1.06, -s * 0.2, s * 1.06, s * 0.2);
    wingGrad.addColorStop(0, "#b8c5d3");
    wingGrad.addColorStop(0.42, "#97a8ba");
    wingGrad.addColorStop(0.75, "#748698");
    wingGrad.addColorStop(1, "#536475");
    ctx.fillStyle = isLowTier ? "#94a6b8" : wingGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(15, 23, 42, 0.52)";
    ctx.lineWidth = isSelected ? 1.35 : 0.62;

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
      ctx.strokeStyle = "rgba(30, 41, 59, 0.40)";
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

      ctx.fillStyle = "#d97706";
      ctx.fillRect(-s * 1.05, -s * 0.055, s * 0.06, s * 0.115);
      ctx.fillRect(s * 0.99, -s * 0.055, s * 0.06, s * 0.115);
    }

    // Dark EO/IR optical ball turret
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.arc(0, -s * 0.54, s * 0.088, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (!isLowTier) {
      ctx.fillStyle = "rgba(125, 211, 252, 0.85)";
      ctx.beginPath();
      ctx.arc(-s * 0.026, -s * 0.568, s * 0.03, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (variant === "uav_geran5") {
    // Geran-5: real-world normal cruise-missile layout (~6.0 m long, ~5.5 m straight wing span,
    // span/length ratio ~0.92), cylindrical matte carbon-fiber fuselage, blunt ogive nose,
    // straight high-mounted rectangular-trapezoidal wings, horizontal tail with twin endplate fins,
    // and top-mounted dorsal cylindrical turbojet nacelle (Telefly TF-TJ2000A).
    const carbonFuselage = ctx.createLinearGradient(-s * 0.17, 0, s * 0.17, 0);
    carbonFuselage.addColorStop(0, "#1c2026");
    carbonFuselage.addColorStop(0.28, "#3e4652");
    carbonFuselage.addColorStop(0.50, "#505a68");
    carbonFuselage.addColorStop(0.75, "#2b313a");
    carbonFuselage.addColorStop(1, "#14181e");

    const carbonWing = ctx.createLinearGradient(0, -s * 0.16, 0, s * 0.20);
    carbonWing.addColorStop(0, "#464f5d");
    carbonWing.addColorStop(0.45, "#2f3640");
    carbonWing.addColorStop(1, "#1a1f26");

    const outlineStroke = isSelected ? "#ffffff" : "rgba(203, 213, 225, 0.42)";
    const outlineWidth = isSelected ? 1.45 : 0.68;

    // 1. Straight horizontal tail stabilizer + twin vertical endplate fins (drawn beneath dorsal nacelle)
    ctx.fillStyle = isLowTier ? "#2f3640" : carbonWing;
    ctx.strokeStyle = outlineStroke;
    ctx.lineWidth = outlineWidth;
    ctx.beginPath();
    ctx.moveTo(-s * 0.44, s * 0.62);
    ctx.lineTo(s * 0.44, s * 0.62);
    ctx.lineTo(s * 0.42, s * 0.77);
    ctx.lineTo(-s * 0.42, s * 0.77);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Twin vertical endplate fins on stabilizer tips (top-down carbon fin plates)
    ctx.fillStyle = "#181c23";
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(203, 213, 225, 0.38)";
    ctx.lineWidth = 0.55;
    ctx.fillRect(-s * 0.455, s * 0.59, s * 0.055, s * 0.23);
    ctx.strokeRect(-s * 0.455, s * 0.59, s * 0.055, s * 0.23);
    ctx.fillRect(s * 0.40, s * 0.59, s * 0.055, s * 0.23);
    ctx.strokeRect(s * 0.40, s * 0.59, s * 0.055, s * 0.23);

    // 2. Straight high-mounted wings (~5.5 m span vs ~6.0 m fuselage length)
    ctx.fillStyle = isLowTier ? "#323a46" : carbonWing;
    ctx.strokeStyle = outlineStroke;
    ctx.lineWidth = outlineWidth;
    ctx.beginPath();
    ctx.moveTo(-s * 0.90, -s * 0.10);
    ctx.lineTo(s * 0.90, -s * 0.10);
    ctx.lineTo(s * 0.90, s * 0.11);
    ctx.lineTo(s * 0.16, s * 0.19);
    ctx.lineTo(-s * 0.16, s * 0.19);
    ctx.lineTo(-s * 0.90, s * 0.11);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 3. Cylindrical cruise-missile fuselage with blunt ogive warhead nose
    ctx.fillStyle = isLowTier ? "#374151" : carbonFuselage;
    ctx.strokeStyle = outlineStroke;
    ctx.lineWidth = outlineWidth;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.02);
    ctx.bezierCurveTo(s * 0.105, -s * 0.98, s * 0.16, -s * 0.78, s * 0.165, -s * 0.56);
    ctx.lineTo(s * 0.165, s * 0.58);
    ctx.quadraticCurveTo(s * 0.155, s * 0.74, s * 0.11, s * 0.81);
    ctx.lineTo(-s * 0.11, s * 0.81);
    ctx.quadraticCurveTo(-s * 0.155, s * 0.74, -s * 0.165, s * 0.58);
    ctx.lineTo(-s * 0.165, -s * 0.56);
    ctx.bezierCurveTo(-s * 0.16, -s * 0.78, -s * 0.105, -s * 0.98, 0, -s * 1.02);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (!isLowTier) {
      // Subtle wing leading-edge highlight & aileron panel seams
      ctx.strokeStyle = "rgba(226, 232, 240, 0.28)";
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.moveTo(-s * 0.88, -s * 0.085);
      ctx.lineTo(s * 0.88, -s * 0.085);
      ctx.stroke();

      ctx.strokeStyle = "rgba(0, 0, 0, 0.50)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.22, s * 0.13);
      ctx.lineTo(-s * 0.86, s * 0.07);
      ctx.moveTo(s * 0.22, s * 0.13);
      ctx.lineTo(s * 0.86, s * 0.07);
      ctx.moveTo(-s * 0.18, s * 0.72);
      ctx.lineTo(-s * 0.39, s * 0.72);
      ctx.moveTo(s * 0.18, s * 0.72);
      ctx.lineTo(s * 0.39, s * 0.72);
      ctx.stroke();

      // Crimson warhead collar band forward of wing root
      ctx.strokeStyle = "rgba(244, 63, 94, 0.86)";
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(-s * 0.155, -s * 0.44);
      ctx.lineTo(s * 0.155, -s * 0.44);
      ctx.stroke();

      // High-wing center fairing seam across fuselage spine
      ctx.fillStyle = "rgba(63, 72, 86, 0.75)";
      ctx.fillRect(-s * 0.16, -s * 0.10, s * 0.32, s * 0.28);
      ctx.strokeStyle = "rgba(15, 23, 42, 0.60)";
      ctx.lineWidth = 0.55;
      ctx.strokeRect(-s * 0.16, -s * 0.10, s * 0.32, s * 0.28);

      // 4. External dorsal cylindrical turbojet nacelle (Telefly TF-TJ2000A) mounted above aft fuselage
      const podGrad = ctx.createLinearGradient(-s * 0.105, 0, s * 0.105, 0);
      podGrad.addColorStop(0, "#11151a");
      podGrad.addColorStop(0.32, "#475569");
      podGrad.addColorStop(0.55, "#64748b");
      podGrad.addColorStop(0.80, "#27303f");
      podGrad.addColorStop(1, "#0f1318");
      ctx.fillStyle = podGrad;
      ctx.strokeStyle = "rgba(203, 213, 225, 0.45)";
      ctx.lineWidth = 0.62;
      ctx.beginPath();
      ctx.moveTo(-s * 0.095, s * 0.08);
      ctx.quadraticCurveTo(0, s * 0.02, s * 0.095, s * 0.08);
      ctx.lineTo(s * 0.105, s * 0.74);
      ctx.lineTo(s * 0.085, s * 0.84);
      ctx.lineTo(-s * 0.085, s * 0.84);
      ctx.lineTo(-s * 0.105, s * 0.74);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Dark circular forward turbojet intake lip
      ctx.fillStyle = "#05070b";
      ctx.strokeStyle = "rgba(226, 232, 240, 0.48)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.ellipse(0, s * 0.085, s * 0.072, s * 0.048, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Nacelle clamp rings + metallic exhaust nozzle rim
      ctx.strokeStyle = "rgba(15, 23, 42, 0.68)";
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.moveTo(-s * 0.098, s * 0.30);
      ctx.lineTo(s * 0.098, s * 0.30);
      ctx.moveTo(-s * 0.102, s * 0.56);
      ctx.lineTo(s * 0.102, s * 0.56);
      ctx.stroke();

      ctx.fillStyle = "#64748b";
      ctx.fillRect(-s * 0.082, s * 0.78, s * 0.164, s * 0.06);

      // Subtle dorsal specular line along nose cone
      ctx.strokeStyle = "rgba(226, 232, 240, 0.32)";
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(-s * 0.035, -s * 0.90);
      ctx.lineTo(-s * 0.035, -s * 0.16);
      ctx.stroke();
    }
    return;
  }

  if (variant === "uav_geran4") {
    // Geran-4: authentic matte tactical desert-khaki / olive-brown composite delta (distinct from black Shahed!)
    const g4Grad = ctx.createLinearGradient(-s * 0.85, -s * 0.95, s * 0.85, s * 0.72);
    g4Grad.addColorStop(0, "#8f8266");
    g4Grad.addColorStop(0.32, "#73674f");
    g4Grad.addColorStop(0.68, "#564d3b");
    g4Grad.addColorStop(1, "#3a3326");
    ctx.fillStyle = isLowTier ? "#6b6049" : g4Grad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(229, 221, 200, 0.32)";
    ctx.lineWidth = isSelected ? 1.5 : 0.65;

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

    ctx.fillStyle = "#1c1917";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.03);
    ctx.quadraticCurveTo(s * 0.11, -s * 0.78, s * 0.12, -s * 0.66);
    ctx.lineTo(-s * 0.12, -s * 0.66);
    ctx.quadraticCurveTo(-s * 0.11, -s * 0.78, 0, -s * 1.03);
    ctx.closePath();
    ctx.fill();

    // Muted amber-orange wingtip fence markings
    ctx.fillStyle = "#ea580c";
    ctx.fillRect(-s * 0.90, s * 0.42, s * 0.068, s * 0.24);
    ctx.fillRect(s * 0.832, s * 0.42, s * 0.068, s * 0.24);

    if (!isLowTier) {
      ctx.strokeStyle = "rgba(28, 25, 23, 0.50)";
      ctx.lineWidth = 0.55;
      ctx.beginPath();
      ctx.moveTo(-s * 0.24, s * 0.38);
      ctx.lineTo(-s * 0.72, s * 0.47);
      ctx.moveTo(s * 0.24, s * 0.38);
      ctx.lineTo(s * 0.72, s * 0.47);
      ctx.moveTo(-s * 0.14, -s * 0.40);
      ctx.lineTo(s * 0.14, -s * 0.40);
      ctx.stroke();

      ctx.fillStyle = "#292524";
      ctx.beginPath();
      drawRoundRectPath(ctx, -s * 0.47, s * 0.33, s * 0.055, s * 0.15, s * 0.02);
      drawRoundRectPath(ctx, s * 0.415, s * 0.33, s * 0.055, s * 0.15, s * 0.02);
      ctx.fill();

      ctx.fillStyle = "#171412";
      ctx.beginPath();
      drawRoundRectPath(ctx, -s * 0.10, s * 0.49, s * 0.20, s * 0.16, s * 0.03);
      ctx.fill();
    }
    return;
  }

  if (variant === "uav_decoy") {
    // Gerbera / Parodiya / Molniya: authentic unpainted molded EPS foam / plywood pale warm-beige (NOT white)
    const decoyGrad = ctx.createLinearGradient(-s * 0.9, -s * 0.4, s * 0.9, s * 0.6);
    decoyGrad.addColorStop(0, "#d6cbb5");
    decoyGrad.addColorStop(0.55, "#b7a98d");
    decoyGrad.addColorStop(1, "#8d7e66");
    ctx.fillStyle = isLowTier ? "#b7a98d" : decoyGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(68, 60, 48, 0.56)";
    ctx.lineWidth = isSelected ? 1.35 : 0.62;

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
      // Packing-tape / plywood seam lines
      ctx.strokeStyle = "rgba(120, 96, 62, 0.45)";
      ctx.lineWidth = 0.65;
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
    // Shahed-238 / Geran-3 (Jet): real-world matte jet-black RAM / carbon-composite stealth paint
    // with crisp satin leading-edge rim highlight so it reads unmistakably over night terrain.
    const jetGrad = ctx.createLinearGradient(-s * 0.75, -s * 0.9, s * 0.75, s * 0.7);
    jetGrad.addColorStop(0, "#383d47");
    jetGrad.addColorStop(0.28, "#23272e");
    jetGrad.addColorStop(0.66, "#16191e");
    jetGrad.addColorStop(1, "#0d0f13");
    ctx.fillStyle = isLowTier ? "#262a31" : jetGrad;
    ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(203, 213, 225, 0.42)";
    ctx.lineWidth = isSelected ? 1.5 : 0.72;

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

    ctx.fillStyle = "#0a0b0e";
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.03);
    ctx.quadraticCurveTo(s * 0.085, -s * 0.80, s * 0.095, -s * 0.67);
    ctx.lineTo(-s * 0.095, -s * 0.67);
    ctx.quadraticCurveTo(-s * 0.085, -s * 0.80, 0, -s * 1.03);
    ctx.closePath();
    ctx.fill();

    if (!isLowTier) {
      // Satin skylight glint along port bevel & spine
      ctx.strokeStyle = "rgba(226, 232, 240, 0.30)";
      ctx.lineWidth = 0.72;
      ctx.beginPath();
      ctx.moveTo(-s * 0.035, -s * 0.64);
      ctx.lineTo(-s * 0.035, -s * 0.02);
      ctx.moveTo(-s * 0.24, -s * 0.16);
      ctx.lineTo(-s * 0.83, s * 0.41);
      ctx.stroke();

      const intakeGrad = ctx.createLinearGradient(0, s * 0.0, 0, s * 0.30);
      intakeGrad.addColorStop(0, "#020305");
      intakeGrad.addColorStop(0.5, "#15181f");
      intakeGrad.addColorStop(1, "#4b5563");
      ctx.fillStyle = intakeGrad;
      ctx.strokeStyle = "rgba(203, 213, 225, 0.42)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.ellipse(0, s * 0.13, s * 0.088, s * 0.145, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "rgba(100, 116, 139, 0.32)";
      ctx.beginPath();
      ctx.ellipse(0, s * 0.33, s * 0.085, s * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();

      // Crimson nose warning stripe
      ctx.strokeStyle = "rgba(244, 63, 94, 0.90)";
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(-s * 0.105, -s * 0.65);
      ctx.lineTo(s * 0.105, -s * 0.65);
      ctx.stroke();

      ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
      ctx.lineWidth = 0.5;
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

    ctx.fillStyle = "#3b424e";
    ctx.strokeStyle = "rgba(203, 213, 225, 0.48)";
    ctx.lineWidth = 0.55;
    ctx.fillRect(-s * 0.115, s * 0.61, s * 0.23, s * 0.075);
    ctx.strokeRect(-s * 0.115, s * 0.61, s * 0.23, s * 0.075);
    return;
  }

  // Default: Strike UAV (Shahed-136 / Geran-2)
  // Real-world late-production Geran-2 finish: matte dark anthracite-black night paint
  // with crisp satin rim highlight, gunmetal warhead cap, weathered composite seams, MD-550 pusher cowl.
  const shahedGrad = ctx.createLinearGradient(-s * 0.78, -s * 0.95, s * 0.78, s * 0.68);
  shahedGrad.addColorStop(0, "#434954");
  shahedGrad.addColorStop(0.30, "#2c313a");
  shahedGrad.addColorStop(0.66, "#1d2128");
  shahedGrad.addColorStop(1, "#12151a");
  ctx.fillStyle = isLowTier ? "#2b3038" : shahedGrad;
  ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(203, 213, 225, 0.44)";
  ctx.lineWidth = isSelected ? 1.5 : 0.74;

  ctx.beginPath();
  ctx.moveTo(0, -s * 1.02);
  ctx.bezierCurveTo(s * 0.115, -s * 0.76, s * 0.145, -s * 0.50, s * 0.205, -s * 0.30);
  ctx.quadraticCurveTo(s * 0.45, -s * 0.02, s * 0.85, s * 0.40);
  ctx.lineTo(s * 0.85, s * 0.68);
  ctx.lineTo(s * 0.71, s * 0.68);
  ctx.lineTo(s * 0.69, s * 0.49);
  ctx.quadraticCurveTo(s * 0.38, s * 0.45, s * 0.185, s * 0.46);
  ctx.lineTo(s * 0.11, s * 0.63);
  ctx.lineTo(-s * 0.11, s * 0.63);
  ctx.lineTo(-s * 0.185, s * 0.46);
  ctx.quadraticCurveTo(-s * 0.38, s * 0.45, -s * 0.69, s * 0.49);
  ctx.lineTo(-s * 0.71, s * 0.68);
  ctx.lineTo(-s * 0.85, s * 0.68);
  ctx.lineTo(-s * 0.85, s * 0.40);
  ctx.quadraticCurveTo(-s * 0.45, -s * 0.02, -s * 0.205, -s * 0.30);
  ctx.bezierCurveTo(-s * 0.145, -s * 0.50, -s * 0.115, -s * 0.76, 0, -s * 1.02);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Gunmetal dielectric warhead nose cap
  const noseGrad = ctx.createLinearGradient(-s * 0.10, -s * 0.90, s * 0.10, -s * 0.66);
  noseGrad.addColorStop(0, "#2f333b");
  noseGrad.addColorStop(0.5, "#111317");
  noseGrad.addColorStop(1, "#07080a");
  ctx.fillStyle = noseGrad;
  ctx.beginPath();
  ctx.moveTo(0, -s * 1.005);
  ctx.quadraticCurveTo(s * 0.095, -s * 0.78, s * 0.108, -s * 0.65);
  ctx.lineTo(-s * 0.108, -s * 0.65);
  ctx.quadraticCurveTo(-s * 0.095, -s * 0.78, 0, -s * 1.005);
  ctx.closePath();
  ctx.fill();

  if (!isLowTier) {
    // Satin overhead-port edge highlight so black composite pops naturally on night terrain
    ctx.strokeStyle = "rgba(226, 232, 240, 0.32)";
    ctx.lineWidth = 0.78;
    ctx.beginPath();
    ctx.moveTo(-s * 0.035, -s * 0.62);
    ctx.lineTo(-s * 0.035, s * 0.45);
    ctx.moveTo(-s * 0.21, -s * 0.28);
    ctx.quadraticCurveTo(-s * 0.45, 0, -s * 0.82, s * 0.39);
    ctx.stroke();

    // Avionics/fuel hatch seams
    ctx.strokeStyle = "rgba(148, 163, 184, 0.24)";
    ctx.lineWidth = 0.5;
    ctx.strokeRect(-s * 0.09, -s * 0.46, s * 0.18, s * 0.20);
    ctx.strokeRect(-s * 0.10, -s * 0.18, s * 0.20, s * 0.24);
    ctx.beginPath();
    ctx.moveTo(-s * 0.135, -s * 0.64);
    ctx.lineTo(s * 0.135, -s * 0.64);
    ctx.stroke();

    // MD-550 boxer pusher engine cowl with cooling fins
    ctx.fillStyle = "#0f1115";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.50)";
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    drawRoundRectPath(ctx, -s * 0.105, s * 0.47, s * 0.21, s * 0.155, s * 0.032);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = "rgba(203, 213, 225, 0.36)";
    ctx.lineWidth = 0.45;
    ctx.beginPath();
    ctx.moveTo(-s * 0.08, s * 0.51); ctx.lineTo(s * 0.08, s * 0.51);
    ctx.moveTo(-s * 0.08, s * 0.55); ctx.lineTo(s * 0.08, s * 0.55);
    ctx.moveTo(-s * 0.08, s * 0.59); ctx.lineTo(s * 0.08, s * 0.59);
    ctx.stroke();

    // Elevon hinges & actuator fairings
    ctx.strokeStyle = "rgba(148, 163, 184, 0.26)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.moveTo(-s * 0.22, s * 0.37);
    ctx.lineTo(-s * 0.66, s * 0.45);
    ctx.moveTo(s * 0.22, s * 0.37);
    ctx.lineTo(s * 0.66, s * 0.45);
    ctx.stroke();
    ctx.fillStyle = "#3f4652";
    ctx.fillRect(-s * 0.45, s * 0.35, s * 0.036, s * 0.10);
    ctx.fillRect(s * 0.414, s * 0.35, s * 0.036, s * 0.10);

    // Subtle red wingtip endplate identification accent
    ctx.fillStyle = isSelected ? "#ffffff" : (color || "#dc2626");
    ctx.fillRect(-s * 0.835, s * 0.43, s * 0.052, s * 0.21);
    ctx.fillRect(s * 0.783, s * 0.43, s * 0.052, s * 0.21);
  }

  if (isDetailed && !isLowTier) {
    ctx.strokeStyle = "rgba(148, 163, 184, 0.20)";
    ctx.lineWidth = 0.46;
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
    SPRITE_CACHE.delete(key);
    SPRITE_CACHE.set(key, hit);
    return hit;
  }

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
  const glow = ctx.createRadialGradient(0, tailY + length * 0.14, 0, 0, tailY + length * 0.14, halfWidth * 2.5);
  glow.addColorStop(0, coreColor);
  glow.addColorStop(0.38, midColor);
  glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, tailY + length * 0.14, halfWidth * 2.5, 0, Math.PI * 2);
  ctx.fill();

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
 * Renders a photorealistic top-down aerial target silhouette with authentic real-world military paint colors
 * at (0, 0) oriented strictly nose-forward along -Y (0 deg).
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
  const s = Math.max(7, Math.min(34, size));
  const variant = resolveGlyphVariant(type, model);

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

  // 1. Prefer photorealistic orthographic top-down transparent WebP photo sprite (zero outlines!)
  ensurePhotoSpritesPreloaded();
  const photoImg = loadPhotoSprite(variant);
  if (photoImg) {
    // Realistic subtle exhaust glow strictly behind jet/rocket nozzles (never over piston drones)
    if (variant === "uav_jet" || variant === "uav_geran5") {
      const nozzleY = variant === "uav_geran5" ? s * 0.90 : s * 0.72;
      const flicker = 1 + 0.14 * Math.sin(timeMs / 82);
      drawMachPlume(
        ctx,
        nozzleY,
        s * 0.085,
        s * 0.36 * flicker,
        "rgba(244, 63, 94, 0.32)",
        "rgba(251, 146, 60, 0.72)",
        "rgba(254, 249, 195, 0.92)",
        !isLowTier
      );
    } else if (variant === "missile_aeroballistic" || variant === "missile_ballistic") {
      const flare = 1 + 0.15 * Math.sin(timeMs / 68);
      drawMachPlume(
        ctx,
        s * 1.02,
        s * 0.085,
        s * 0.42 * flare,
        variant === "missile_aeroballistic" ? "rgba(244, 63, 94, 0.32)" : "rgba(249, 115, 22, 0.34)",
        variant === "missile_aeroballistic" ? "rgba(251, 113, 133, 0.70)" : "rgba(251, 191, 36, 0.76)",
        "rgba(254, 249, 195, 0.92)",
        !isLowTier
      );
    } else if (variant === "missile_cruise") {
      const cFlicker = 1 + 0.12 * Math.sin(timeMs / 95);
      drawMachPlume(
        ctx,
        s * 0.98,
        s * 0.058,
        s * 0.28 * cFlicker,
        "rgba(234, 88, 12, 0.28)",
        "rgba(251, 146, 60, 0.68)",
        "rgba(255, 247, 237, 0.90)",
        false
      );
    } else if (variant === "aircraft_fighter" && !isLowTier && speedKmh >= 650) {
      const abFlicker = 1 + 0.14 * Math.sin(timeMs / 72);
      for (const nx of [-s * 0.075, s * 0.075]) {
        ctx.save();
        ctx.translate(nx, 0);
        drawMachPlume(
          ctx,
          s * 0.94,
          s * 0.036,
          s * 0.26 * abFlicker,
          "rgba(59, 130, 246, 0.30)",
          "rgba(125, 211, 252, 0.68)",
          "rgba(240, 249, 255, 0.92)",
          false
        );
        ctx.restore();
      }
    }

    // Crisp supersampled photo blit strictly centered on (0, 0) -> glued to exact (lat, lon) coordinate
    const prevSmooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in ctx) {
      ctx.imageSmoothingQuality = isLowTier ? "medium" : "high";
    }
    const drawHalf = s * 1.18;
    ctx.drawImage(photoImg, -drawHalf, -drawHalf, drawHalf * 2, drawHalf * 2);
    ctx.imageSmoothingEnabled = prevSmooth;
    ctx.restore();
    return;
  }

  // 2. Fallback Canvas2D studio-shaded airframe (used while WebP loads or for classes pending quota reset)
  // Dynamic volumetric propulsion plumes behind tail nozzle
  if (variant === "uav_jet" || variant === "uav_geran5") {
    const baseTailY = variant === "uav_geran5" ? s * 0.84 : s * 0.67;
    const flicker = 1 + 0.16 * Math.sin(timeMs / 82);
    drawMachPlume(
      ctx,
      baseTailY,
      s * 0.105,
      s * 0.52 * flicker,
      "rgba(244, 63, 94, 0.44)",
      "rgba(251, 146, 60, 0.84)",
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
  } else if (variant === "aircraft_fighter" && !isLowTier && speedKmh >= 650) {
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

  // 2. Single-drawImage supersampled canonical HiDPI sprite blit
  const sprite = getOrBakeSprite(variant, color, isSelected, isLowTier);
  if (sprite) {
    const prevSmooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in ctx) {
      ctx.imageSmoothingQuality = "high";
    }
    const drawHalf = sprite.logicalHalf * (s / sprite.canonicalSize);
    ctx.drawImage(sprite.canvas, -drawHalf, -drawHalf, drawHalf * 2, drawHalf * 2);
    ctx.imageSmoothingEnabled = prevSmooth;
  } else {
    drawStaticAirframe(ctx, variant, s, color, isSelected, isLowTier, isDetailed);
  }

  // 3. Animated props, 5-blade dark rotor disc with yellow safety tips, AWACS sweep & nav beacons
  if (variant === "shahed_prop" || variant === "uav_geran4" || variant === "uav_recon" || variant === "uav_decoy") {
    const propY = s * (variant === "uav_recon" ? -0.93 : variant === "uav_decoy" ? 0.88 : 0.67);
    const bladeLen = s * (0.26 + 0.025 * Math.sin(timeMs / 24));
    ctx.fillStyle = "rgba(148, 163, 184, 0.16)";
    ctx.beginPath();
    ctx.ellipse(0, propY, s * 0.28, s * 0.055, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(203, 213, 225, 0.58)";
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
      ctx.fillStyle = "rgba(148, 163, 184, 0.18)";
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
      ctx.strokeStyle = "rgba(100, 116, 139, 0.78)";
      ctx.lineWidth = 0.95;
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
    const washGrad = ctx.createRadialGradient(0, 0, s * 0.10, 0, 0, s * 0.88);
    washGrad.addColorStop(0, "rgba(226, 232, 240, 0.02)");
    washGrad.addColorStop(0.78, "rgba(226, 232, 240, 0.06)");
    washGrad.addColorStop(1, "rgba(226, 232, 240, 0.12)");
    ctx.fillStyle = washGrad;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.88, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(226, 232, 240, 0.14)";
    ctx.lineWidth = 0.65;
    ctx.stroke();

    ctx.rotate(rotAngle);
    for (let b = 0; b < 5; b++) {
      const a = (b * Math.PI * 2) / 5;
      ctx.save();
      ctx.rotate(a);
      if (!isLowTier) {
        ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, s * 0.86, -0.18, 0);
        ctx.closePath();
        ctx.fill();
      }
      // Dark matte composite main rotor blades with authentic yellow safety tips
      ctx.strokeStyle = "rgba(30, 35, 32, 0.88)";
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.moveTo(s * 0.08, 0);
      ctx.lineTo(s * 0.80, 0);
      ctx.stroke();
      ctx.strokeStyle = "rgba(234, 179, 8, 0.85)";
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.moveTo(s * 0.80, 0);
      ctx.lineTo(s * 0.87, 0);
      ctx.stroke();
      ctx.restore();
    }
    ctx.fillStyle = "#1c201a";
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 0.65;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.085, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    if (!isLowTier) {
      const tailLen = s * (0.14 + 0.03 * Math.sin(timeMs / 18));
      ctx.strokeStyle = "rgba(203, 213, 225, 0.56)";
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(-s * 0.14, s * 0.88 - tailLen);
      ctx.lineTo(-s * 0.14, s * 0.88 + tailLen);
      ctx.stroke();
    }
  } else if (variant === "aircraft_awacs" && !isLowTier) {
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
