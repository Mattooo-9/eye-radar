import { describe, expect, it } from "vitest";
import {
  fastFlatDistSqM,
  isFastGeoWasmActive,
  lerpAngleDeg,
  shortestAngleDeltaDeg
} from "../common/fastGeoKernel.js";
import { haversineMeters } from "../server/domain/geo.js";
import { parseAlertsInUaSitrep } from "../server/sources/alertsSitrepParser.js";
import { PublicOsintFeedSource } from "../server/sources/publicOsintFeed.js";
import {
  getPacketEpistemicState,
  inspectPacketTruthfulness
} from "../client/lib/uiTruthfulnessGuard.js";
import type { TrackPacket } from "../client/hooks/useWsRadar.js";

describe("Native WebAssembly geo kernel & unverified OSINT signals", () => {
  it("runs compiled WebAssembly f64 kernel with accurate geo/angle math", () => {
    expect(isFastGeoWasmActive()).toBe(true);

    const exactDist = haversineMeters(50.4501, 30.5234, 46.4825, 30.7233);
    const wasmDist = Math.sqrt(fastFlatDistSqM(50.4501, 30.5234, 46.4825, 30.7233));
    const relErr = Math.abs(wasmDist - exactDist) / exactDist;
    expect(relErr).toBeLessThan(0.005);

    expect(shortestAngleDeltaDeg(350, 10)).toBeCloseTo(20, 6);
    expect(shortestAngleDeltaDeg(10, 350)).toBeCloseTo(-20, 6);
    expect(Math.abs(shortestAngleDeltaDeg(0, 180))).toBeCloseTo(180, 6);
    expect(lerpAngleDeg(350, 10, 0.5)).toBeCloseTo(0, 6);
    expect(lerpAngleDeg(350, 10, 0.25)).toBeCloseTo(355, 6);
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

  it("registers all 37 verified public feeds including newly added independent outlets", () => {
    const source = new PublicOsintFeedSource();
    const diags = source.getFeedDiagnostics();
    const ids = new Set(diags.map((d) => d.id));

    expect(diags.length).toBeGreaterThanOrEqual(37);
    expect(ids.has("web:Обозреватель")).toBe(true);
    expect(ids.has("web:Новинарня")).toBe(true);
    expect(ids.has("web:Факти ICTV")).toBe(true);
    expect(ids.has("web:МОСТ (Херсон)")).toBe(true);
  });
});
