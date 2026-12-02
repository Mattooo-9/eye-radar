import { describe, expect, it } from "vitest";
import {
  classifyAirThreatSector,
  classifyMilitaryTransponder,
  computeBayesianThreatPosteriors,
  computeWindAdjustedAirspeedMs,
  detectBlanketNationwideSiren,
  getSourcePriorityWeight,
  resetSectorPosteriorMemory
} from "../server/core/realDataClassifier.js";

describe("Real-Data Bayesian Multi-Hypothesis Classifier & Cross-Source Corroboration", () => {
  it("classifies military ADS-B transponders accurately by airframe & callsign role", () => {
    const awacs = classifyMilitaryTransponder({
      callsign: "HVK42",
      desc: "Boeing E-7T Peace Eagle",
      speedMs: 172,
      altitudeM: 9800
    });
    expect(awacs.role).toBe("awacs_ew");
    expect(awacs.normalizedModel).toContain("ДРЛВ AWACS");
    expect(awacs.trackType).toBe("aircraft");

    const tanker = classifyMilitaryTransponder({
      callsign: "HVK2020",
      desc: "BOEING KC-135R/T Stratotanker",
      speedMs: 230,
      altitudeM: 8800
    });
    expect(tanker.role).toBe("aerial_tanker");
    expect(tanker.normalizedModel).toContain("Танкер");

    const airlift = classifyMilitaryTransponder({
      callsign: "CTM2021",
      desc: "AIRBUS A-400M",
      speedMs: 145,
      altitudeM: 11200
    });
    expect(airlift.role).toBe("tactical_airlift");
    expect(airlift.normalizedModel).toContain("Транспорт");

    const isr = classifyMilitaryTransponder({
      callsign: "FORTE10",
      desc: "RQ-4B Global Hawk",
      speedMs: 155,
      altitudeM: 16200
    });
    expect(isr.role).toBe("strategic_isr");
  });

  it("computes valid normalized Bayesian posterior probabilities without outdated Shahed-136 defaults", () => {
    const posteriors = computeBayesianThreatPosteriors({
      alertType: "AIR",
      frontlineDistKm: 120,
      hasUpstreamWave: false,
      isBlanketNationwideSiren: false,
      hasThermalCorroboration: false
    });
    const sum = posteriors.reduce((acc, p) => acc + p.probability, 0);
    expect(sum).toBeCloseTo(1.0, 2);
    // Isolated district alarm without bulletin/wave stays honestly unconfirmed_sector
    expect(posteriors[0].id).toBe("unconfirmed_sector");
    expect(JSON.stringify(posteriors)).not.toContain("Shahed-136");

    // Modern Gerber / Parodiya decoy bulletin shifts posterior to decoy_recon_uav
    const decoyPosteriors = computeBayesianThreatPosteriors({
      alertType: "AIR",
      frontlineDistKm: 90,
      hasUpstreamWave: true,
      waveImpliedSpeedMs: 45,
      isBlanketNationwideSiren: false,
      bulletinText: "БпЛА типу Гербера / імітатор на Київщині",
      bulletinTargetType: "uav",
      hasThermalCorroboration: false
    });
    expect(decoyPosteriors[0].id).toBe("decoy_recon_uav");
    expect(decoyPosteriors[0].probability).toBeGreaterThan(0.5);
  });

  it("detects nationwide simultaneous blanket alarms (MiG-31K pattern)", () => {
    const now = Date.now();
    const blanket = Array.from({ length: 13 }, (_, idx) => ({
      oblast: `Oblast${idx}`,
      freshestTs: now - 30_000 - idx * 2000,
      alertType: "AIR"
    }));
    expect(detectBlanketNationwideSiren(blanket, now)).toBe(true);

    const localized = [
      { oblast: "Kharkiv", freshestTs: now - 20 * 60_000, alertType: "AIR" },
      { oblast: "Poltava", freshestTs: now - 10 * 60_000, alertType: "AIR" },
      { oblast: "Cherkasy", freshestTs: now - 2 * 60_000, alertType: "AIR" }
    ];
    expect(detectBlanketNationwideSiren(localized, now)).toBe(false);
  });

  it("corroborates district alert with official bulletin and NASA FIRMS thermal hotspot", () => {
    const now = Date.now();
    const res = classifyAirThreatSector({
      place: { name: "Kharkiv", nameUk: "Харків", lat: 49.9935, lon: 36.2304, oblast: "Kharkiv" },
      regionName: "Харківський район",
      regionType: "District",
      alertType: "AIR",
      freshestTs: now - 5 * 60_000,
      now,
      frontlineDistKm: 42,
      inwardHeadingDeg: 270,
      waveHeadingDeg: 265,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: "ПС ЗСУ: швидкісна ракета курсом на Харків",
          publishedAt: now - 3 * 60_000,
          lat: 49.99,
          lon: 36.23,
          targetType: "munition",
          heading: 260,
          channel: "gov:Повітряні Сили"
        }
      ],
      thermalHotspots: [
        { lat: 50.01, lon: 36.24, timestamp: now - 10 * 60_000, confidence: 0.85 }
      ]
    });

    expect(res.trackType).toBe("munition");
    expect(res.modelName).toContain("Ракетна");
    expect(res.modelName).not.toContain("Shahed");
    expect(res.corroboratedBy).toContain("NASA FIRMS VIIRS");
    expect(res.evidence).toContain("bayesian_multi_hypothesis");
    expect(res.evidence).toContain("cross_source_bulletin_corroborated");
    expect(res.evidence).toContain("thermal_viirs_corroborated");
    expect(res.provenanceSummary).toContain("Ймовірність:");
    expect(res.uncertaintyRadiusM).toBeGreaterThanOrEqual(2500);
  });

  it("prioritizes official defense/state wires, amplifies multi-source consensus, compensates for Open-Meteo tailwind, and prevents label flip-flop via temporal hysteresis", () => {
    resetSectorPosteriorMemory();
    const now = Date.now();

    // 1. Strict authority priority hierarchy
    expect(getSourcePriorityWeight("gov:АрміяInform")).toBeGreaterThan(getSourcePriorityWeight("web:РБК-Україна"));
    expect(getSourcePriorityWeight("web:РБК-Україна")).toBeGreaterThan(getSourcePriorityWeight("web:LIGA.net"));

    // 2. Open-Meteo tailwind compensation: 112 m/s ground speed with 20 m/s (72 km/h) tailwind -> ~92 m/s true airspeed (not jet!)
    const adjusted = computeWindAdjustedAirspeedMs(112, 270, { speedKmh: 72, directionDeg: 90 });
    expect(adjusted).toBeCloseTo(92, 0);

    // 3. Multi-source consensus amplification (3 independent sources > 1 source)
    const place = { name: "Kyiv", nameUk: "Київ", lat: 50.4501, lon: 30.5234, oblast: "Kyiv" };
    const single = classifyAirThreatSector({
      place,
      regionName: "м. Київ",
      regionType: "State",
      alertType: "AIR",
      freshestTs: now - 4 * 60_000,
      now,
      frontlineDistKm: 280,
      inwardHeadingDeg: 250,
      waveHeadingDeg: 250,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: "Ударні БпЛА наближаються до Києва",
          publishedAt: now - 3 * 60_000,
          lat: 50.45,
          lon: 30.52,
          targetType: "uav",
          channel: "web:NV.ua"
        }
      ],
      thermalHotspots: []
    });

    const multi = classifyAirThreatSector({
      sectorKey: "test-hysteresis-kyiv",
      place,
      regionName: "м. Київ",
      regionType: "State",
      alertType: "AIR",
      freshestTs: now - 4 * 60_000,
      now,
      frontlineDistKm: 280,
      inwardHeadingDeg: 250,
      waveHeadingDeg: 250,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: "Ударні БпЛА наближаються до Києва",
          publishedAt: now - 3 * 60_000,
          lat: 50.45,
          lon: 30.52,
          targetType: "uav",
          channel: "gov:Суспільне"
        },
        {
          text: "Ворожі БпЛА фіксують біля Києва",
          publishedAt: now - 2 * 60_000,
          lat: 50.46,
          lon: 30.53,
          targetType: "uav",
          channel: "gov:Укрінформ"
        },
        {
          text: "Атака дронів на Київ: працює ППО",
          publishedAt: now - 1 * 60_000,
          lat: 50.44,
          lon: 30.51,
          targetType: "uav",
          channel: "web:РБК-Україна"
        }
      ],
      thermalHotspots: []
    });

    expect(multi.confidence).toBeGreaterThan(single.confidence);
    expect(multi.evidence).toContain("multi_source_consensus");
    expect(multi.modelName).toContain("Ударний БпЛА");

    // 4. Temporal hysteresis prevents instant flip-flop on a single noisy tick 10s later:
    //    - With 0 bulletins, factual modelName stays honest ("тип не підтверджено") while smoothed posterior stays locked on strike_uav
    //    - With a single conflicting weak bulletin, hysteresis prevents instant flip-flop to decoy_recon_uav
    const nextTickNoBulletin = classifyAirThreatSector({
      sectorKey: "test-hysteresis-kyiv",
      place,
      regionName: "м. Київ",
      regionType: "State",
      alertType: "AIR",
      freshestTs: now - 4 * 60_000,
      now: now + 10_000,
      frontlineDistKm: 280,
      inwardHeadingDeg: 250,
      waveHeadingDeg: 250,
      isBlanketNationwideSiren: false,
      recentBulletins: [],
      thermalHotspots: []
    });
    expect(nextTickNoBulletin.posteriors[0].id).toBe("strike_uav");
    expect(nextTickNoBulletin.modelName).toContain("тип не підтверджено");
    expect(nextTickNoBulletin.inferredHypothesis).toContain("Ударний БпЛА");
  });
});
