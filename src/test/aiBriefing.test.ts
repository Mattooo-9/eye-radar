import { describe, expect, it } from "vitest";
import { AiBriefingService } from "../server/core/aiBriefing.js";
import type { TrackState } from "../server/domain/types.js";

function makeTrack(overrides: Partial<TrackState>): TrackState {
  const now = Date.now();
  return {
    id: "trk-1",
    type: "uav",
    lat: 50.59,
    lon: 32.39,
    altitude: 0,
    speed: 0,
    heading: 0,
    timestamp: now,
    confidence: 0.72,
    sources: new Set(["osint"]),
    evidenceFamilies: ["osint"],
    dataCategory: "osint_message",
    firstSeen: now - 60_000,
    lastUpdated: now,
    lifecycle: "CONFIRMED",
    threatLevel: "high",
    ...overrides
  };
}

describe("AiBriefingService truthful operational summary", () => {
  it("reports official oblast alerts, Bayesian sectors, closest threat distance, measured ADS-B telemetry, and FIRMS hotspots without fabricating speed/altitude or Shahed-136", async () => {
    const service = new AiBriefingService();
    const tracks: TrackState[] = [
      makeTrack({
        id: "osint-dsns-pryluky",
        type: "uav",
        model: "Ударний БпЛА (Герань / Італмас)",
        callsign: "Прилуки",
        lat: 50.59,
        lon: 32.39,
        confidence: 0.68,
        uncertaintyRadius: 6000
      }),
      makeTrack({
        id: "adsb-mil-1",
        type: "aircraft",
        model: "E-7T Peace Eagle (ДРЛВ)",
        callsign: "HVK02",
        lat: 45.2,
        lon: 28.8,
        altitude: 9450,
        speed: 225,
        measuredAltitude: 9450,
        measuredSpeed: 225,
        measuredHeading: 45,
        confidence: 0.96,
        sources: new Set(["adsb.lol"]),
        evidenceFamilies: ["adsb"],
        dataCategory: "sensor_observation",
        threatLevel: "low"
      })
    ];

    const text = await service.generateBriefing({
      tracks,
      userCity: "Київ",
      userCoords: { lat: 50.45, lon: 30.52 },
      activeAlerts: ["Чернігівська область", "Сумська область"],
      alertsStatus: "fresh",
      firmsHotspotsCount: 14
    });

    expect(text).toContain("Чернігівська область");
    expect(text).toContain("Прилуки");
    expect(text).toContain("Ударний БпЛА (Герань / Італмас)");
    expect(text).toContain("68%");
    expect(text).toContain("±6 км");
    expect(text).toContain("HVK02");
    expect(text).toContain("9450 м");
    expect(text).toContain("810 км/год");
    expect(text).toContain("NASA FIRMS VIIRS");
    expect(text).toContain("14");
    expect(text).toContain("Найближчий сектор загрози");
    expect(text).toContain("км");
    expect(text).not.toContain("Shahed-136");
  });

  it("reports calm status cleanly when no active threats or alerts exist", async () => {
    const service = new AiBriefingService();
    const text = await service.generateBriefing({
      tracks: [],
      activeAlerts: [],
      alertsStatus: "fresh",
      firmsHotspotsCount: 0
    });

    expect(text).toContain("активних обласних тривог не зафіксовано");
    expect(text).toContain("Критичних загроз у зведеннях зараз не виявлено");
  });
});
