import { describe, expect, it } from "vitest";
import {
  aerodynamicSmoothStepWasm,
  bearingDegreesWasm,
  destinationPointWasm,
  fastFlatDistSqM,
  getRustWasmInfo,
  haversineMetersWasm,
  immPredictAndUpdateWasm,
  isFastGeoWasmActive,
  lerpAngleDeg,
  pointInPolygonWasm,
  shortestAngleDeltaDeg
} from "../common/fastGeoKernel.js";
import { UKRAINE_BORDER_POLYGON } from "../server/domain/geo.js";
import { classifySitrepWeapon, parseAlertsInUaSitrep } from "../server/sources/alertsSitrepParser.js";
import { PublicOsintFeedSource } from "../server/sources/publicOsintFeed.js";
import { computeCorridorKinematics } from "../server/core/dataQualityEngine.js";
import { getTargetDisplayMeta } from "../client/lib/targetSpecs.js";
import {
  getPacketEpistemicState,
  inspectPacketTruthfulness
} from "../client/lib/uiTruthfulnessGuard.js";
import type { TrackPacket } from "../client/hooks/useWsRadar.js";

describe("Compiled rustc wasm32 geo/IMM engine & unverified OSINT signals", () => {
  it("runs genuine rustc-compiled wasm32 binary with exact geodesy, polygon, IMM Kalman & 60fps flight math", () => {
    const info = getRustWasmInfo();
    expect(isFastGeoWasmActive()).toBe(true);
    expect(info.active).toBe(true);
    expect(info.engine).toBe("rustc-wasm32");
    expect(info.compiler.startsWith("rustc ")).toBe(true);
    expect(info.bytes).toBeGreaterThan(500);
    expect(info.exportsCount).toBeGreaterThanOrEqual(10);

    // 1. Geodesy (Haversine, bearing, destinationPoint, flat-dist prefilter)
    const exactDist = haversineMetersWasm(50.4501, 30.5234, 46.4825, 30.7233);
    expect(exactDist).toBeGreaterThan(441_000);
    expect(exactDist).toBeLessThan(442_500);
    const flatDist = Math.sqrt(fastFlatDistSqM(50.4501, 30.5234, 46.4825, 30.7233));
    expect(Math.abs(flatDist - exactDist) / exactDist).toBeLessThan(0.005);

    const bEast = bearingDegreesWasm(50.45, 30.52, 50.45, 31.52);
    expect(Math.abs(bEast - 89.6)).toBeLessThan(1.0);

    const dest = destinationPointWasm(50.0, 30.0, 0, 111_195);
    expect(dest.lat).toBeCloseTo(51.0, 1);
    expect(dest.lon).toBeCloseTo(30.0, 4);

    // 2. Angular shortest delta & circular interpolation
    expect(shortestAngleDeltaDeg(350, 10)).toBeCloseTo(20, 6);
    expect(shortestAngleDeltaDeg(10, 350)).toBeCloseTo(-20, 6);
    expect(Math.abs(shortestAngleDeltaDeg(0, 180))).toBeCloseTo(180, 6);
    expect(lerpAngleDeg(350, 10, 0.5)).toBeCloseTo(0, 6);
    expect(lerpAngleDeg(350, 10, 0.25)).toBeCloseTo(355, 6);

    // 3. National border polygon check inside WASM linear memory
    expect(pointInPolygonWasm(50.4501, 30.5234, UKRAINE_BORDER_POLYGON)).toBe(true);
    expect(pointInPolygonWasm(52.2297, 21.0122, UKRAINE_BORDER_POLYGON)).toBe(false); // Warsaw
    expect(pointInPolygonWasm(55.7558, 37.6173, UKRAINE_BORDER_POLYGON)).toBe(false); // Moscow

    // 4. Bar-Shalom 4x4 ENU Kalman CV & CT steps in compiled Rust WASM
    const pInit = [
      [2500, 0, 0, 0],
      [0, 2500, 0, 0],
      [0, 0, 2500, 0],
      [0, 0, 0, 2500]
    ];
    const cv = immPredictAndUpdateWasm([0, 0, 100, 50], pInit, 1.0, 0.0, 0.12, 102, 49, 2500);
    expect(cv).not.toBeNull();
    expect(cv!.xPost[0]).toBeGreaterThan(99);
    expect(cv!.xPost[0]).toBeLessThan(103);
    expect(cv!.pPost[0][1]).toBeCloseTo(cv!.pPost[1][0], 9); // symmetric PSD
    expect(cv!.mahaSq).toBeLessThan(1.0);

    const ct = immPredictAndUpdateWasm([0, 0, 100, 50], pInit, 1.0, 0.08, 1.8, 103, 45, 2500);
    expect(ct).not.toBeNull();
    expect(ct!.sqrtDet).toBeGreaterThan(5000);

    // 5. 60fps Canvas aerodynamic smooth step in compiled Rust WASM (clockwise from 355° -> 15°)
    const smooth = aerodynamicSmoothStepWasm(50.0, 30.0, 355, 50.002, 30.001, 15, 50, 0.016, Math.cos((50 * Math.PI) / 180), true);
    expect(smooth.lat).toBeGreaterThan(50.0);
    expect(smooth.heading).toBeGreaterThan(355);
    expect(smooth.heading).toBeLessThan(360);
  });

  it("tags unofficial SITREP §6 community monitors distinctly from official bulletins", () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const md = [
      "## 6. LAST THREAT MESSAGES",
      "- **12:00** — **MonitChannel, unofficial**: БпЛА над Ніжином курсом на Прилуки.",
      "- **12:01** — **Повітряні Сили, official**: БпЛА над Конотопом курсом на південь."
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(md, now);
    expect(parsed.airForceMessages.length).toBeGreaterThanOrEqual(2);
    const unofficial = parsed.airForceMessages.find((m) => m.rawText.includes("Ніжин"));
    const official = parsed.airForceMessages.find((m) => m.rawText.includes("Конотоп"));

    expect(unofficial?.isUnofficialMonitor).toBe(true);
    expect(official?.isUnofficialMonitor).toBe(false);
  });

  it("classifies unverified independent OSINT packets truthfully without rejecting them", () => {
    const now = Date.now();
    const packet: TrackPacket = [
      "osint-unverified-nizhyn",
      "uav",
      51.045,
      31.886,
      -1,
      0,
      now,
      0.6,
      5500,
      "medium",
      undefined,
      "БпЛА (неперевірене) · Ніжин",
      "Неперевірене · Новинарня"
    ];

    expect(getPacketEpistemicState(packet)).toBe("unverified");
    expect(inspectPacketTruthfulness(packet, now)).toEqual({ valid: true });

    const unofficialMonitorPacket: TrackPacket = [
      "osint-sitrep-pryluky",
      "uav",
      50.59,
      32.39,
      180,
      0,
      now,
      0.72,
      4500,
      "high",
      undefined,
      "Ударний БпЛА · Прилуки",
      "Неофіційний моніторинг · MonitChannel"
    ];
    expect(getPacketEpistemicState(unofficialMonitorPacket)).toBe("unverified");
    expect(inspectPacketTruthfulness(unofficialMonitorPacket, now)).toEqual({ valid: true });
  });

  it("registers all 42 verified public feeds including regional Poltava, Khmelnytskyi, Vinnytsia, Kropyvnytskyi, Zaporizhzhia outlets", () => {
    const source = new PublicOsintFeedSource();
    const diags = source.getFeedDiagnostics();
    const ids = new Set(diags.map((d) => d.id));

    expect(diags.length).toBeGreaterThanOrEqual(42);
    expect(ids.has("web:Обозреватель")).toBe(true);
    expect(ids.has("web:Новинарня")).toBe(true);
    expect(ids.has("web:Факти ICTV")).toBe(true);
    expect(ids.has("web:МОСТ (Херсон)")).toBe(true);
    expect(ids.has("web:Kolo.news (Полтава)")).toBe(true);
    expect(ids.has("web:Всім (Хмельницький)")).toBe(true);
    expect(ids.has("web:ZPRZ.CITY (Запоріжжя)")).toBe(true);
    expect(ids.has("web:Вежа (Вінниця)")).toBe(true);
    expect(ids.has("web:Гречка (Кропивницький)")).toBe(true);
  });

  it("distinguishes Geran-2/3/4/5, decoys & missile models with truthful reference profiles and smooth live motion", () => {
    expect(classifySitrepWeapon("БпЛА Герань-5 на Київ").modelUk).toBe("Герань-5 (реактивний БпЛА)");
    expect(classifySitrepWeapon("Ударний дрон Герань-4 на Полтаву").modelUk).toBe("Герань-4 (ударний БпЛА)");
    expect(classifySitrepWeapon("Герань-3 / Shahed-238 біля Дніпра").modelUk).toBe("Герань-3 / Shahed-238 (реактивний БпЛА)");
    expect(classifySitrepWeapon("БпЛА Герань-2 курсом на Одесу").modelUk).toBe("Герань-2 / Shahed-136 (ударний БпЛА)");
    expect(classifySitrepWeapon("БпЛА Гербера над Сумами").modelUk).toBe("Гербера (БпЛА / імітатор)");
    expect(classifySitrepWeapon("Ракета Калібр курсом на Львів").modelUk).toBe("Калібр (крилата ракета)");
    expect(classifySitrepWeapon("Звичайний БпЛА на Чернігів").modelUk).toBe("Ударний БпЛА");

    const metaG4 = getTargetDisplayMeta("uav", "osint-sitrep-poltava", "Герань-4 (ударний БпЛА) · Полтава");
    const metaG5 = getTargetDisplayMeta("uav", "osint-sitrep-kyiv", "Герань-5 (реактивний БпЛА) · Київ");
    expect(metaG4.referenceProfileUk?.title).toContain("Герань-4");
    expect(metaG5.referenceProfileUk?.title).toContain("Герань-5");
    expect(metaG4.referenceProfileUk?.typicalSpeedUk).not.toBe(metaG5.referenceProfileUk?.typicalSpeedUk);
    expect(metaG5.iconKey).toBe("uav_jet");
    expect(metaG4.iconKey).toBe("shahed_prop");

    // Verify targets maintain active smooth real-time motion rather than stalling prematurely
    const now = Date.now();
    const uav5m = computeCorridorKinematics({
      anchorLat: 50.0,
      anchorLon: 32.0,
      publishedAt: now - 5 * 60_000,
      now,
      headingDeg: 270,
      trackType: "uav",
      isJet: false
    });
    expect(uav5m.liveSpeedMs).toBeGreaterThanOrEqual(35);

    const jet8m = computeCorridorKinematics({
      anchorLat: 49.0,
      anchorLon: 31.0,
      publishedAt: now - 8 * 60_000,
      now,
      headingDeg: 310,
      trackType: "uav",
      isJet: true
    });
    expect(jet8m.liveSpeedMs).toBeGreaterThanOrEqual(65);
  });
});
