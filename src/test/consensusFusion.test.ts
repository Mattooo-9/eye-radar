import { describe, expect, it } from "vitest";
import { fuseConsensusThreats, getMaxThreatAgeMs, type ConsensusCandidate } from "../server/core/dataQualityEngine.js";
import { resolveGlyphVariant } from "../client/lib/tacticalGlyphs.js";
import { resolveTargetIconKey } from "../client/lib/tacticalSvgIcons.js";
import { getTargetDisplayMeta } from "../client/lib/targetSpecs.js";

describe("Probabilistic Multi-Source Consensus Fusion", () => {
  const now = 1_760_000_000_000;

  it("fuses independent sources via inverse-variance weighting without collapsing below 2.5 km floor", () => {
    const candidates: ConsensusCandidate[] = [
      {
        id: "a1",
        source: "neptun.in.ua",
        lineage: "relay:neptun.in.ua",
        lat: 50.0,
        lon: 30.0,
        trackType: "uav",
        modelUk: "БпЛА (тип не уточнено)",
        typeExplicit: false,
        heading: 270,
        headingExplicit: true,
        uncertaintyMeters: 4_000,
        reliability: 0.80,
        publishedAt: now - 60_000
      },
      {
        id: "b1",
        source: "mapa.ua",
        lineage: "relay:mapa.ua",
        lat: 50.08,
        lon: 30.0,
        trackType: "uav",
        modelUk: "БпЛА (тип не уточнено)",
        typeExplicit: false,
        heading: 265,
        headingExplicit: true,
        uncertaintyMeters: 12_000,
        reliability: 0.72,
        publishedAt: now - 300_000
      }
    ];

    const fused = fuseConsensusThreats(candidates, now);
    expect(fused).toHaveLength(1);
    const t = fused[0];
    // Fresher, higher-precision Neptun source (lat 50.0) must dominate stale wider Mapa source (lat 50.08)
    expect(t.lat).toBeLessThan(50.015);
    expect(t.uncertaintyMeters).toBeGreaterThanOrEqual(2_500);
    expect(t.uncertaintyMeters).toBeLessThan(4_000);
    expect(t.independentLineages).toHaveLength(2);
    expect(t.confidence).toBeGreaterThan(0.8);
    expect(t.confidence).toBeLessThanOrEqual(0.95);
    expect(t.conflictDetected).toBe(false);
    expect(t.heading).toBeGreaterThanOrEqual(264);
    expect(t.heading).toBeLessThanOrEqual(271);
  });

  it("computes true circular-mean heading across 0°/360° wraparound", () => {
    const fused = fuseConsensusThreats(
      [
        {
          id: "n1",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 49.5,
          lon: 31.0,
          trackType: "uav",
          modelUk: "БпЛА",
          typeExplicit: false,
          heading: 355,
          headingExplicit: true,
          uncertaintyMeters: 4_000,
          reliability: 0.8,
          publishedAt: now - 30_000
        },
        {
          id: "n2",
          source: "ua-alert.online",
          lineage: "relay:ua-alert.online",
          lat: 49.51,
          lon: 31.0,
          trackType: "uav",
          modelUk: "БпЛА",
          typeExplicit: false,
          heading: 5,
          headingExplicit: true,
          uncertaintyMeters: 4_000,
          reliability: 0.8,
          publishedAt: now - 30_000
        }
      ],
      now
    );

    expect(fused).toHaveLength(1);
    expect(fused[0].heading === 0 || fused[0].heading === 360).toBe(true);
    expect(fused[0].headingAgreement).toBeGreaterThan(0.98);
    expect(fused[0].conflictDetected).toBe(false);
  });

  it("selects dominant-mode heading on outlier and fresher source on opposite tie while flagging conflict", () => {
    // 2 sources agree ~270° vs 1 opposite outlier 90° -> dominant mode picks ~270° (never -1!)
    const majority = fuseConsensusThreats(
      [
        {
          id: "c1",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 49.5,
          lon: 32.0,
          trackType: "uav",
          modelUk: "БпЛА",
          typeExplicit: false,
          heading: 265,
          headingExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.78,
          publishedAt: now - 30_000
        },
        {
          id: "c2",
          source: "ua-alert.online",
          lineage: "relay:ua-alert.online",
          lat: 49.5,
          lon: 32.01,
          trackType: "uav",
          modelUk: "БпЛА",
          typeExplicit: false,
          heading: 275,
          headingExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.78,
          publishedAt: now - 30_000
        },
        {
          id: "c3",
          source: "mapa.ua",
          lineage: "relay:mapa.ua",
          lat: 49.5,
          lon: 32.01,
          trackType: "uav",
          modelUk: "БпЛА",
          typeExplicit: false,
          heading: 90,
          headingExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.78,
          publishedAt: now - 90_000
        }
      ],
      now
    );
    expect(majority).toHaveLength(1);
    expect(majority[0].conflictDetected).toBe(true);
    expect(majority[0].heading).toBeGreaterThanOrEqual(265);
    expect(majority[0].heading).toBeLessThanOrEqual(275);
    expect(majority[0].hasExplicitHeading).toBe(false);

    // 1 stale vs 1 fresh opposing source -> picks fresher 270°, flags conflict honestly
    const tie = fuseConsensusThreats(
      [
        {
          id: "t1",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 49.5,
          lon: 32.0,
          trackType: "uav",
          modelUk: "БпЛА",
          typeExplicit: false,
          heading: 90,
          headingExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.78,
          publishedAt: now - 300_000
        },
        {
          id: "t2",
          source: "mapa.ua",
          lineage: "relay:mapa.ua",
          lat: 49.5,
          lon: 32.01,
          trackType: "uav",
          modelUk: "БпЛА",
          typeExplicit: false,
          heading: 270,
          headingExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.78,
          publishedAt: now - 20_000
        }
      ],
      now
    );
    expect(tie).toHaveLength(1);
    expect(tie[0].conflictDetected).toBe(true);
    expect(tie[0].heading).toBe(270);
    expect(tie[0].hasExplicitHeading).toBe(false);
  });

  it("does not inflate reliability or shrink uncertainty when multiple copies share one origin lineage", () => {
    const single = fuseConsensusThreats(
      [
        {
          id: "s1",
          source: "alerts.in.ua",
          lineage: "origin:air_force_ps_zsu",
          lat: 50.45,
          lon: 30.52,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 5_000,
          reliability: 0.80,
          publishedAt: now - 60_000
        }
      ],
      now
    );
    const tripled = fuseConsensusThreats(
      [
        {
          id: "s1",
          source: "alerts.in.ua",
          lineage: "origin:air_force_ps_zsu",
          lat: 50.45,
          lon: 30.52,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 5_000,
          reliability: 0.80,
          publishedAt: now - 60_000
        },
        {
          id: "s2",
          source: "mirror-1",
          lineage: "origin:air_force_ps_zsu",
          lat: 50.45,
          lon: 30.52,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 5_000,
          reliability: 0.80,
          publishedAt: now - 60_000
        },
        {
          id: "s3",
          source: "mirror-2",
          lineage: "origin:air_force_ps_zsu",
          lat: 50.45,
          lon: 30.52,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 5_000,
          reliability: 0.80,
          publishedAt: now - 60_000
        }
      ],
      now
    );

    expect(tripled[0].independentLineages).toHaveLength(1);
    expect(tripled[0].confidence).toBe(single[0].confidence);
    expect(tripled[0].uncertaintyMeters).toBe(single[0].uncertaintyMeters);
    expect(tripled[0].uncertaintyMeters).toBeGreaterThanOrEqual(3_500);
  });

  it("keeps generic UAV untagged unless an independent source explicitly classifies it", () => {
    const fused = fuseConsensusThreats(
      [
        {
          id: "g1",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 48.5,
          lon: 35.0,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 5_000,
          reliability: 0.72,
          publishedAt: now - 60_000
        }
      ],
      now
    );
    expect(fused[0].modelUk).toBe("БпЛА (тип не уточнено)");
    expect(fused[0].modelUk).not.toMatch(/Shahed-136/i);
  });

  it("drops stale alerts older than 25 minutes and guarantees unique IDs for nearby distinct clusters", () => {
    const staleAndPair = fuseConsensusThreats(
      [
        {
          id: "stale-uav",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 49.0,
          lon: 31.0,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 5_000,
          reliability: 0.78,
          publishedAt: now - 26 * 60_000
        },
        {
          id: "pair-a",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 50.0,
          lon: 30.0,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 5_000,
          reliability: 0.80,
          publishedAt: now - 60_000
        },
        {
          id: "pair-b",
          source: "mapa.ua",
          lineage: "relay:mapa.ua",
          lat: 50.02,
          lon: 30.01,
          trackType: "munition",
          modelUk: "Ракета",
          typeExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.80,
          publishedAt: now - 60_000
        },
        {
          id: "far-a",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 48.0,
          lon: 35.0,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 5_000,
          reliability: 0.80,
          publishedAt: now - 60_000
        }
      ],
      now
    );
    expect(staleAndPair).toHaveLength(3);
    const ids = new Set(staleAndPair.map((t) => t.id));
    expect(ids.size).toBe(staleAndPair.length);
  });

  it("routes Geran-5 & generic jet UAVs to cruise-missile silhouette and preserves straight-wing Molniya", () => {
    expect(resolveGlyphVariant("uav", "Герань-5 (реактивний БпЛА)")).toBe("uav_geran5");
    expect(resolveGlyphVariant("uav", "Реактивний БпЛА")).toBe("uav_geran5");
    expect(resolveGlyphVariant("uav", "Shahed-238 (реактивний)")).toBe("uav_jet");
    expect(resolveGlyphVariant("uav", "Молнія (ударний БпЛА)")).toBe("uav_recon");
    expect(resolveGlyphVariant("uav", "Гербера (імітатор)")).toBe("uav_decoy");
    expect(resolveGlyphVariant("uav", "Герань-4 (ударний БпЛА)")).toBe("uav_geran4");
    expect(resolveGlyphVariant("uav", "Shahed-136")).toBe("shahed_prop");
    expect(resolveTargetIconKey("uav", "Реактивний БпЛА")).toBe("uav_geran5");
    expect(resolveTargetIconKey("uav", "Shahed-238 реактивний (Jet)")).toBe("uav_jet");
  });

  it("prefers specific airframes & Cyrillic labels, preserves agreed heading, merges wide uncertainty, and splits opposing tracks", () => {
    // 1. Specific "Герань-5" from mapa.ua beats generic "Ударний БпЛА" from alerts.in.ua; Cyrillic beats ASCII slug
    const merged = fuseConsensusThreats(
      [
        {
          id: "af1",
          source: "alerts.in.ua",
          lineage: "origin:air_force_ps_zsu",
          lat: 48.32,
          lon: 35.51,
          placeLabel: "Синельникове",
          trackType: "uav",
          modelUk: "Ударний БпЛА",
          typeExplicit: true,
          heading: 260,
          headingExplicit: true,
          uncertaintyMeters: 4_500,
          reliability: 0.84,
          publishedAt: now - 30_000
        },
        {
          id: "mp1",
          source: "mapa.ua",
          lineage: "relay:mapa.ua",
          lat: 48.321,
          lon: 35.512,
          placeLabel: "synelnykove(dnipropetrovska)",
          trackType: "uav",
          modelUk: "Герань-5 (реактивний БпЛА)",
          typeExplicit: true,
          heading: 262,
          headingExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.74,
          publishedAt: now - 40_000
        },
        {
          id: "np1",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 48.325,
          lon: 35.52,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          heading: 258,
          headingExplicit: false,
          uncertaintyMeters: 4_000,
          reliability: 0.70,
          publishedAt: now - 45_000
        }
      ],
      now
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].modelUk).toBe("Герань-5 (реактивний БпЛА)");
    expect(merged[0].placeLabel).toBe("Синельникове");
    expect(merged[0].hasExplicitHeading).toBe(true);
    expect(merged[0].sources).toHaveLength(3);

    // 2. Two opposing explicit headings 12 km apart MUST stay separate
    const opposing = fuseConsensusThreats(
      [
        {
          id: "op1",
          source: "mapa.ua",
          lineage: "relay:mapa.ua",
          lat: 49.0,
          lon: 32.0,
          trackType: "uav",
          modelUk: "Реактивний БпЛА",
          typeExplicit: true,
          heading: 90,
          headingExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.75,
          publishedAt: now - 20_000
        },
        {
          id: "op2",
          source: "ua-alert.online",
          lineage: "relay:ua-alert.online",
          lat: 49.0,
          lon: 32.165, // ~12 km east
          trackType: "uav",
          modelUk: "Реактивний БпЛА",
          typeExplicit: true,
          heading: 270,
          headingExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.75,
          publishedAt: now - 20_000
        }
      ],
      now
    );
    expect(opposing).toHaveLength(2);

    // 3. Wide 25 km report ~21 km away merges onto crisp 4 km point via inverse-variance weighting
    const wide = fuseConsensusThreats(
      [
        {
          id: "crisp",
          source: "mapa.ua",
          lineage: "relay:mapa.ua",
          lat: 49.5,
          lon: 31.0,
          trackType: "uav",
          modelUk: "Реактивний БпЛА",
          typeExplicit: true,
          heading: 270,
          headingExplicit: true,
          uncertaintyMeters: 4_000,
          reliability: 0.78,
          publishedAt: now - 20_000
        },
        {
          id: "blurry",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 49.69, // ~21 km north
          lon: 31.0,
          trackType: "uav",
          modelUk: "БпЛА (тип не уточнено)",
          typeExplicit: false,
          uncertaintyMeters: 25_000,
          reliability: 0.66,
          publishedAt: now - 30_000
        }
      ],
      now
    );
    expect(wide).toHaveLength(1);
    expect(wide[0].lat).toBeLessThan(49.515);
    expect(wide[0].sources).toHaveLength(2);
  });

  it("enforces per-type freshness TTLs and truthful category labels for Geran-5, Molniya, Lancet, and Gerbera", () => {
    expect(getMaxThreatAgeMs("bomb")).toBe(10 * 60_000);
    expect(getMaxThreatAgeMs("fpv")).toBe(12 * 60_000);
    expect(getMaxThreatAgeMs("munition")).toBe(14 * 60_000);
    expect(getMaxThreatAgeMs("uav")).toBe(25 * 60_000);

    const ttlFiltered = fuseConsensusThreats(
      [
        {
          id: "stale-kab",
          source: "mapa.ua",
          lineage: "relay:mapa.ua",
          lat: 48.5,
          lon: 35.0,
          trackType: "bomb",
          modelUk: "КАБ / УМПК",
          typeExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.78,
          publishedAt: now - 11 * 60_000
        },
        {
          id: "stale-msl",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 49.0,
          lon: 32.0,
          trackType: "munition",
          modelUk: "Крилата ракета",
          typeExplicit: true,
          uncertaintyMeters: 5_000,
          reliability: 0.80,
          publishedAt: now - 15 * 60_000
        },
        {
          id: "fresh-uav",
          source: "neptun.in.ua",
          lineage: "relay:neptun.in.ua",
          lat: 50.0,
          lon: 30.0,
          trackType: "uav",
          modelUk: "Реактивний БпЛА",
          typeExplicit: true,
          uncertaintyMeters: 4_500,
          reliability: 0.76,
          publishedAt: now - 20 * 60_000
        }
      ],
      now
    );
    expect(ttlFiltered).toHaveLength(1);
    expect(ttlFiltered[0].trackType).toBe("uav");

    expect(getTargetDisplayMeta("uav", "osint-1", "Герань-5 (реактивний БпЛА)").categoryLabel).toBe("Реактивний ударний БпЛА");
    expect(getTargetDisplayMeta("uav", "osint-2", "Реактивний БпЛА").categoryLabel).toBe("Реактивний ударний БпЛА");
    expect(getTargetDisplayMeta("uav", "osint-3", "Гербера (імітатор)").categoryLabel).toBe("БпЛА-імітатор / хибна ціль");
    expect(getTargetDisplayMeta("uav", "osint-4", "Молнія (ударний БпЛА)").categoryLabel).toBe("Ударний БпЛА / баражуючий боєприпас");
    expect(getTargetDisplayMeta("uav", "osint-5", "Орлан-10").categoryLabel).toBe("Розвідувальний БпЛА");
  });

  it("applies Huber IRLS spatial outlier rejection and honest spread-based uncertainty floor", () => {
    const out = fuseConsensusThreats(
      [
        {
          id: "h1",
          source: "alerts.in.ua",
          lineage: "origin:air_force_ps_zsu",
          lat: 49.500,
          lon: 31.000,
          trackType: "uav",
          modelUk: "Герань-5 (реактивний БпЛА)",
          typeExplicit: true,
          uncertaintyMeters: 4_500,
          reliability: 0.84,
          publishedAt: now - 30_000
        },
        {
          id: "h2",
          source: "mapa.ua",
          lineage: "relay:mapa.ua",
          lat: 49.506,
          lon: 31.004,
          trackType: "uav",
          modelUk: "Реактивний БпЛА",
          typeExplicit: true,
          uncertaintyMeters: 4_500,
          reliability: 0.78,
          publishedAt: now - 35_000
        },
        {
          id: "h3-outlier",
          source: "ua-alert.online",
          lineage: "relay:ua-alert.online",
          lat: 49.640, // ~15.6 km north outlier (inside 18 km cluster gate, outside 8 km Huber threshold)
          lon: 31.000,
          trackType: "uav",
          modelUk: "Реактивний БпЛА",
          typeExplicit: true,
          uncertaintyMeters: 4_500,
          reliability: 0.78,
          publishedAt: now - 35_000
        }
      ],
      now
    );
    expect(out).toHaveLength(1);
    expect(out[0].spatialOutliersDownweighted).toBe(1);
    // Naive average would be ~49.549; Huber IRLS keeps fused point anchored closer to the agreeing pair
    expect(out[0].lat).toBeLessThan(49.535);
    expect(out[0].spatialSpreadMeters).toBeGreaterThan(5_000);
    // Honest uncertainty floor inflates sigma instead of claiming false ~2.8 km certainty
    expect(out[0].uncertaintyMeters).toBeGreaterThanOrEqual(Math.round(out[0].spatialSpreadMeters * 0.7));
  });
});
