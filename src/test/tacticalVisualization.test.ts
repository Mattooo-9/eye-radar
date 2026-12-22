import { describe, expect, it } from "vitest";
import {
  getTacticalIconMeta,
  resolveTargetIconKey,
  TACTICAL_SVG_ICONS,
  type TacticalIconKey
} from "../client/lib/tacticalSvgIcons.js";
import { mergeAlertRegion, parseAlertsInUaSitrepOblasts } from "../server/sources/alertsInUa.js";
import { parseAlertsInUaSitrep } from "../server/sources/alertsSitrepParser.js";
import { interpolateWindVectorIDW } from "../server/sources/openMeteoWind.js";
import {
  computeCorridorKinematics,
  correlateCorridorSequence
} from "../server/core/dataQualityEngine.js";
import type { AlertRegion } from "../server/domain/types.js";

describe("Unified Tactical SVG Pictograms & Regional Alert Classification", () => {
  it("resolves distinct recognizable SVG icon keys and Ukrainian labels for every threat/warning class", () => {
    const cases: Array<[string, string | undefined, TacticalIconKey]> = [
      ["munition", "Х-47М2 Кинджал", "missile_aeroballistic"],
      ["munition", "Іскандер-М балістика", "missile_ballistic"],
      ["munition", "Крилата ракета Х-101", "missile_cruise"],
      ["uav", "Герань-5 (реактивний БпЛА)", "uav_geran5"],
      ["uav", "Shahed-238 реактивний (Jet)", "uav_jet"],
      ["uav", "Shahed-136 / Герань-2", "shahed_prop"],
      ["uav", "Орлан-10 розвідувальний", "uav_recon"],
      ["bomb", "КАБ / УМПК", "kab_bomb"],
      ["fpv", "FPV-дрон", "fpv_quad"],
      ["aircraft", "F-16 / Тактична авіація", "aircraft_fighter"],
      ["aircraft", "Boeing E-3A SENTRY AWACS", "aircraft_awacs"],
      ["helicopter", "Мі-8", "helicopter"],
      ["unknown", undefined, "unknown_contact"],
      ["thermal", "NASA FIRMS VIIRS", "thermal_firms"]
    ];

    for (const [type, model, expectedKey] of cases) {
      const key = resolveTargetIconKey(type, model);
      expect(key).toBe(expectedKey);
      const meta = getTacticalIconMeta(key);
      expect(meta.paths.length).toBeGreaterThan(0);
      expect(meta.labelUk.trim().length).toBeGreaterThan(2);
      expect(meta.shortBadgeUk.trim().length).toBeGreaterThan(1);
    }

    // Also verify unconfirmed regional missile danger icon & impact icon exist with Ukrainian labels
    expect(TACTICAL_SVG_ICONS.warning_missile_unconfirmed.labelUk.toLowerCase()).toContain("ракет");
    expect(TACTICAL_SVG_ICONS.warning_air_raid.labelUk.toLowerCase()).toContain("тривога");
    expect(TACTICAL_SVG_ICONS.impact_event.labelUk).toContain("Приліт");
  });

  it("extracts distinct red (missile) and yellow (drone) regional alerts from alerts.in.ua SITREP", () => {
    const sitrep = [
      "# UKRAINE AIR RAID SITREP",
      "## 3. CURRENT WARNING STATUS",
      "**Kyiv Oblast (Київська область)** — Air raid alert in effect. Alert level: red (missile danger).",
      "**Odesa Oblast (Одеська область)** — Air raid alert in effect. Alert level: yellow (drone threat).",
      "**Sumy Oblast (Сумська область)** — Artillery shelling in effect.",
      "## 4. SUMMARY"
    ].join("\n");

    const regions = parseAlertsInUaSitrepOblasts(sitrep, 1_795_520_000_000);
    expect(regions).toHaveLength(3);

    const kyiv = regions.find((r) => r.name === "Київська область");
    expect(kyiv?.alertLevel).toBe("red");
    expect(kyiv?.threatKind).toBe("missile");

    const odesa = regions.find((r) => r.name === "Одеська область");
    expect(odesa?.alertLevel).toBe("yellow");
    expect(odesa?.threatKind).toBe("drone");

    const sumy = regions.find((r) => r.name === "Сумська область");
    expect(sumy?.threatKind).toBe("artillery");
  });

  it("strips false red/missile tags on permanently occupied territories and preserves drone kind on merge", () => {
    const sitrep = [
      "# UKRAINE AIR RAID SITREP",
      "## 3. CURRENT WARNING STATUS",
      "**Autonomous Republic of Crimea (Автономна Республіка Крим)** — Air raid alert in effect. Alert level: red (missile danger).",
      "**Luhansk Oblast (Луганська область)** — Air raid alert in effect. Alert level: red (missile danger).",
      "**Kyiv Oblast (Київська область)** — Air raid alert in effect. Alert level: yellow (drone threat).",
      "## 4. SUMMARY"
    ].join("\n");

    const now = 1_795_520_000_000;
    const regions = parseAlertsInUaSitrepOblasts(sitrep, now);
    const crimea = regions.find((r) => r.name === "Автономна Республіка Крим");
    const luhansk = regions.find((r) => r.name === "Луганська область");
    expect(crimea?.alertLevel).toBeUndefined();
    expect(crimea?.threatKind).toBe("air_raid");
    expect(luhansk?.alertLevel).toBeUndefined();
    expect(luhansk?.threatKind).toBe("air_raid");

    // Merging generic air_raid over yellow drone must keep "drone", and merging Crimea red must strip red
    const fused = new Map<string, AlertRegion>();
    mergeAlertRegion(fused, {
      id: "київська область",
      name: "Київська область",
      active: true,
      type: "oblast",
      updatedAt: now,
      alertLevel: "yellow",
      threatKind: "drone"
    });
    mergeAlertRegion(fused, {
      id: "київська область",
      name: "Київська область",
      active: true,
      type: "oblast",
      updatedAt: now + 1000,
      threatKind: "air_raid"
    });
    mergeAlertRegion(fused, {
      id: "севастополь",
      name: "Севастополь",
      active: true,
      type: "city",
      updatedAt: now,
      alertLevel: "red",
      threatKind: "missile"
    });

    expect(fused.get("київська область")?.threatKind).toBe("drone");
    expect(fused.get("київська область")?.alertLevel).toBe("yellow");
    expect(fused.get("севастополь")?.alertLevel).toBeUndefined();
    expect(fused.get("севастополь")?.threatKind).toBe("air_raid");
  });

  it("computes IDW flight-level wind blending, wind-compensated kinematics, time-growing sigma and 1-to-1 corridor matching", () => {
    // 1. Spatial IDW interpolation between two opposite/adjacent stations
    const blended = interpolateWindVectorIDW(49.5, 33.0, [
      { lat: 50.45, lon: 30.52, speedKmh: 36, directionDeg: 270 },
      { lat: 48.46, lon: 35.05, speedKmh: 18, directionDeg: 270 }
    ]);
    expect(blended).not.toBeNull();
    expect(blended!.speedKmh).toBeGreaterThan(20);
    expect(blended!.speedKmh).toBeLessThan(35);
    expect(blended!.directionDeg).toBe(270);

    // 2. Tailwind (blowing East 270->090) pushes Eastbound UAV faster than headwind + grows uncertainty over time
    const t0 = 1_795_520_000_000;
    const tailwind = computeCorridorKinematics({
      anchorLat: 49.5,
      anchorLon: 32.0,
      publishedAt: t0,
      now: t0 + 10_000,
      headingDeg: 90,
      trackType: "uav",
      isJet: false,
      windVector: { speedKmh: 36, directionDeg: 270 } // wind from 270 (West) blows toward 90 (East) = tailwind!
    });
    const headwind = computeCorridorKinematics({
      anchorLat: 49.5,
      anchorLon: 32.0,
      publishedAt: t0,
      now: t0 + 10_000,
      headingDeg: 270,
      trackType: "uav",
      isJet: false,
      windVector: { speedKmh: 36, directionDeg: 270 } // heading 270 into West wind = headwind!
    });
    expect(tailwind.liveSpeedMs).toBeGreaterThan(headwind.liveSpeedMs);

    const later = computeCorridorKinematics({
      anchorLat: 49.5,
      anchorLon: 32.0,
      publishedAt: t0,
      now: t0 + 300_000,
      headingDeg: 90,
      trackType: "uav",
      isJet: false,
      hasCorridorVerification: true
    });
    expect(later.uncertaintyMeters).toBeGreaterThan(2_800);

    // 3. Confirmed ballistic munition envelope
    const ballistic = computeCorridorKinematics({
      anchorLat: 48.5,
      anchorLon: 35.0,
      publishedAt: t0,
      now: t0 + 5_000,
      headingDeg: 315,
      trackType: "munition",
      isJet: false,
      isBallistic: true
    });
    expect(ballistic.liveSpeedMs).toBeGreaterThan(300);

    // 4. 1-to-1 corridor matching prevents two upstream UAVs collapsing onto a single downstream sighting
    const matched = correlateCorridorSequence([
      { id: "uav_a1", publishedAt: t0, lat: 49.0, lon: 36.0, trackType: "uav", isJet: false, heading: 270 },
      { id: "uav_b1", publishedAt: t0 + 10_000, lat: 49.05, lon: 35.8, trackType: "uav", isJet: false, heading: 270 },
      { id: "uav_downstream", publishedAt: t0 + 900_000, lat: 49.0, lon: 35.4, trackType: "uav", isJet: false }
    ]);
    expect(matched.supersededIds.size).toBe(1);

    // 5. Realistic hyperbolic Jet UAV cruise speed (~122 m/s => > 110 m/s at 10s) and long-range 41 min / ~325 km correlation
    const jetKin = computeCorridorKinematics({
      anchorLat: 51.27,
      anchorLon: 30.22,
      publishedAt: t0,
      now: t0 + 10_000,
      headingDeg: 270,
      trackType: "uav",
      isJet: true
    });
    expect(jetKin.liveSpeedMs).toBeGreaterThan(110);

    const longRangeJet = correlateCorridorSequence([
      { id: "jet_chornobyl", publishedAt: t0, lat: 51.272, lon: 30.224, trackType: "uav", isJet: true },
      { id: "jet_manevychi", publishedAt: t0 + 41 * 60_000, lat: 51.292, lon: 25.55, trackType: "uav", isJet: true }
    ]);
    expect(longRangeJet.supersededIds.has("jet_chornobyl")).toBe(true);
    const derivedHeading = longRangeJet.derivedHeadingById.get("jet_manevychi");
    const derivedSpeed = longRangeJet.derivedSpeedMsById.get("jet_manevychi");
    expect(typeof derivedHeading).toBe("number");
    expect(derivedHeading!).toBeGreaterThan(255);
    expect(derivedHeading!).toBeLessThan(285);
    expect(typeof derivedSpeed).toBe("number");
    expect(derivedSpeed!).toBeGreaterThan(120);
    expect(derivedSpeed!).toBeLessThan(150);

    // 6. Sharp 120-deg maneuvering Shahed dogleg (P1 -> P2 -> P3) links continuously with curvature turn rate
    const dogleg = correlateCorridorSequence([
      { id: "shahed_p1", publishedAt: t0, lat: 49.50, lon: 31.00, trackType: "uav", isJet: false, heading: 0 },
      { id: "shahed_p2", publishedAt: t0 + 10 * 60_000, lat: 49.70, lon: 31.00, trackType: "uav", isJet: false },
      { id: "shahed_p3", publishedAt: t0 + 22 * 60_000, lat: 49.59, lon: 31.30, trackType: "uav", isJet: false }
    ]);
    expect(dogleg.supersededIds.size).toBe(2);
    expect(dogleg.parentIdById.get("shahed_p2")).toBe("shahed_p1");
    expect(dogleg.parentIdById.get("shahed_p3")).toBe("shahed_p2");
    expect(dogleg.trailById.get("shahed_p3")?.length).toBe(3);
    const doglegTurnRate = dogleg.derivedTurnRateDegPerSecById.get("shahed_p3");
    expect(typeof doglegTurnRate).toBe("number");
    expect(doglegTurnRate!).toBeGreaterThan(0);
  });

  it("extracts Ukrainian & English course-change and circling UAV maneuvers in SITREP parser", () => {
    const now = new Date("2026-12-15T14:15:00+02:00").getTime();
    const md = [
      "## 4. THREAT ACTIVITY",
      "- **14:10 — attack drones (1 tracked)** over Boryspil (Бориспіль) — 🛵 БпЛА біля Борисполя, летів на південь, але змінив курс на Київ",
      "- **14:12 — attack drones (1 tracked)** over Kaniv (Канів) — 🛵 UAV near Kaniv changed course toward Cherkasy",
      "- **14:14 — attack drones (1 tracked)** over Uman (Умань) — 🛵 БпЛА кружляє біля Умані",
      "## 6. LAST THREAT MESSAGES"
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(md, now);
    const byCity = new Map(parsed.activeThreats.map((t) => [t.place.nameUk, t]));

    const boryspil = byCity.get("Бориспіль");
    expect(boryspil?.isManeuvering).toBe(true);
    expect(boryspil?.isCircling).toBeFalsy();
    expect(boryspil?.destinationPlace?.nameUk).toBe("Київ");
    expect(boryspil?.heading).toBeGreaterThan(270);
    expect(boryspil?.heading).toBeLessThan(320);

    const kaniv = byCity.get("Канів");
    expect(kaniv?.isManeuvering).toBe(true);
    expect(kaniv?.destinationPlace?.nameUk).toBe("Черкаси");
    expect(kaniv?.heading).toBeGreaterThan(120);
    expect(kaniv?.heading).toBeLessThan(170);

    const uman = byCity.get("Умань");
    expect(uman?.isManeuvering).toBe(true);
    expect(uman?.isCircling).toBe(true);
    expect(uman?.heading).toBeUndefined();
  });

  it("handles concatenated multi-oblast §6 lines, plural cities, Black Sea coastal fallback, freshness & NE border guard", () => {
    const now = new Date("2026-12-15T15:04:00+02:00").getTime();
    const md = [
      "## 4. THREAT ACTIVITY",
      "- **15:03 — attack drones (1 tracked)** over Zaporizhzhia (Запоріжжя) — 🏍 Реактивний БпЛА над Запоріжжям",
      "- **14:43 — attack drones (1 tracked)** over Zaporizhzhia (Запоріжжя) — 🏍 Реактивні БпЛА на Запоріжжя з півдня",
      "- **14:50 — attack drones (1 tracked)** over Chorne more (Чорне море) — 🛵 Одещина: ударний БпЛА курсом на Сергіївку з акваторії Чорного моря",
      "## 6. LAST THREAT MESSAGES",
      "- **15:02** — Повітряні сили ЗСУ: Миколаївщина: ще реактивні БпЛА на південь області з акваторії Чорного моря",
      "- **15:01** — Повітряні сили ЗСУ: Сумщина: реактивні БпЛА на Конотоп, Тростянець",
      "- **14:57** — Повітряні сили ЗСУ: Реактивний та ударний БпЛА на Суми з півночі Сумщина: реактивний БпЛА курсом на Лебедин",
      "- **14:52** — Повітряні сили ЗСУ: Чернігівщина: реактивні БпЛА курсом на Ніжин, Ічню, Парафіївку"
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(md, now);

    // 1. Fresh 15:03 §4 row beats older 14:43 row at the same city
    const zp = parsed.activeThreats.find((t) => t.place.nameUk === "Запоріжжя");
    expect(zp).toBeDefined();
    expect(zp?.rawText).toContain("15:03");

    // 2. Black Sea §4 anchors onto coastal Serhiivka (never generic Chorne More)
    const serhiivka = parsed.activeThreats.find((t) => t.place.nameUk === "Сергіївка");
    expect(serhiivka).toBeDefined();
    expect(serhiivka?.heading).toBe(0);

    // 3. Concatenated multi-oblast §6 + plural cities + coastal subregion fallback all emit cleanly
    const sec6Cities = new Set(parsed.airForceMessages.map((m) => m.place.nameUk));
    expect(sec6Cities.has("Конотоп")).toBe(true);
    expect(sec6Cities.has("Тростянець")).toBe(true);
    expect(sec6Cities.has("Суми")).toBe(true);
    expect(sec6Cities.has("Лебедин")).toBe(true);
    expect(sec6Cities.has("Ніжин")).toBe(true);
    expect(sec6Cities.has("Ічня")).toBe(true);
    expect(sec6Cities.has("Парафіївка")).toBe(true);
    const coastalFallback = parsed.airForceMessages.find((m) => m.isSubregionFallback && m.place.oblast === "Mykolaiv");
    expect(coastalFallback).toBeDefined();
    expect(coastalFallback?.heading).toBe(0);

    // 4. Anti-reversal NE border guard blocks west->east Chernihiv->Konotop false 76° link
    const t0 = now - 30 * 60_000;
    const antiRev = correlateCorridorSequence([
      { id: "jet_nizhyn", publishedAt: t0, lat: 51.038, lon: 31.887, trackType: "uav", isJet: true },
      { id: "jet_konotop", publishedAt: t0 + 18 * 60_000, lat: 51.239, lon: 33.208, trackType: "uav", isJet: true }
    ]);
    expect(antiRev.supersededIds.size).toBe(0);
    expect(antiRev.derivedHeadingById.get("jet_konotop")).toBeUndefined();
  });
});
