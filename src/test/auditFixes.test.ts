import { describe, expect, it } from "vitest";
import {
  isCitizenAirDefenseOrMilitaryReport,
  isProtectedDefenseInfrastructureText
} from "../server/domain/opsecGuard.js";
import { isCivilAirliner, isMilitaryAircraft } from "../server/sources/adsbClassifier.js";
import { UncertaintyEventManager } from "../server/core/uncertaintyEventManager.js";
import {
  buildSignedStarsPayload,
  verifySignedStarsPayload
} from "../server/bot/starsPaymentService.js";
import { parseChangedTimestamp } from "../server/sources/alertsRegionCore.js";
import { TrackManager } from "../server/core/trackManager.js";
import { parseOsintText } from "../server/ingest/osintParser.js";

describe("3-Wave Full Audit Regression Suite", () => {
  describe("OPSEC guard (homoglyphs, Cyrillic word boundaries, interceptions)", () => {
    it("blocks Cyrillic abbreviations, mixed homoglyphs, and SAM systems", () => {
      expect(isProtectedDefenseInfrastructureText("Помічено рлс біля траси")).toBe(true);
      expect(isProtectedDefenseInfrastructureText("Робота мвг у секторі")).toBe(true);
      expect(isProtectedDefenseInfrastructureText("Стоїть зрк с-400")).toBe(true);
      expect(isProtectedDefenseInfrastructureText("Виявлено PЛC")).toBe(true); // Latin P/C + Cyrillic Л
      expect(isProtectedDefenseInfrastructureText("рлc неподалік")).toBe(true); // Latin c
    });

    it("blocks air-defense and interception citizen reports in Ukrainian and English", () => {
      expect(isCitizenAirDefenseOrMilitaryReport("sighting", "Air defense shot down UAV")).toBe(true);
      expect(isCitizenAirDefenseOrMilitaryReport("sighting", "air_defense active")).toBe(true);
      expect(isCitizenAirDefenseOrMilitaryReport("other", "збиття над районом")).toBe(true);
      expect(isCitizenAirDefenseOrMilitaryReport("other", "ціль знищено, відпрацювали")).toBe(true);
      expect(isCitizenAirDefenseOrMilitaryReport("uav", "Чути двигун БпЛА на півночі")).toBe(false);
    });
  });

  describe("ADS-B classifier word boundaries & regional airliners", () => {
    it("does not misclassify civil callsigns containing short military substrings", () => {
      expect(isMilitaryAircraft("REDWINGS", "A320")).toBe(false);
      expect(isMilitaryAircraft("ALFRED1", "")).toBe(false);
      expect(isMilitaryAircraft("METROJET", "")).toBe(false);
      expect(isCivilAirliner("RYR123", "", "B738")).toBe(true);
      expect(isCivilAirliner("LOT771", "", "E195")).toBe(true);
      expect(isCivilAirliner("BEL101", "", "AT72")).toBe(true);
      expect(isCivilAirliner("BTI404", "", "BCS3")).toBe(true);
    });

    it("still flags genuine military callsigns accurately", () => {
      expect(isMilitaryAircraft("RCH123", "C-17")).toBe(true);
      expect(isMilitaryAircraft("FORTE11", "RQ-4")).toBe(true);
      expect(isMilitaryAircraft("BAF402", "")).toBe(true);
    });
  });

  describe("UncertaintyEventManager OPSEC & TTL caps", () => {
    it("excludes radar events from getEventsNear and rejects already-expired re-ingests", () => {
      const mgr = new UncertaintyEventManager();
      const now = 1_760_000_000_000;
      mgr.ingest(
        {
          id: "rad-1",
          lat: 50.45,
          lon: 30.52,
          uncertaintyRadius: 5000,
          confidence: 0.9,
          source: "ground.radar",
          sourceFamily: "radar",
          label: "Radar",
          timestamp: now,
          ttlMs: 60_000
        },
        now
      );
      mgr.ingest(
        {
          id: "therm-1",
          lat: 50.46,
          lon: 30.52,
          uncertaintyRadius: 2500,
          confidence: 0.7,
          source: "firms",
          sourceFamily: "thermal",
          label: "Thermal",
          timestamp: now,
          ttlMs: 60_000
        },
        now
      );

      const near = mgr.getEventsNear(50.45, 30.52, 20_000, now);
      expect(near.map((e) => e.id)).toEqual(["therm-1"]);

      // Re-ingesting an event whose original timestamp is older than its TTL must NOT revive/extend it infinitely
      mgr.ingest(
        {
          id: "stale-therm",
          lat: 50.46,
          lon: 30.52,
          uncertaintyRadius: 2500,
          confidence: 0.7,
          source: "firms",
          sourceFamily: "thermal",
          label: "Old Thermal",
          timestamp: now - 120_000,
          ttlMs: 60_000
        },
        now
      );
      expect(mgr.getActiveEvents(now).some((e) => e.id === "stale-therm")).toBe(false);
    });
  });

  describe("Telegram Stars signed payload TTL & chat binding", () => {
    it("embeds and verifies chatId, amount, and rejects expired payloads", () => {
      const payload = buildSignedStarsPayload(100, 123456789);
      const valid = verifySignedStarsPayload(payload, 100);
      expect(valid.valid).toBe(true);
      expect(valid.amountStars).toBe(100);
      expect(valid.chatId).toBe(123456789);

      expect(verifySignedStarsPayload(payload, 250).valid).toBe(false);
      expect(verifySignedStarsPayload(`${payload}x`, 100).valid).toBe(false);

      // Construct an old-timestamp payload format check (signature won't match, TTL check fires first!)
      const oldTs = (Date.now() - 25 * 60 * 60 * 1000).toString(36);
      const expired = `er_stars:50:12345:${oldTs}:aabbccddeeff:000000000000000000000000`;
      const expRes = verifySignedStarsPayload(expired, 50);
      expect(expRes.valid).toBe(false);
      expect(expRes.reason).toContain("Термін дії");
    });
  });

  describe("Kyiv DST timezone parsing for alerts.in.ua / ubilling", () => {
    it("uses +03:00 in summer (EEST) and +02:00 in winter (EET)", () => {
      const summer = parseChangedTimestamp("2026-07-15 12:00:00");
      const winter = parseChangedTimestamp("2026-01-15 12:00:00");
      expect(summer).toBe(Date.parse("2026-07-15T09:00:00Z"));
      expect(winter).toBe(Date.parse("2026-01-15T10:00:00Z"));
    });
  });

  describe("TrackManager truthfulness, manual TTL, and EW jump rejection", () => {
    it("does not fabricate 45 m/s or 0 deg heading for unmeasured OSINT observations", () => {
      const tm = new TrackManager();
      const now = Date.now();
      const trk = tm.ingest({
        id: "osint-truth-1",
        type: "uav",
        lat: 50.45,
        lon: 30.52,
        source: "osint",
        confidence: 0.7,
        timestamp: now,
        uncertaintyRadius: 4000,
        meta: { cityName: "Київ" }
      });
      expect(trk).not.toBeNull();
      expect(trk!.speed).toBe(0);
      expect(trk!.heading).toBe(-1);
      expect(trk!.measuredSpeed).toBeUndefined();
      expect(trk!.measuredHeading).toBeUndefined();
    });

    it("keeps manual eyewitness reports alive beyond 10s tentative prune", () => {
      const tm = new TrackManager();
      const t0 = Date.now();
      tm.ingest({
        id: "citizen-eye-1",
        type: "uav",
        lat: 49.84,
        lon: 24.03,
        source: "manual",
        confidence: 0.5,
        timestamp: t0,
        uncertaintyRadius: 3000
      });
      tm.prune(t0 + 20_000);
      expect(tm.snapshot(false).some((t) => t.id === "citizen-eye-1")).toBe(true);
    });

    it("rejects impossible EW jump before updating IMM filter position/velocity", () => {
      const tm = new TrackManager();
      const t0 = Date.now() - 4000;
      const first = tm.ingest({
        id: "adsb-abc123",
        type: "aircraft",
        lat: 50.45,
        lon: 30.52,
        speed: 120,
        heading: 90,
        source: "adsb.lol",
        confidence: 0.9,
        timestamp: t0,
        uncertaintyRadius: 200
      });
      expect(first).not.toBeNull();

      // Impossible 150 km teleport in 2 seconds
      const jumped = tm.ingest({
        id: "adsb-abc123",
        type: "aircraft",
        lat: 51.80,
        lon: 30.52,
        speed: 120,
        heading: 90,
        source: "adsb.lol",
        confidence: 0.9,
        timestamp: t0 + 2000,
        uncertaintyRadius: 200
      });
      expect(jumped).not.toBeNull();
      expect(Math.abs(jumped!.lat - 50.45)).toBeLessThan(0.05);
      expect(jumped!.isDegraded).toBe(true);
      expect(jumped!.ewFlags).toContain("impossible_jump_rejected");
    });
  });

  describe("OSINT parser non-greedy labeled fields", () => {
    it("does not scrape trailing counts as heading/speed without explicit labels", () => {
      const noLabels = parseOsintText("uav 50.45 30.52 12 3", 1_700_000_000_000);
      expect(noLabels.length).toBeGreaterThan(0);
      expect(noLabels[0].heading).toBeUndefined();
      expect(noLabels[0].speed ?? 0).toBe(0);

      const withLabels = parseOsintText("uav 50.45 30.52 курс 180 швидкість 50", 1_700_000_000_000);
      expect(withLabels.length).toBeGreaterThan(0);
      expect(withLabels[0].heading).toBe(180);
      expect(withLabels[0].speed).toBe(50);
    });
  });
});
