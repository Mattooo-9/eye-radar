import { describe, expect, it } from "vitest";
import {
  classifyAirThreatSector,
  classifyMilitaryTransponder,
  detectBlanketNationwideSiren
} from "../server/core/realDataClassifier.js";

describe("Real-Data Multi-Stage Classifier & Cross-Source Corroboration", () => {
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
    expect(res.modelName).toContain("Ракетна загроза");
    expect(res.corroboratedBy).toContain("NASA FIRMS VIIRS");
    expect(res.evidence).toContain("cross_source_bulletin_corroborated");
    expect(res.evidence).toContain("thermal_viirs_corroborated");
    expect(res.uncertaintyRadiusM).toBeGreaterThanOrEqual(2500);
  });
});
