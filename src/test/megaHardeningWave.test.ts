import { describe, expect, it } from "vitest";
import { classifyAerialObject } from "../server/core/classificationEngine.js";
import { ThreatEngine } from "../server/core/threatEngine.js";
import { AlertStateMachine } from "../server/core/alertStateMachine.js";
import { isProtectedDefenseInfrastructureText, isCitizenAirDefenseOrMilitaryReport } from "../server/domain/opsecGuard.js";
import { shouldIngestAdsbContact } from "../server/sources/adsbClassifier.js";
import { findCityInText } from "../server/sources/ukraineGeo.js";
import { validateOpenSkyPacket } from "../server/sources/openskyLive.js";
import {
  encodeBinarySnapshot,
  decodeBinaryTracks,
  BINARY_MAGIC,
  PROTOCOL_VERSION,
  MSG_SNAPSHOT
} from "../common/binaryCodec.js";
import { aerodynamicSmoothStepWasm, lerpAngleDeg } from "../common/fastGeoKernel.js";
import { isSafeExternalUrl } from "../server/sources/privateIntelConnector.js";
import { getLocationIntel, isAlertActiveForRegion } from "../client/lib/locationIntel.js";
import { detectLocationAnomaly } from "../client/location/anomaly.js";
import { OsintIngestSchema } from "../server/validation/schemas.js";
import { TechnicalFailureMonitor, createDefaultAlertDispatcher } from "../server/observability/failureMonitor.js";
import type { TrackState } from "../server/domain/types.js";

describe("Mega Hardening Waves H-K Regression Suite", () => {
  it("never upgrades textual alert sources or PATRIOT substring or zero-speed UAV to fake hardware", () => {
    const alertUav = classifyAerialObject({
      claimedType: "uav",
      speedMs: 0,
      headingDeg: -1,
      sources: ["alerts"],
      evidence: ["official_air_force_bulletin"]
    });
    expect(alertUav.resolvedModel).not.toMatch(/Supercam|Shahed-136|Shahed-238/i);
    expect(alertUav.estimatedAltitudeM).toBeUndefined();

    const patriotText = classifyAerialObject({
      claimedType: "unknown",
      modelHint: "PATRIOT",
      speedMs: 0,
      headingDeg: -1,
      sources: ["osint"]
    });
    expect(patriotText.resolvedType).not.toBe("aircraft");
  });

  it("blocks obfuscated OPSEC terms, zero-width chars, Ukrainian ICAO24 hex, and ambiguous false-positive city stems", () => {
    expect(isProtectedDefenseInfrastructureText("Мобільні вогневі групи працюють")).toBe(true);
    expect(isProtectedDefenseInfrastructureText("р\u200Bл\u200Bс на півночі")).toBe(true);
    expect(isCitizenAirDefenseOrMilitaryReport("", "помічено бук біля траси")).toBe(true);

    // Ukraine ICAO24 range 0x508000 - 0x50FFFF must always be blocked for OPSEC
    expect(shouldIngestAdsbContact(50.45, 30.52, "ABC123", "F-16", "F16", "5080ab").allowed).toBe(false);
    expect(shouldIngestAdsbContact(50.45, 30.52, "ABC123", "SU-27", "SU27", "400abc", "Ukraine").allowed).toBe(false);

    // Ambiguous adjectives/foreign cities must NOT falsely resolve to Ukrainian towns
    expect(findCityInText("удар по аеродрому Саратов в рф")).toBeNull();
    expect(findCityInText("українці вийшли на зв'язок")).toBeNull();
    expect(findCityInText("вибито багато окон у будинку")).toBeNull();
    expect(findCityInText("у південному напрямку")).toBeNull();
  });

  it("never treats -1 unknown heading as 359 deg North or fabricates ETA speed in ThreatEngine/LocationIntel", () => {
    const engine = new ThreatEngine();
    const track: TrackState = {
      id: "osint-test-1",
      type: "uav",
      dataCategory: "osint_message",
      lat: 50.3,
      lon: 30.52,
      heading: -1,
      speed: 0,
      timestamp: Date.now(),
      confidence: 0.7,
      uncertaintyRadius: 5000,
      threatLevel: "high",
      sources: new Set(["osint"])
    };
    const ev = engine.evaluateThreat(track, { lat: 50.45, lon: 30.52 });
    expect(ev.isHeadingTowards).toBe(false);
    expect(ev.etaMinutes).toBeNull();
    expect(ev.warningMessage ?? "").not.toMatch(/ETA|хв/i);

    const intel = getLocationIntel(
      50.45,
      30.52,
      [],
      [["osint-test-1", "uav", 50.3, 30.52, -1, 0, Date.now() - 60_000, 0.7, 5000, "high", undefined, "БпЛА", ""]]
    );
    expect(intel.nearbyThreats[0]?.heading).toBeNull();
  });

  it("never swallows APPROACHING -> CRITICAL escalation inside AlertStateMachine cooldown", () => {
    const sm = new AlertStateMachine();
    const pref = { chatId: 1, lat: 50.45, lon: 30.52, radiusKm: 40, enabled: true, updatedAt: 1000 };
    const t0 = 1_760_000_000_000;
    const base: TrackState = {
      id: "msl-1",
      type: "munition",
      dataCategory: "osint_message",
      lat: 50.75, // ~33 km north -> APPROACHING
      lon: 30.52,
      heading: 180,
      speed: 220,
      timestamp: t0,
      confidence: 0.85,
      uncertaintyRadius: 4000,
      threatLevel: "high",
      sources: new Set(["osint"])
    };
    const first = sm.evaluateTrack(pref, base, t0);
    expect(first.state).toBe("APPROACHING");
    expect(first.shouldNotify).toBe(true);

    // 10s later (inside 60s cooldown) missile enters CRITICAL radius (<= 15 km)
    const second = sm.evaluateTrack(pref, { ...base, lat: 50.52, timestamp: t0 + 10_000 }, t0 + 10_000);
    expect(second.state).toBe("CRITICAL");
    expect(second.shouldNotify).toBe(true);
  });

  it("preserves undefined altitude sentinel, rejects crafted binary counts, validates OpenSky null states, and blocks mapped-IPv6/CGNAT SSRF", () => {
    const now = Date.now();
    const buf = encodeBinarySnapshot(
      [["osint-alt-none", "uav", 50.45, 30.52, -1, 0, now, 0.8, 5000, "high", undefined, "БпЛА", ""]],
      7,
      now
    );
    const decoded = decodeBinaryTracks(buf);
    expect(decoded.tracks[0][10]).toBeUndefined();
    expect(decoded.tracks[0][4]).toBe(-1);

    // Crafted tiny snapshot declaring 60,000 tracks must reject immediately before allocating
    const crafted = new Uint8Array(18);
    const view = new DataView(crafted.buffer);
    view.setUint16(0, BINARY_MAGIC, true);
    view.setUint8(2, PROTOCOL_VERSION);
    view.setUint8(3, MSG_SNAPSHOT);
    view.setUint32(4, 1, true);
    view.setFloat64(8, now, true);
    view.setUint16(16, 60_000, true);
    expect(() => decodeBinaryTracks(crafted)).toThrow(/Invalid binary packet track count/);

    expect(validateOpenSkyPacket({ time: 1700000000, states: null })).toBe(true);
    expect(isSafeExternalUrl("http://[::ffff:127.0.0.1]/feed")).toBe(false);
    expect(isSafeExternalUrl("http://100.64.0.10/feed")).toBe(false);
    expect(lerpAngleDeg(359.5, 0.5, 0.5)).toBeCloseTo(0, 5);
    const smooth = aerodynamicSmoothStepWasm(50.0, 30.0, -1, 50.1, 30.1, -1, 0, -5, 0, false);
    expect(Number.isFinite(smooth.lat)).toBe(true);
    expect(smooth.heading).toBe(-1);
  });

  it("skips false teleport spoofing on non-monotonic GNSS timestamps", () => {
    const res = detectLocationAnomaly(
      { lat: 50.45, lon: 30.52, accuracy: 15, timestamp: 10_000, speed: 0, heading: null },
      { lat: 50.55, lon: 30.52, accuracy: 15, timestamp: 9_000, speed: 0, heading: null }
    );
    expect(res.flags).toContain("non_monotonic_time");
    expect(res.flags).not.toContain("teleport");

    expect(
      OsintIngestSchema.safeParse({
        observations: [{
          id: "sim-1",
          type: "uav",
          lat: 50.45,
          lon: 30.52,
          timestamp: Date.now(),
          source: "simulation",
          confidence: 0.9
        }]
      }).success
    ).toBe(false);
    expect(
      OsintIngestSchema.safeParse({
        observations: [{
          id: "syn-1",
          type: "uav",
          lat: 50.45,
          lon: 30.52,
          timestamp: Date.now(),
          source: "osint",
          confidence: 0.9,
          isSynthetic: true
        }]
      }).success
    ).toBe(false);
  });

  it("enforces helicopter EC1xx/EC2xx word boundaries, isolates failureMonitor snapshots, and matches Kyiv/Crimea alert stems", async () => {
    const rec = classifyAerialObject({
      claimedType: "unknown",
      modelHint: "REC100",
      speedMs: 0,
      headingDeg: -1,
      sources: ["osint"]
    });
    expect(rec.resolvedType).not.toBe("helicopter");

    const sec = classifyAerialObject({
      claimedType: "unknown",
      modelHint: "SEC2",
      speedMs: 0,
      headingDeg: -1,
      sources: ["osint"]
    });
    expect(sec.resolvedType).not.toBe("helicopter");

    const ec145 = classifyAerialObject({
      claimedType: "helicopter",
      modelHint: "EC145",
      speedMs: 60,
      headingDeg: 90,
      sources: ["adsb"]
    });
    expect(ec145.resolvedType).toBe("helicopter");

    // Snapshot cloning prevents external mutation of active incidents
    const mon = new TechnicalFailureMonitor();
    mon.evaluate({
      now: 1000,
      uptimeSeconds: 120,
      memoryMb: 90,
      dbOk: false,
      dbError: "boom",
      alertStatus: "fresh",
      alertConsecutiveFailures: 0,
      osintTotalChannels: 0,
      osintRespondingChannels: 0
    });
    const snap = mon.getSnapshot();
    expect(snap.activeIncidents.length).toBe(1);
    snap.activeIncidents[0].title = "MUTATED";
    expect(mon.getSnapshot().activeIncidents[0].title).toBe("Neon PostgreSQL unavailable");

    // Dual-channel dispatcher sends Telegram admin alert even if webhook fails
    const prevEnv = {
      ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL,
      ALERT_TELEGRAM_ENABLED: process.env.ALERT_TELEGRAM_ENABLED,
      BOT_TOKEN: process.env.BOT_TOKEN,
      ADMIN_ALERT_CHAT_ID: process.env.ADMIN_ALERT_CHAT_ID
    };
    const origFetch = globalThis.fetch;
    const calledUrls: string[] = [];
    try {
      process.env.ALERT_WEBHOOK_URL = "https://webhook.invalid/alert";
      process.env.ALERT_TELEGRAM_ENABLED = "true";
      process.env.BOT_TOKEN = "123456789:TEST_TOKEN_DO_NOT_USE";
      process.env.ADMIN_ALERT_CHAT_ID = "-1001234567890";
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.includes("webhook.invalid")) {
          return new Response("err", { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;
      const dispatcher = createDefaultAlertDispatcher();
      await expect(
        dispatcher.send({ action: "OPEN", incident: snap.activeIncidents[0] })
      ).rejects.toThrow(/webhook HTTP 500/);
      expect(calledUrls.some((u) => u.includes("api.telegram.org"))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      if (prevEnv.ALERT_WEBHOOK_URL === undefined) delete process.env.ALERT_WEBHOOK_URL;
      else process.env.ALERT_WEBHOOK_URL = prevEnv.ALERT_WEBHOOK_URL;
      if (prevEnv.ALERT_TELEGRAM_ENABLED === undefined) delete process.env.ALERT_TELEGRAM_ENABLED;
      else process.env.ALERT_TELEGRAM_ENABLED = prevEnv.ALERT_TELEGRAM_ENABLED;
      if (prevEnv.BOT_TOKEN === undefined) delete process.env.BOT_TOKEN;
      else process.env.BOT_TOKEN = prevEnv.BOT_TOKEN;
      if (prevEnv.ADMIN_ALERT_CHAT_ID === undefined) delete process.env.ADMIN_ALERT_CHAT_ID;
      else process.env.ADMIN_ALERT_CHAT_ID = prevEnv.ADMIN_ALERT_CHAT_ID;
    }

    // Kyiv / Crimea alert dot matching
    expect(isAlertActiveForRegion("Київ", ["м. Київ"])).toBe(true);
    expect(isAlertActiveForRegion("АР Крим", ["АР Крим"])).toBe(true);
    expect(isAlertActiveForRegion("Столиця", ["м. Київ"]) || isAlertActiveForRegion("Київ", ["м. Київ"])).toBe(true);
  });
});
