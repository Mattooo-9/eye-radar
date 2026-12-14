import { afterEach, describe, expect, it } from "vitest";
import {
  BLOCK_COOLDOWN_MS,
  isBlockedCooldownActive,
  validateTelegramLocationMessage
} from "../server/bot/botAccessGuard.js";
import {
  clearDynamicOccupiedPolygonsForTests,
  setDynamicOccupiedPolygons
} from "../server/sources/ukraineGeo.js";

describe("Bot Strict Controlled-Ukraine Access Guard", () => {
  afterEach(() => {
    clearDynamicOccupiedPolygonsForTests();
  });

  it("allows real device GPS inside Ukrainian-controlled territory", () => {
    const controlledPoints = [
      { name: "Kyiv", lat: 50.4501, lon: 30.5234 },
      { name: "Lviv", lat: 49.8397, lon: 24.0297 },
      { name: "Kharkiv", lat: 49.9935, lon: 36.2304 },
      { name: "Zaporizhzhia", lat: 47.8388, lon: 35.1396 },
      { name: "Kherson right bank", lat: 46.6354, lon: 32.6169 }
    ];

    for (const pt of controlledPoints) {
      const res = validateTelegramLocationMessage({
        location: {
          latitude: pt.lat,
          longitude: pt.lon,
          horizontal_accuracy: 18
        }
      });
      expect(res.ok, `${pt.name} should be allowed`).toBe(true);
      if (res.ok) {
        expect(res.accuracyMeters).toBe(18);
      }
    }

    // Live Location (live_period >= 60) is also trusted real device GPS
    const liveRes = validateTelegramLocationMessage({
      location: {
        latitude: 48.4647,
        longitude: 35.0462,
        live_period: 900
      }
    });
    expect(liveRes.ok).toBe(true);
  });

  it("rejects manual map pin drops, forwarded messages, and venues", () => {
    const manualPin = validateTelegramLocationMessage({
      location: {
        latitude: 50.4501,
        longitude: 30.5234
      }
    });
    expect(manualPin.ok).toBe(false);
    if (!manualPin.ok) expect(manualPin.reason).toBe("manual_pin_rejected");

    const forwarded = validateTelegramLocationMessage({
      location: {
        latitude: 50.4501,
        longitude: 30.5234,
        horizontal_accuracy: 15
      },
      forward_origin: { type: "user", date: 1700000000 }
    });
    expect(forwarded.ok).toBe(false);
    if (!forwarded.ok) expect(forwarded.reason).toBe("forwarded_or_venue");

    const venueMsg = validateTelegramLocationMessage({
      location: {
        latitude: 50.4501,
        longitude: 30.5234,
        horizontal_accuracy: 15
      },
      venue: { title: "Cafe" }
    });
    expect(venueMsg.ok).toBe(false);
    if (!venueMsg.ok) expect(venueMsg.reason).toBe("forwarded_or_venue");
  });

  it("blocks Russia, Belarus, foreign countries, Crimea, and occupied territories", () => {
    const blockedPoints = [
      { name: "Moscow RF", lat: 55.7558, lon: 37.6173 },
      { name: "Minsk RB", lat: 53.9006, lon: 27.559 },
      { name: "Warsaw PL", lat: 52.2297, lon: 21.0122 },
      { name: "Simferopol Crimea", lat: 44.9521, lon: 34.1024 },
      { name: "Sevastopol", lat: 44.6166, lon: 33.5254 },
      { name: "Donetsk", lat: 48.0159, lon: 37.8029 },
      { name: "Luhansk", lat: 48.574, lon: 39.3078 },
      { name: "Mariupol", lat: 47.0951, lon: 37.5494 },
      { name: "Melitopol", lat: 46.8489, lon: 35.3653 },
      { name: "Berdiansk", lat: 46.7556, lon: 36.7889 },
      { name: "Kinburn Spit", lat: 46.52, lon: 31.68 }
    ];

    for (const pt of blockedPoints) {
      const res = validateTelegramLocationMessage({
        location: {
          latitude: pt.lat,
          longitude: pt.lon,
          horizontal_accuracy: 12
        }
      });
      expect(res.ok, `${pt.name} MUST be blocked`).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe("outside_controlled_ukraine");
      }
    }
  });

  it("dynamically blocks coordinates inside live DeepStateMap occupied polygons", () => {
    const testLat = 49.55;
    const testLon = 34.55;

    // Controlled without polygon overlay
    expect(
      validateTelegramLocationMessage({
        location: { latitude: testLat, longitude: testLon, horizontal_accuracy: 10 }
      }).ok
    ).toBe(true);

    // Inject synthetic occupied test polygon around (testLat, testLon)
    setDynamicOccupiedPolygons([
      [
        [34.50, 49.50],
        [34.60, 49.50],
        [34.60, 49.60],
        [34.50, 49.60],
        [34.50, 49.50]
      ]
    ]);

    const blocked = validateTelegramLocationMessage({
      location: { latitude: testLat, longitude: testLon, horizontal_accuracy: 10 }
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.reason).toBe("outside_controlled_ukraine");
    }
  });

  it("enforces 24h anti-spoof cooldown after an outside/occupied attempt and expires cleanly after 24h", () => {
    const t0 = 1_795_520_000_000;
    const blockedRecord = {
      enabled: false,
      cityName: "BLOCKED_OUTSIDE_UA",
      updatedAt: t0
    };

    expect(isBlockedCooldownActive(blockedRecord, t0 + 60_000)).toBe(true);
    expect(isBlockedCooldownActive(blockedRecord, t0 + BLOCK_COOLDOWN_MS - 1_000)).toBe(true);
    expect(isBlockedCooldownActive(blockedRecord, t0 + BLOCK_COOLDOWN_MS + 1_000)).toBe(false);
    expect(isBlockedCooldownActive({ enabled: true, cityName: "Київ", updatedAt: t0 }, t0 + 1000)).toBe(false);
  });
});
