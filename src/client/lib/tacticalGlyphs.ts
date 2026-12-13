// src/client/lib/tacticalGlyphs.ts
// Realistic freestanding aerodynamic silhouettes with forward direction vectors.
// No dark circular button backgrounds; clean aerospace geometry rotated to flight heading.

export interface GlyphRenderOptions {
  size: number;
  rotationDeg: number;
  type: string;
  color: string;
  isSelected?: boolean;
  model?: string;
  speedKmh?: number;
  isLowTier?: boolean;
  confidence?: number;
  timeMs?: number;
  hasDirection?: boolean;
  isSensor?: boolean;
}

/**
 * Renders a realistic freestanding aerial target silhouette at (0, 0) oriented along -Y (0 deg).
 * Includes a forward velocity/direction vector arrow and an on-selection reticle.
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
    timeMs = 0,
    hasDirection = true
  } = options;

  ctx.save();

  const s = Math.max(11, Math.min(20, size * 0.68));

  // 1. Selection lock ring ONLY when the user clicked/selected this target (no sticking-out arrows on targets)
  if (isSelected) {
    const pulse = 0.5 + 0.5 * Math.sin(timeMs / 240);
    const ringR = s * 1.25 + pulse * 2.5;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  } else if (!hasDirection && type !== "unknown") {
    // Truthful area-fix cue ring when a target's sector is confirmed (e.g. recon UAV loitering over city)
    // without a stated flight heading — visually distinguishes stationary fixes from directed flight vectors.
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, s * 1.06, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(251, 191, 36, 0.72)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 3. Soft drop shadow so the freestanding silhouette stands out against both Day and Night satellite terrain
  if (!isLowTier) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.88)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 1.5;
  }

  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  if (type === "aircraft") {
    const isAwacs = /E-3|SENTRY|AWACS/i.test(model);
    // Swept-wing jet aircraft silhouette
    ctx.fillStyle = color;
    ctx.strokeStyle = isSelected ? "#ffffff" : "#0f172a";
    ctx.lineWidth = 1.1;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.98); // Nose
    ctx.lineTo(s * 0.14, -s * 0.52);
    ctx.lineTo(s * 0.92, s * 0.10); // Right wingtip leading
    ctx.lineTo(s * 0.92, s * 0.28); // Right wingtip trailing
    ctx.lineTo(s * 0.16, s * 0.06);
    ctx.lineTo(s * 0.13, s * 0.58);
    ctx.lineTo(s * 0.46, s * 0.82); // Right tailplane
    ctx.lineTo(s * 0.46, s * 0.95);
    ctx.lineTo(0, s * 0.78);
    ctx.lineTo(-s * 0.46, s * 0.95); // Left tailplane
    ctx.lineTo(-s * 0.46, s * 0.82);
    ctx.lineTo(-s * 0.13, s * 0.58);
    ctx.lineTo(-s * 0.16, s * 0.06);
    ctx.lineTo(-s * 0.92, s * 0.28); // Left wingtip trailing
    ctx.lineTo(-s * 0.92, s * 0.10); // Left wingtip leading
    ctx.lineTo(-s * 0.14, -s * 0.52);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Cockpit canopy highlight
    ctx.fillStyle = "#e0f2fe";
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.52, s * 0.07, s * 0.18, 0, 0, Math.PI * 2);
    ctx.fill();

    // AWACS dorsal rotodome radar disc (for E-3A Sentry)
    if (isAwacs) {
      ctx.fillStyle = "#0f172a";
      ctx.strokeStyle = "#f8fafc";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(0, s * 0.18, s * 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = "#38bdf8";
      ctx.beginPath();
      ctx.moveTo(-s * 0.24, s * 0.18);
      ctx.lineTo(s * 0.24, s * 0.18);
      ctx.stroke();
    }
  } else if (type === "munition") {
    const isBallistic = /баліст|іскандер|кинджал|циркон|ballistic|iskander|kinzhal|zircon/i.test(model);
    if (isBallistic) {
      // Ballistic / Aeroballistic missile (Iskander-M / Kinzhal / Zircon):
      // Heavy pointed ogive warhead, slender rocket body, 4 cropped delta tail fins (NO cruise wings), bright booster flare
      ctx.fillStyle = "#ff3b1f";
      ctx.strokeStyle = isSelected ? "#ffffff" : "#450a0a";
      ctx.lineWidth = 1.15;

      ctx.beginPath();
      ctx.moveTo(0, -s * 1.08); // Sharp supersonic ogive nose (ПЕРЕД)
      ctx.lineTo(s * 0.21, -s * 0.52);
      ctx.lineTo(s * 0.21, s * 0.44);
      ctx.lineTo(s * 0.52, s * 0.78); // Cropped ballistic delta stabilizer fin
      ctx.lineTo(s * 0.52, s * 0.94);
      ctx.lineTo(s * 0.17, s * 0.80);
      ctx.lineTo(0, s * 0.88);
      ctx.lineTo(-s * 0.17, s * 0.80);
      ctx.lineTo(-s * 0.52, s * 0.94);
      ctx.lineTo(-s * 0.52, s * 0.78);
      ctx.lineTo(-s * 0.21, s * 0.44);
      ctx.lineTo(-s * 0.21, -s * 0.52);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Warhead nose cone highlight
      ctx.fillStyle = "#fed7aa";
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.96);
      ctx.lineTo(s * 0.11, -s * 0.54);
      ctx.lineTo(-s * 0.11, -s * 0.54);
      ctx.closePath();
      ctx.fill();

      // High-intensity ballistic rocket motor plume
      const flare = 1 + 0.22 * Math.sin(timeMs / 90);
      ctx.fillStyle = "#fef08a";
      ctx.beginPath();
      ctx.moveTo(-s * 0.13, s * 0.84);
      ctx.lineTo(0, s * (1.16 * flare));
      ctx.lineTo(s * 0.13, s * 0.84);
      ctx.closePath();
      ctx.fill();
    } else {
      // Cruise missile (Kh-101 / Kalibr / Kh-32 / Kh-59): needle fuselage + swept mid-body cruise wings + tail fins
      ctx.fillStyle = "#f97316";
      ctx.strokeStyle = isSelected ? "#ffffff" : "#431407";
      ctx.lineWidth = 1.1;

      ctx.beginPath();
      ctx.moveTo(0, -s * 1.04); // Pointed warhead nose (ПЕРЕД)
      ctx.lineTo(s * 0.15, -s * 0.56);
      ctx.lineTo(s * 0.15, -s * 0.10);
      ctx.lineTo(s * 0.76, s * 0.22); // Swept cruise wing
      ctx.lineTo(s * 0.76, s * 0.37);
      ctx.lineTo(s * 0.15, s * 0.19);
      ctx.lineTo(s * 0.14, s * 0.68);
      ctx.lineTo(s * 0.42, s * 0.88); // Cruciform tail fin
      ctx.lineTo(s * 0.42, s * 0.98);
      ctx.lineTo(0, s * 0.84);
      ctx.lineTo(-s * 0.42, s * 0.98);
      ctx.lineTo(-s * 0.42, s * 0.88);
      ctx.lineTo(-s * 0.14, s * 0.68);
      ctx.lineTo(-s * 0.15, s * 0.19);
      ctx.lineTo(-s * 0.76, s * 0.37);
      ctx.lineTo(-s * 0.76, s * 0.22);
      ctx.lineTo(-s * 0.15, -s * 0.10);
      ctx.lineTo(-s * 0.15, -s * 0.56);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Fuselage spine highlight
      ctx.strokeStyle = "#ffedd5";
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.86);
      ctx.lineTo(0, s * 0.64);
      ctx.stroke();

      // Turbofan exhaust glow
      ctx.fillStyle = "#fef08a";
      ctx.beginPath();
      ctx.arc(0, s * 0.92, s * 0.13, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (type === "bomb") {
    // Guided glide bomb (КАБ / УМПК) with deployed glide wings
    ctx.fillStyle = "#f59e0b";
    ctx.strokeStyle = isSelected ? "#ffffff" : "#451a03";
    ctx.lineWidth = 1.1;

    ctx.beginPath();
    ctx.moveTo(0, -s * 0.88);
    ctx.lineTo(s * 0.22, -s * 0.46);
    ctx.lineTo(s * 0.22, -s * 0.12);
    ctx.lineTo(s * 0.78, s * 0.10); // Pop-out UMPK wing
    ctx.lineTo(s * 0.78, s * 0.26);
    ctx.lineTo(s * 0.20, s * 0.14);
    ctx.lineTo(s * 0.18, s * 0.62);
    ctx.lineTo(s * 0.40, s * 0.82);
    ctx.lineTo(-s * 0.40, s * 0.82);
    ctx.lineTo(-s * 0.18, s * 0.62);
    ctx.lineTo(-s * 0.20, s * 0.14);
    ctx.lineTo(-s * 0.78, s * 0.26);
    ctx.lineTo(-s * 0.78, s * 0.10);
    ctx.lineTo(-s * 0.22, -s * 0.12);
    ctx.lineTo(-s * 0.22, -s * 0.46);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (type === "fpv") {
    // 4-rotor tactical FPV quadcopter
    ctx.strokeStyle = "#a855f7";
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(-s * 0.55, -s * 0.55);
    ctx.lineTo(s * 0.55, s * 0.55);
    ctx.moveTo(s * 0.55, -s * 0.55);
    ctx.lineTo(-s * 0.55, s * 0.55);
    ctx.stroke();

    ctx.fillStyle = "rgba(168, 85, 247, 0.45)";
    ctx.strokeStyle = "#f3e8ff";
    ctx.lineWidth = 1.0;
    for (const [rx, ry] of [
      [-s * 0.55, -s * 0.55],
      [s * 0.55, -s * 0.55],
      [-s * 0.55, s * 0.55],
      [s * 0.55, s * 0.55]
    ]) {
      ctx.beginPath();
      ctx.arc(rx, ry, s * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  } else if (type === "helicopter") {
    // Helicopter body + tail boom + rotor blades
    ctx.fillStyle = "#10b981";
    ctx.strokeStyle = isSelected ? "#ffffff" : "#064e3b";
    ctx.lineWidth = 1.1;

    ctx.beginPath();
    ctx.ellipse(0, -s * 0.12, s * 0.28, s * 0.50, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-s * 0.08, s * 0.35);
    ctx.lineTo(s * 0.08, s * 0.35);
    ctx.lineTo(s * 0.05, s * 0.88);
    ctx.lineTo(-s * 0.05, s * 0.88);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Animated rotor blades
    const rotAngle = ((timeMs / 9) % 360) * (Math.PI / 180);
    ctx.save();
    ctx.translate(0, -s * 0.12);
    ctx.rotate(rotAngle);
    ctx.strokeStyle = "#ecfdf5";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(-s * 0.78, 0);
    ctx.lineTo(s * 0.78, 0);
    ctx.moveTo(0, -s * 0.78);
    ctx.lineTo(0, s * 0.78);
    ctx.stroke();
    ctx.restore();
  } else if (type === "unknown") {
    // Clean military radar target reticle for rare uncategorized air contacts (NO cartoon exclamation mark!)
    const pulse = 0.5 + 0.5 * Math.sin(timeMs / 360);
    const r = s * 0.72;

    // Pulsing outer radar acquisition ring
    ctx.beginPath();
    ctx.arc(0, 0, r * (1.15 + pulse * 0.18), 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(245, 158, 11, 0.55)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Inner tactical target ring + 4 cardinal crosshair ticks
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

    // Center radar contact dot
    ctx.fillStyle = "#f59e0b";
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.17, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Confirmed UAV silhouettes differentiated strictly by real aerospace class,
    // all oriented nose-forward (-Y = 0°) with ZERO sticking-out arrows!
    const isReconUav = /розвід|recon|orlan|zala|supercam/i.test(model);
    const isJetUav = /реактив|jet/i.test(model);

    if (isReconUav) {
      // Reconnaissance UAV (Orlan-10 / Supercam / ZALA): high-aspect-ratio straight fixed wing + horizontal T-tail
      ctx.fillStyle = "#f59e0b";
      ctx.strokeStyle = isSelected ? "#ffffff" : "#451a03";
      ctx.lineWidth = 1.1;

      ctx.beginPath();
      ctx.moveTo(0, -s * 0.88); // Nose EO/IR optics pod (ПЕРЕД)
      ctx.lineTo(s * 0.12, -s * 0.48);
      ctx.lineTo(s * 0.12, -s * 0.18);
      ctx.lineTo(s * 0.98, -s * 0.10); // Long straight recon wingtip leading
      ctx.lineTo(s * 0.98, s * 0.08);  // Long straight recon wingtip trailing
      ctx.lineTo(s * 0.11, s * 0.08);
      ctx.lineTo(s * 0.09, s * 0.62);
      ctx.lineTo(s * 0.38, s * 0.68);  // Straight horizontal tailplane
      ctx.lineTo(s * 0.38, s * 0.82);
      ctx.lineTo(0, s * 0.76);
      ctx.lineTo(-s * 0.38, s * 0.82);
      ctx.lineTo(-s * 0.38, s * 0.68);
      ctx.lineTo(-s * 0.09, s * 0.62);
      ctx.lineTo(-s * 0.11, s * 0.08);
      ctx.lineTo(-s * 0.98, s * 0.08);
      ctx.lineTo(-s * 0.98, -s * 0.10);
      ctx.lineTo(-s * 0.12, -s * 0.18);
      ctx.lineTo(-s * 0.12, -s * 0.48);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Optical gimbal nose glint
      ctx.fillStyle = "#fef3c7";
      ctx.beginPath();
      ctx.arc(0, -s * 0.56, s * 0.08, 0, Math.PI * 2);
      ctx.fill();
    } else if (isJetUav) {
      // Jet-powered Strike UAV (Реактивний БпЛА / Geran-3 / Shahed-238):
      // Swept supersonic-style delta-jet with side intake strakes, sharp needle nose, and pulsing turbojet flame
      ctx.fillStyle = "#f43f5e";
      ctx.strokeStyle = isSelected ? "#ffffff" : "#4c0519";
      ctx.lineWidth = 1.15;

      ctx.beginPath();
      ctx.moveTo(0, -s * 1.04); // Sharp needle nose cone (ПЕРЕД)
      ctx.lineTo(s * 0.16, -s * 0.46);
      ctx.lineTo(s * 0.28, -s * 0.18); // Side air-intake strake
      ctx.lineTo(s * 0.84, s * 0.42);  // Swept jet delta wingtip
      ctx.lineTo(s * 0.84, s * 0.64);  // Canted stabilizer fin
      ctx.lineTo(s * 0.24, s * 0.44);
      ctx.lineTo(s * 0.16, s * 0.68);  // Turbojet exhaust shroud
      ctx.lineTo(-s * 0.16, s * 0.68);
      ctx.lineTo(-s * 0.24, s * 0.44);
      ctx.lineTo(-s * 0.84, s * 0.64);
      ctx.lineTo(-s * 0.84, s * 0.42);
      ctx.lineTo(-s * 0.28, -s * 0.18);
      ctx.lineTo(-s * 0.16, -s * 0.46);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Crisp fuselage spine highlight
      ctx.strokeStyle = "#ffe4e6";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.88);
      ctx.lineTo(0, s * 0.50);
      ctx.stroke();

      // Pulsing turbojet exhaust plume
      const jetFlicker = 1 + 0.18 * Math.sin(timeMs / 100);
      ctx.fillStyle = "#fde047";
      ctx.beginPath();
      ctx.moveTo(-s * 0.12, s * 0.66);
      ctx.lineTo(0, s * (0.98 * jetFlicker));
      ctx.lineTo(s * 0.12, s * 0.66);
      ctx.closePath();
      ctx.fill();
    } else {
      // Strike UAV (Ударний БпЛА / Shahed-136 / Geran-2): classic triangular delta-wing with vertical wingtip endplates + rear pusher prop
      ctx.fillStyle = color;
      ctx.strokeStyle = isSelected ? "#ffffff" : "#450a0a";
      ctx.lineWidth = 1.15;

      ctx.beginPath();
      ctx.moveTo(0, -s * 0.98); // Sharp forward nose cone (ПЕРЕД)
      ctx.lineTo(s * 0.16, -s * 0.42);
      ctx.lineTo(s * 0.80, s * 0.42); // Delta wingtip leading edge
      ctx.lineTo(s * 0.80, s * 0.66); // Vertical wingtip endplate
      ctx.lineTo(s * 0.68, s * 0.66);
      ctx.lineTo(s * 0.68, s * 0.50);
      ctx.lineTo(s * 0.18, s * 0.46);
      ctx.lineTo(0, s * 0.60); // Rear pusher motor hub
      ctx.lineTo(-s * 0.18, s * 0.46);
      ctx.lineTo(-s * 0.68, s * 0.50);
      ctx.lineTo(-s * 0.68, s * 0.66);
      ctx.lineTo(-s * 0.80, s * 0.66);
      ctx.lineTo(-s * 0.80, s * 0.42);
      ctx.lineTo(-s * 0.16, -s * 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Forward nose & fuselage spine highlight
      ctx.strokeStyle = "#ffe4e6";
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.80);
      ctx.lineTo(0, s * 0.42);
      ctx.stroke();

      // Subtle rear pusher-propeller arc
      ctx.strokeStyle = "rgba(255, 228, 230, 0.72)";
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-s * 0.22, s * 0.66);
      ctx.lineTo(s * 0.22, s * 0.66);
      ctx.stroke();
    }
  }

  ctx.restore();
}
