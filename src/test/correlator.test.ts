import { describe, expect, it } from "vitest";
import { TrackCorrelator } from "../server/core/trackCorrelator.js";
import type { Observation, TrackState } from "../server/domain/types.js";

describe("TrackCorrelator", () => {
  const correlator = new TrackCorrelator(30_000);

  it("associates nearby observation with matching heading to existing track", () => {
    const existingTrack: TrackState = {
      id: "trk-01",
      type: "uav",
      lat: 49.58,
      lon: 34.55,
      heading: 220,
      speed: 50,
      timestamp: 10_000,
      confidence: 0.7,
      sources: new Set(["osint"])
    };

    const newObs: Observation = {
      id: "obs-random-99",
      type: "uav",
      lat: 49.56, // ~3 km away
      lon: 34.52,
      heading: 215, // matching heading
      timestamp: 10_060,
      source: "sdr",
      confidence: 0.8
    };

    const match = correlator.findBestMatch(newObs, [existingTrack]);
    expect(match.matchedTrackId).toBe("trk-01");
    expect(match.confidenceBonus).toBe(0.2); // independent source bonus
  });

  it("rejects association when target is too distant or heading opposes", () => {
    const existingTrack: TrackState = {
      id: "trk-01",
      type: "uav",
      lat: 49.58,
      lon: 34.55,
      heading: 0, // heading north
      speed: 50,
      timestamp: 10_000,
      confidence: 0.7,
      sources: new Set(["osint"])
    };

    const distantObs: Observation = {
      id: "obs-far",
      type: "uav",
      lat: 51.58, // > 200 km away
      lon: 34.55,
      timestamp: 10_010,
      source: "sdr",
      confidence: 0.7
    };

    const match = correlator.findBestMatch(distantObs, [existingTrack]);
    expect(match.matchedTrackId).toBeNull();
  });

  it("never extrapolates along -1° or rejects heading correlation when heading === -1 (unknown course)", () => {
    const unorientedTrack: TrackState = {
      id: "osint-recon-01",
      type: "uav",
      lat: 48.50,
      lon: 35.00,
      heading: -1,
      speed: 50,
      timestamp: 10_000,
      confidence: 0.8,
      uncertaintyRadius: 1200,
      sources: new Set(["osint"])
    };

    // High-speed track with heading === -1 must NOT drift north along -1° or fail directional gate
    const closeObs: Observation = {
      id: "sdr-match-01",
      type: "uav",
      lat: 48.505, // ~555m away
      lon: 35.00,
      heading: 180,
      timestamp: 25_000, // 15s later: if extrapolated 750m North at -1°, separation would fail tighter checks
      source: "sdr",
      confidence: 0.85,
      uncertaintyRadius: 500
    };
    expect(correlator.findBestMatch(closeObs, [unorientedTrack]).matchedTrackId).toBe("osint-recon-01");

    const orientedTrack: TrackState = {
      id: "trk-oriented",
      type: "uav",
      lat: 48.50,
      lon: 35.00,
      heading: 90,
      measuredHeading: 90,
      speed: 50,
      timestamp: 10_000,
      confidence: 0.85,
      uncertaintyRadius: 800,
      sources: new Set(["sdr"])
    };

    const obsUnknownHeading: Observation = {
      id: "obs-no-hdg",
      type: "uav",
      lat: 48.50,
      lon: 35.01,
      heading: -1,
      timestamp: 10_500,
      source: "osint",
      confidence: 0.75,
      uncertaintyRadius: 1500
    };
    // heading === -1 vs track.heading === 90 must NOT be treated as 91° opposing crossing track!
    expect(correlator.findBestMatch(obsUnknownHeading, [orientedTrack]).matchedTrackId).toBe("trk-oriented");
  });
});
