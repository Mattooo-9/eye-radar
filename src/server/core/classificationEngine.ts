import type { TrackType } from "../domain/types.js";

export interface ClassificationAlternative {
  type: TrackType;
  model: string;
  confidence: number;
}

export interface ClassificationInput {
  claimedType: TrackType | "unknown";
  speedMs: number;
  measuredSpeed?: number;
  altitudeM?: number;
  measuredAltitude?: number;
  headingDeg: number;
  modelHint?: string;
  callsign?: string;
  sources: string[];
  evidence?: string[];
  threatEvidence?: string[];
  turnRateDegPerSec?: number;
  previousModel?: string;
  isSynthetic?: boolean;
  positionConfidence?: number;
  hasActiveRegionalAlert?: boolean;
  isCorroborated?: boolean;
}

export interface ClassificationOutput {
  resolvedType: TrackType;
  resolvedModel: string;
  confidence: number;
  positionConfidence: number;
  classConfidence: number;
  classEvidence: string[];
  threatEvidence: string[];
  alternative?: ClassificationAlternative;
  evidence: string[];
  propulsion: "turbojet" | "piston" | "rocket" | "turbofan" | "turboshaft" | "electric" | "glide" | "unknown";
  isMeasuredSpeed: boolean;
  isMeasuredAltitude: boolean;
  speedKmh: number;
  estimatedAltitudeM?: number;
}

function isHelicopterModel(text?: string): boolean {
  if (!text) return false;
  const upper = text.toUpperCase();
  return (
    upper.includes("HELICOPTER") ||
    upper.includes("ROTORCRAFT") ||
    upper.includes("BELL") ||
    upper.includes("SIKORSKY") ||
    upper.includes("EUROCOPTER") ||
    /\bEC1\d{2}\b|\bEC2\d{2}\b/.test(upper) ||
    upper.includes("H125") ||
    upper.includes("H135") ||
    upper.includes("H145") ||
    upper.includes("MI-8") ||
    upper.includes("MI-2") ||
    upper.includes("MI-24") ||
    upper.includes("KA-52") ||
    upper.includes("R44") ||
    upper.includes("R66") ||
    upper.includes("ГЕЛІКОПТЕР") ||
    upper.includes("ВЕРТОЛЕТ")
  );
}

function isVerifiedAircraftModel(text?: string): boolean {
  if (!text) return false;
  const upper = text.toUpperCase();
  return (
    upper.includes("AIRCRAFT") ||
    upper.includes("AIRPLANE") ||
    upper.includes("BOEING") ||
    upper.includes("AIRBUS") ||
    upper.includes("B73") ||
    upper.includes("B77") ||
    upper.includes("B78") ||
    upper.includes("A320") ||
    upper.includes("A321") ||
    upper.includes("A330") ||
    upper.includes("A350") ||
    upper.includes("EMBRAER") ||
    upper.includes("BOMBARDIER") ||
    /\bATR\b/.test(upper) ||
    upper.includes("SAAB") ||
    upper.includes("GULFSTREAM") ||
    upper.includes("DASSAULT") ||
    upper.includes("FALCON") ||
    upper.includes("CESSNA") ||
    upper.includes("PIPER") ||
    upper.includes("BEECH") ||
    upper.includes("ANTONOV") ||
    upper.includes("AN-") ||
    upper.includes("SU-") ||
    upper.includes("MIG-") ||
    upper.includes("F-16") ||
    upper.includes("F-15") ||
    upper.includes("C-130") ||
    upper.includes("IL-76") ||
    upper.includes("BAYRAKTAR") ||
    upper.includes("TB2") ||
    upper.includes("L-39") ||
    upper.includes("ЛІТАК") ||
    upper.includes("САМОЛЕТ")
  );
}

/**
 * Deterministic evidence-gated classifier distinguishing aerial objects.
 * ADS-B/MLAT/OpenSky confirm only position and kinematics, NOT combat types.
 * Combat types strictly require independent confirming sensor evidence or simulation.
 */
export function classifyAerialObject(input: ClassificationInput): ClassificationOutput {
  const speedKmh = Math.round(input.speedMs * 3.6);
  const isMeasuredSpeed = input.measuredSpeed !== undefined;
  const isMeasuredAltitude = input.measuredAltitude !== undefined;
  // Never fabricate default altitude when neither sensor nor source provides one
  const alt = input.measuredAltitude ?? input.altitudeM;

  // Position confidence: high for direct positional feeds (ADS-B, radar, SDR)
  const posConf = input.positionConfidence ?? (
    input.sources.some(s =>
      s.includes("adsb") || s.includes("airplanes") || s.includes("opensky") ||
      s.includes("sdr") || s.includes("radar") || s.includes("ground")
    ) ? 0.96 : 0.82
  );

  // Deduplicate and bound evidence arrays to prevent unbounded O(2^n) growth across track updates
  const uniqEv = (...lists: Array<string | string[] | undefined>): string[] => {
    const seen = new Set<string>();
    for (const item of lists) {
      if (!item) continue;
      if (typeof item === "string") {
        seen.add(item);
      } else {
        for (const s of item) {
          if (s) seen.add(s);
        }
      }
      if (seen.size >= 24) break;
    }
    return Array.from(seen).slice(0, 24);
  };

  // Extract independent threat evidence from connected sensors (acoustic, optical, radar, air-defense OSINT)
  const hasNegativeToken = (token: string) => /(?:^|[_:\-\s])(?:no|not|non|un|without)[_:\-\s]/i.test(token);
  const threatEvidenceList = uniqEv(
    input.threatEvidence,
    (input.evidence ?? []).filter(e =>
      !hasNegativeToken(e) && (
        e.startsWith("acoustic_") ||
        e.startsWith("optical_") ||
        e.startsWith("radar_") ||
        e.startsWith("threat_") ||
        e.startsWith("osint_") ||
        /\bair_force\b/i.test(e) ||
        e.startsWith("citizen_") ||
        e.startsWith("spotter_") ||
        /\bshahed\b/i.test(e) ||
        /\bmissile\b/i.test(e) ||
        /\bkab\b/i.test(e) ||
        /\bballistic\b/i.test(e)
      )
    )
  );

  const hasSensorThreatEvidence = threatEvidenceList.length > 0;
  const isSyntheticCombat = Boolean(input.isSynthetic);
  const hasCombatEvidence = hasSensorThreatEvidence || isSyntheticCombat;

  // Strict pure transponder sources (ADS-B / MLAT / OpenSky)
  const transponderSourceNames = new Set([
    "adsb", "adsb.lol", "airplanes.live", "opensky", "opensky.live", "mlat", "mode-s"
  ]);
  const isTransponderOnly = input.sources.length > 0 && input.sources.every(s =>
    transponderSourceNames.has(s.toLowerCase())
  );

  const baseEvidence = uniqEv(input.evidence);

  // 1. Helicopter with transponder metadata or explicit rotary wing profile
  if (
    input.claimedType === "helicopter" ||
    isHelicopterModel(input.modelHint) ||
    isHelicopterModel(input.callsign)
  ) {
    const classEv = uniqEv(baseEvidence, "rotary_wing_profile", "transponder_metadata");
    return {
      resolvedType: "helicopter",
      resolvedModel: input.modelHint || "Гелікоптер",
      confidence: Math.min(posConf, 0.92),
      positionConfidence: posConf,
      classConfidence: 0.92,
      classEvidence: classEv,
      threatEvidence: threatEvidenceList,
      alternative: { type: "aircraft", model: "Турбогвинтовий літак", confidence: 0.20 },
      evidence: classEv,
      propulsion: "turboshaft",
      isMeasuredSpeed,
      isMeasuredAltitude,
      speedKmh,
      estimatedAltitudeM: alt
    };
  }

  // 2. Verified Fixed-Wing Aircraft with transponder metadata
  if (
    input.claimedType === "aircraft" ||
    isVerifiedAircraftModel(input.modelHint)
  ) {
    const classEv = uniqEv(baseEvidence, "fixed_wing_adsb", "transponder_metadata");
    return {
      resolvedType: "aircraft",
      resolvedModel: input.modelHint || "Літак",
      confidence: Math.min(posConf, 0.90),
      positionConfidence: posConf,
      classConfidence: 0.90,
      classEvidence: classEv,
      threatEvidence: threatEvidenceList,
      alternative: { type: "helicopter", model: "Гелікоптер", confidence: 0.15 },
      evidence: classEv,
      propulsion: speedKmh > 400 ? "turbofan" : "turboshaft",
      isMeasuredSpeed,
      isMeasuredAltitude,
      speedKmh,
      estimatedAltitudeM: alt
    };
  }

  // 3. PURE ADS-B / MLAT / OpenSky WITHOUT independent threat evidence:
  // Strictly FORBID combat types (Shahed, Missile, KAB, FPV).
  // Always resolve to real aircraft metadata or UNKNOWN AIR TARGET.
  if (isTransponderOnly && !hasCombatEvidence) {
    const classEv = uniqEv(baseEvidence, "adsb_mlat_kinematics_only", "unconfirmed_threat_evidence_absent");
    return {
      resolvedType: "unknown",
      resolvedModel: "Невідома повітряна ціль",
      confidence: Math.min(posConf, 0.45),
      positionConfidence: posConf,
      classConfidence: 0.40,
      classEvidence: classEv,
      threatEvidence: [],
      alternative: speedKmh > 350
        ? { type: "aircraft", model: "Літак (транспондер/MLAT)", confidence: 0.35 }
        : { type: "unknown", model: "Повітряний об'єкт", confidence: 0.25 },
      evidence: classEv,
      propulsion: "unknown",
      isMeasuredSpeed,
      isMeasuredAltitude,
      speedKmh,
      estimatedAltitudeM: alt
    };
  }

  // 4. UNKNOWN CLAIMED TYPE WITHOUT SENSOR THREAT EVIDENCE:
  // FORBID assigning combat types (uav, munition, bomb, fpv) solely based on speed, altitude, course, or kinematics!
  if (input.claimedType === "unknown" && !hasCombatEvidence) {
    const classEv = uniqEv(baseEvidence, "insufficient_threat_evidence", "kinematics_unconfirmed");
    return {
      resolvedType: "unknown",
      resolvedModel: input.modelHint || "Невідома повітряна ціль",
      confidence: Math.min(posConf, 0.40),
      positionConfidence: posConf,
      classConfidence: 0.35,
      classEvidence: classEv,
      threatEvidence: [],
      alternative: speedKmh > 350
        ? { type: "aircraft", model: "Літак (висока швидкість)", confidence: 0.35 }
        : { type: "unknown", model: "Повітряний об'єкт", confidence: 0.25 },
      evidence: classEv,
      propulsion: "unknown",
      isMeasuredSpeed,
      isMeasuredAltitude,
      speedKmh,
      estimatedAltitudeM: alt
    };
  }

  // 4B. UNKNOWN CLAIMED TYPE WITH UNCORROBORATED SENSOR EVIDENCE:
  // An isolated acoustic or indirect sensor detection without independent corroboration (isCorroborated: false)
  // MUST NOT be classified as a confirmed combat drone (Shahed) or missile.
  // It remains strictly UNKNOWN / UNCONFIRMED with true uncertainty radius.
  if (input.claimedType === "unknown" && !input.isCorroborated && !input.isSynthetic) {
    const isAcoustic = threatEvidenceList.some(e => e.includes("acoustic"));
    const model = isAcoustic
      ? "Непідтверджена повітряна ціль (акустичний контакт)"
      : (input.modelHint || "Непідтверджена повітряна ціль");
    const classEv = uniqEv(baseEvidence, threatEvidenceList, "unconfirmed_single_sensor_contact");
    return {
      resolvedType: "unknown",
      resolvedModel: model,
      confidence: Math.min(posConf, 0.40),
      positionConfidence: posConf,
      classConfidence: 0.35,
      classEvidence: classEv,
      threatEvidence: threatEvidenceList,
      alternative: {
        type: "uav",
        model: "Можливий БПЛА (непідтверджено)",
        confidence: 0.30
      },
      evidence: classEv,
      propulsion: "unknown",
      isMeasuredSpeed,
      isMeasuredAltitude,
      speedKmh,
      estimatedAltitudeM: alt
    };
  }

  // 5. COMBAT TARGETS: Allowed when claimedType is combat OR independent sensor threat evidence is present
  const isCombatClaimed =
    input.claimedType === "uav" ||
    input.claimedType === "munition" ||
    input.claimedType === "bomb" ||
    input.claimedType === "fpv";

  const isTextSource = (s: string): boolean => {
    const low = s.toLowerCase();
    return (
      low.includes("osint") ||
      low.startsWith("gov:") ||
      low.startsWith("web:") ||
      low === "manual" ||
      low === "alerts" ||
      low === "alert"
    );
  };
  const isTextOsintGlobal =
    input.sources.some(isTextSource) &&
    !isMeasuredSpeed &&
    !isMeasuredAltitude;

  if (hasCombatEvidence || (isCombatClaimed && (input.sources.length > 0 || isSyntheticCombat))) {
    // 5A. Cruise Missiles / Ballistics
    if (
      input.claimedType === "munition" ||
      threatEvidenceList.some(e => e.includes("missile") || e.includes("ballistic") || e.includes("cruise"))
    ) {
      if (isTextOsintGlobal) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "osint_text_classification");
        return {
          resolvedType: "munition",
          resolvedModel: input.modelHint || "Ракетна загроза (зведення)",
          confidence: Math.min(posConf, 0.88),
          positionConfidence: posConf,
          classConfidence: 0.84,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          evidence: classEv,
          propulsion: "unknown",
          isMeasuredSpeed: false,
          isMeasuredAltitude: false,
          speedKmh,
          estimatedAltitudeM: undefined
        };
      }
      if (speedKmh > 1200 || threatEvidenceList.some(e => e.includes("ballistic"))) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "hyper_high_velocity_ballistic");
        return {
          resolvedType: "munition",
          resolvedModel: input.modelHint || "Іскандер-М / Кинджал (Балістика)",
          confidence: Math.min(posConf, 0.94),
          positionConfidence: posConf,
          classConfidence: 0.94,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          alternative: {
            type: "munition",
            model: "Х-101 / Калібр (Крилата ракета)",
            confidence: 0.40
          },
          evidence: classEv,
          propulsion: "rocket",
          isMeasuredSpeed,
          isMeasuredAltitude,
          speedKmh,
          estimatedAltitudeM: alt
        };
      }

      const classEv = uniqEv(baseEvidence, threatEvidenceList, "terrain_hugging_transonic_cruise");
      return {
        resolvedType: "munition",
        resolvedModel: input.modelHint || "Х-101 / Калібр (Крилата ракета)",
        confidence: Math.min(posConf, 0.92),
        positionConfidence: posConf,
        classConfidence: 0.92,
        classEvidence: classEv,
        threatEvidence: threatEvidenceList,
        alternative: {
          type: "uav",
          model: "Shahed-238 (Jet)",
          confidence: 0.55
        },
        evidence: classEv,
        propulsion: "turbojet",
        isMeasuredSpeed,
        isMeasuredAltitude,
        speedKmh,
        estimatedAltitudeM: alt
      };
    }

    // 5B. Guided Glide Bombs / Artillery (KAB / UMPK / Artillery)
    if (
      input.claimedType === "bomb" ||
      threatEvidenceList.some(e => e.includes("kab") || e.includes("glide") || e.includes("umpk"))
    ) {
      if (isTextOsintGlobal) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "osint_text_classification");
        return {
          resolvedType: "bomb",
          resolvedModel: input.modelHint || "Загроза артобстрілу / КАБ",
          confidence: Math.min(posConf, 0.86),
          positionConfidence: posConf,
          classConfidence: 0.84,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          evidence: classEv,
          propulsion: "unknown",
          isMeasuredSpeed: false,
          isMeasuredAltitude: false,
          speedKmh,
          estimatedAltitudeM: undefined
        };
      }
      const classEv = uniqEv(baseEvidence, threatEvidenceList, "aerodynamic_glide_umpk");
      return {
        resolvedType: "bomb",
        resolvedModel: input.modelHint || "КАБ-500 з УМПК",
        confidence: Math.min(posConf, 0.91),
        positionConfidence: posConf,
        classConfidence: 0.91,
        classEvidence: classEv,
        threatEvidence: threatEvidenceList,
        alternative: {
          type: "munition",
          model: "Х-59 / Х-69 (Крилата ракета)",
          confidence: 0.48
        },
        evidence: classEv,
        propulsion: "glide",
        isMeasuredSpeed,
        isMeasuredAltitude,
        speedKmh,
        estimatedAltitudeM: alt
      };
    }

    // 5C. FPV Strike Quads
    if (
      input.claimedType === "fpv" ||
      threatEvidenceList.some(e => e.includes("fpv") || e.includes("quad"))
    ) {
      if (isTextOsintGlobal) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "osint_text_classification");
        return {
          resolvedType: "fpv",
          resolvedModel: input.modelHint || "FPV-дрон (зведення)",
          confidence: Math.min(posConf, 0.84),
          positionConfidence: posConf,
          classConfidence: 0.80,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          evidence: classEv,
          propulsion: "unknown",
          isMeasuredSpeed: false,
          isMeasuredAltitude: false,
          speedKmh,
          estimatedAltitudeM: undefined
        };
      }
      const classEv = uniqEv(baseEvidence, threatEvidenceList, "rotary_quad_low_level");
      return {
        resolvedType: "fpv",
        resolvedModel: input.modelHint || "FPV-дрон (Ударний квадрокоптер)",
        confidence: Math.min(posConf, 0.90),
        positionConfidence: posConf,
        classConfidence: 0.90,
        classEvidence: classEv,
        threatEvidence: threatEvidenceList,
        alternative: {
          type: "uav",
          model: "Малий розвідувальний БПЛА (Mavic/Autel)",
          confidence: 0.45
        },
        evidence: classEv,
        propulsion: "electric",
        isMeasuredSpeed,
        isMeasuredAltitude,
        speedKmh,
        estimatedAltitudeM: alt
      };
    }

    // 5D. UAV (Shahed-238, Shahed-136, Recon)
    if (
      input.claimedType === "uav" ||
      threatEvidenceList.some(e => e.includes("shahed") || e.includes("uav") || e.includes("acoustic") || e.includes("optical"))
    ) {
      const hintLower = (input.modelHint || "").toLowerCase();
      const hasJetHint =
        hintLower.includes("238") ||
        hintLower.includes("jet") ||
        hintLower.includes("реактив") ||
        hintLower.includes("турбореактив") ||
        threatEvidenceList.some(e => e.includes("turbojet") || e.includes("jet"));

      const hasReconHint =
        hintLower.includes("supercam") ||
        hintLower.includes("orlan") ||
        hintLower.includes("zala") ||
        hintLower.includes("розвід") ||
        hintLower.includes("shark");

      const isTextOsint = isTextOsintGlobal;

      // For textual OSINT reports without physical radar speed/altitude measurements,
      // preserve the source-grounded model label instead of fabricating specific hardware variants.
      if (isTextOsint) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "osint_text_classification");
        return {
          resolvedType: "uav",
          resolvedModel: input.modelHint?.trim() || "БпЛА (тип не уточнено)",
          confidence: Math.min(posConf, input.modelHint?.trim() ? 0.85 : 0.72),
          positionConfidence: posConf,
          classConfidence: input.modelHint?.trim() ? 0.82 : 0.65,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          evidence: classEv,
          propulsion: hasJetHint ? "turbojet" : hasReconHint ? "electric" : "unknown",
          isMeasuredSpeed: false,
          isMeasuredAltitude: false,
          speedKmh,
          estimatedAltitudeM: undefined
        };
      }

      // Unknown / zero speed with no explicit hardware hint: never silently upgrade to Supercam S350 or Shahed-136
      if ((!Number.isFinite(speedKmh) || speedKmh <= 0) && !hasJetHint && !hasReconHint && !input.modelHint?.trim()) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "uav_unclassified_no_speed");
        return {
          resolvedType: "uav",
          resolvedModel: "БпЛА (тип не уточнено)",
          confidence: Math.min(posConf, 0.72),
          positionConfidence: posConf,
          classConfidence: 0.60,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          evidence: classEv,
          propulsion: "unknown",
          isMeasuredSpeed,
          isMeasuredAltitude,
          speedKmh: 0,
          estimatedAltitudeM: alt
        };
      }

      // Reconnaissance UAV
      if ((speedKmh > 0 && speedKmh < 135 && !hasJetHint) || hasReconHint) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "loitering_recon_velocity");
        return {
          resolvedType: "uav",
          resolvedModel: input.modelHint || "Supercam S350 Recon",
          confidence: Math.min(posConf, 0.92),
          positionConfidence: posConf,
          classConfidence: 0.92,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          alternative: {
            type: "uav",
            model: "Shahed-136 (уповільнений політ)",
            confidence: 0.38
          },
          evidence: classEv,
          propulsion: "electric",
          isMeasuredSpeed,
          isMeasuredAltitude,
          speedKmh,
          estimatedAltitudeM: alt
        };
      }

      // Turbojet Shahed-238
      const isHighAltitude = alt !== undefined && alt > 600;
      if (speedKmh >= 310 || (hasJetHint && speedKmh >= 215) || (speedKmh >= 235 && isHighAltitude)) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "turbojet_toloue_10_speed_profile");
        return {
          resolvedType: "uav",
          resolvedModel: "Shahed-238 (Jet)",
          confidence: Math.min(posConf, 0.94),
          positionConfidence: posConf,
          classConfidence: 0.94,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          alternative: speedKmh > 500
            ? { type: "munition", model: "Х-101 / Калібр (Крилата ракета)", confidence: 0.60 }
            : { type: "uav", model: "Shahed-136 (пікірування)", confidence: 0.35 },
          evidence: classEv,
          propulsion: "turbojet",
          isMeasuredSpeed,
          isMeasuredAltitude,
          speedKmh,
          estimatedAltitudeM: alt
        };
      }

      // Transitional speed band hysteresis (Shahed-136 diving / tailwind)
      if (speedKmh >= 215 && speedKmh < 310) {
        const classEv = uniqEv(baseEvidence, threatEvidenceList, "transitional_speed_band");
        return {
          resolvedType: "uav",
          resolvedModel: "Shahed-136",
          confidence: Math.min(posConf, 0.78),
          positionConfidence: posConf,
          classConfidence: 0.78,
          classEvidence: classEv,
          threatEvidence: threatEvidenceList,
          alternative: {
            type: "uav",
            model: "Shahed-238 (Jet)",
            confidence: 0.65
          },
          evidence: classEv,
          propulsion: "piston",
          isMeasuredSpeed,
          isMeasuredAltitude,
          speedKmh,
          estimatedAltitudeM: alt
        };
      }

      // Standard Piston Shahed-136 with sensor evidence
      const classEv = uniqEv(baseEvidence, threatEvidenceList, "md550_piston_propeller_velocity");
      return {
        resolvedType: "uav",
        resolvedModel: "Shahed-136",
        confidence: Math.min(posConf, 0.95),
        positionConfidence: posConf,
        classConfidence: 0.95,
        classEvidence: classEv,
        threatEvidence: threatEvidenceList,
        alternative: {
          type: "uav",
          model: "Shahed-238 (Jet)",
          confidence: 0.25
        },
        evidence: classEv,
        propulsion: "piston",
        isMeasuredSpeed,
        isMeasuredAltitude,
        speedKmh,
        estimatedAltitudeM: alt
      };
    }
  }

  // 6. Default Fallback UNKNOWN
  const classEv = uniqEv(baseEvidence, "unconfirmed_observation");
  return {
    resolvedType: "unknown",
    resolvedModel: "Невідома повітряна ціль",
    confidence: Math.min(posConf, 0.40),
    positionConfidence: posConf,
    classConfidence: 0.35,
    classEvidence: classEv,
    threatEvidence: [],
    alternative: { type: "unknown", model: "Повітряний об'єкт", confidence: 0.25 },
    evidence: classEv,
    propulsion: "unknown",
    isMeasuredSpeed,
    isMeasuredAltitude,
    speedKmh,
    estimatedAltitudeM: alt
  };
}
