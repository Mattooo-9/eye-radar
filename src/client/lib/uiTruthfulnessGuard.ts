// src/client/lib/uiTruthfulnessGuard.ts
// Independent client-side UI truthfulness verifier & epistemic state classifier.
// Rejects fabricated, uncorroborated, Telegram-scraped, aftermath-contaminated,
// commercial airliner, or out-of-theater packets BEFORE they can render on map, drawer, or cards.

import type { TrackPacket } from "../hooks/useWsRadar.js";
import { isCivilAviation } from "./trackStore.js";

export type EpistemicState = "confirmed" | "unverified" | "unknown_state";

export interface UiTruthfulnessStats {
  checkedCount: number;
  rejectedCount: number;
  lastRejections: Array<{ id: string; reason: string; at: number }>;
}

const AFTERMATH_NEWS_RE =
  /учх|червон[а-яіїєґ]*\s+хрест|постраждал|пошкоджен|гордість|бібліотек|посол|криволап/i;
const UNKNOWN_SIREN_MODEL_RE =
  /повітряна тривога|тип не підтверджено|невідома повітряна ціль/i;
const SYNTHETIC_MARKER_RE = /simulation|симуляц|synthetic|dummy|drill/i;

const guardStats: UiTruthfulnessStats = {
  checkedCount: 0,
  rejectedCount: 0,
  lastRejections: []
};

export function getUiTruthfulnessStats(): UiTruthfulnessStats {
  return {
    checkedCount: guardStats.checkedCount,
    rejectedCount: guardStats.rejectedCount,
    lastRejections: [...guardStats.lastRejections]
  };
}

export function resetUiTruthfulnessStats(): void {
  guardStats.checkedCount = 0;
  guardStats.rejectedCount = 0;
  guardStats.lastRejections = [];
}

/**
 * Classifies the epistemic reliability of a display packet into 3 non-overlapping UI states:
 * - "confirmed": verified air threat dispatch (ПС ЗСУ / ОВА), artillery/combat threat, or live ADS-B transponder
 * - "unverified": crowdsourced eyewitness report (citizen-*)
 * - "unknown_state": generic civil-defense district siren without confirmed weapon type (unknown)
 */
export function getPacketEpistemicState(
  packet: TrackPacket,
  liveDiag?: { lifecycle?: string; provenanceStr?: string } | null
): EpistemicState {
  const [id, type, , , , , , , , , , rawModel, rawCallsign] = packet;
  const model = String(rawModel || "");
  const callsign = String(rawCallsign || "");

  if (
    id.startsWith("citizen-") ||
    id.startsWith("osint-unverified-") ||
    /очевидець|неперевірен|неофіційн/i.test(callsign) ||
    /\(неперевірене\)/i.test(model)
  ) {
    return "unverified";
  }

  if (type === "unknown" || UNKNOWN_SIREN_MODEL_RE.test(model)) {
    return "unknown_state";
  }

  if (
    id.startsWith("osint-dsns-") &&
    liveDiag &&
    typeof liveDiag.provenanceStr === "string" &&
    !liveDiag.provenanceStr.includes("зведення: «") &&
    !/артобстріл|бомб/i.test(model)
  ) {
    return "unknown_state";
  }

  return "confirmed";
}

/**
 * Map-target gate: a civil-defense siren without a confirmed weapon type is NOT an airborne target.
 * Such sirens are shown only on the oblast alert layer, never as a target icon on the radar map.
 */
export function isConfirmedAirTargetPacket(packet: TrackPacket): boolean {
  const type = packet[1];
  const model = String(packet[11] || "");
  if (type === "unknown") return false;
  if (UNKNOWN_SIREN_MODEL_RE.test(model)) return false;
  return true;
}

/**
 * Independent client-side verification gate: rejects any packet showing signs of
 * fabrication, synthetic simulation, Telegram handle leakage, commercial airliner
 * clutter, out-of-Ukraine bounds, false sub-2.5km OSINT precision, or news contamination.
 */
export function inspectPacketTruthfulness(
  packet: TrackPacket,
  now = Date.now()
): { valid: boolean; reason?: string } {
  const [id, , lat, lon, , speed, , , uncertaintyRadius, , altitude, rawModel, rawCallsign] = packet;
  const model = String(rawModel || "").trim();
  const callsign = String(rawCallsign || "").trim();

  if (!id || typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { valid: false, reason: "invalid_coordinates" };
  }

  if (lat < 44.0 || lat > 52.6 || lon < 22.0 || lon > 40.5) {
    return { valid: false, reason: "outside_ukraine_theater" };
  }

  if (
    id.startsWith("sim-") ||
    callsign.toUpperCase() === "SIM" ||
    SYNTHETIC_MARKER_RE.test(model)
  ) {
    return { valid: false, reason: "synthetic_or_simulation" };
  }

  if (callsign.startsWith("@") || /t\.me\//i.test(model)) {
    return { valid: false, reason: "telegram_handle_or_link" };
  }

  if (isCivilAviation(packet)) {
    return { valid: false, reason: "commercial_civil_airliner" };
  }

  const isTextual = id.startsWith("osint-") || id.startsWith("citizen-");
  if (isTextual) {
    const hasVerifiedCourse = typeof packet[4] === "number" && Number.isFinite(packet[4]) && packet[4] >= 0;
    const isSitrepCorridorVector = id.startsWith("osint-sitrep-") && packet[1] !== "unknown" && hasVerifiedCourse && speed <= 350;
    // Generic OSINT, DSNS sirens, eyewitness reports, and unoriented contacts MUST have speed === 0;
    // ONLY verified Air Force SITREP vector targets (`osint-sitrep-*` with verified course) carry bounded corridor kinematics.
    if (typeof speed === "number" && speed > 0 && !isSitrepCorridorVector) {
      return { valid: false, reason: "fabricated_text_speed" };
    }
    if (typeof altitude === "number" && altitude > 0) {
      return { valid: false, reason: "fabricated_text_altitude" };
    }
    if (typeof uncertaintyRadius === "number" && uncertaintyRadius > 0 && uncertaintyRadius < 2500) {
      return { valid: false, reason: "false_sub_2500m_text_precision" };
    }
    if (id.startsWith("osint-sitrep-") && model === "Shahed-136") {
      return { valid: false, reason: "uncorroborated_shahed136_default" };
    }
    if (AFTERMATH_NEWS_RE.test(model)) {
      return { valid: false, reason: "aftermath_news_contamination" };
    }
  }

  void now;
  return { valid: true };
}

/**
 * Filters a batch of packets through the independent truthfulness gate and records stats.
 */
export function filterTruthfulDisplayPackets(packets: TrackPacket[], now = Date.now()): TrackPacket[] {
  const accepted: TrackPacket[] = [];
  for (const packet of packets) {
    guardStats.checkedCount += 1;
    const verdict = inspectPacketTruthfulness(packet, now);
    if (verdict.valid) {
      accepted.push(packet);
    } else {
      guardStats.rejectedCount += 1;
      guardStats.lastRejections.unshift({
        id: String(packet[0] || "unknown"),
        reason: verdict.reason || "rejected",
        at: now
      });
      if (guardStats.lastRejections.length > 20) {
        guardStats.lastRejections.length = 20;
      }
    }
  }
  return accepted;
}
