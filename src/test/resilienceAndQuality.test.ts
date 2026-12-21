import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  computeCorridorKinematics,
  computeNoisyOrReliability,
  correlateCorridorSequence,
  deduplicateBulletins,
  evaluateMessageQuality,
  resolveContradictions,
  validatePublicWarningAuthenticity
} from "../server/core/dataQualityEngine.js";
import { parseAlertsInUaSitrep, parseEnglishAirForceDirection } from "../server/sources/alertsSitrepParser.js";
import { parseAlertsInUaSitrepOblasts } from "../server/sources/alertsInUa.js";
import { getTargetDisplayMeta } from "../client/lib/targetSpecs.js";
import {
  decodeBinaryTracks,
  encodeBinaryDelta,
  encodeBinarySnapshot,
  UNKNOWN_HEADING_SENTINEL
} from "../common/binaryCodec.js";
import type { CompactTrackPacket } from "../server/domain/types.js";
import { ResilientPollerManager } from "../server/core/resilientPoller.js";
import {
  PrivateIntelConnector,
  verifyPrivateIntelSignature
} from "../server/sources/privateIntelConnector.js";
import { classifyAirThreatSector, resetSectorPosteriorMemory } from "../server/core/realDataClassifier.js";

describe("Data Quality Engine — Mathematical Scoring, Dedup & Contradiction Resolution", () => {
  it("computes orthogonal R, F, C, P and composite Q honestly (missing fields lower completeness)", () => {
    const now = Date.now();
    const sparse = evaluateMessageQuality({
      channel: "web:NV.ua",
      text: "Тривога",
      publishedAt: now - 35 * 60_000,
      now,
      hasExplicitClass: false,
      hasExplicitDirection: false
    });
    const rich = evaluateMessageQuality({
      channel: "gov:Укрінформ",
      corroboratingChannels: ["gov:Суспільне", "web:РБК-Україна"],
      text: "ПС ЗСУ: група ударних БпЛА курсом на Київ зі сходу",
      publishedAt: now - 2 * 60_000,
      now,
      lat: 50.45,
      lon: 30.52,
      hasExplicitClass: true,
      hasExplicitDirection: true
    });

    expect(rich.reliability).toBeGreaterThan(sparse.reliability);
    expect(rich.freshness).toBeGreaterThan(sparse.freshness);
    expect(rich.completeness).toBeGreaterThan(sparse.completeness);
    expect(rich.provenance).toBeGreaterThan(sparse.provenance);
    expect(rich.qualityScore).toBeGreaterThan(sparse.qualityScore);
    // 3 news agencies all quoting "ПС ЗСУ" collapse into 1 primary origin lineage (no repost inflation -> corroborated_bulletin)
    expect(rich.factStatus).toBe("corroborated_bulletin");
    expect(sparse.factStatus).toBe("unconfirmed_alert");

    const multiOrigin = evaluateMessageQuality({
      channel: "gov:Укрінформ",
      corroboratingChannels: ["gov:Суспільне", "sdr:receiver-1"],
      text: "Група ударних БпЛА курсом на Київ зі сходу",
      publishedAt: now - 2 * 60_000,
      now,
      lat: 50.45,
      lon: 30.52,
      hasExplicitClass: true,
      hasExplicitDirection: true
    });
    expect(multiOrigin.factStatus).toBe("confirmed_fact");

    // Noisy-OR strictly increases with distinct independent sources but never hits 1.0
    const r1 = computeNoisyOrReliability(["web:NV.ua"]).reliability;
    const r3 = computeNoisyOrReliability(["web:NV.ua", "gov:Укрінформ", "gov:Суспільне"]).reliability;
    expect(r3).toBeGreaterThan(r1);
    expect(r3).toBeLessThan(1.0);
  });

  it("deduplicates near-identical bulletins and suppresses stale threats contradicted by official all-clear", () => {
    const now = Date.now();
    const raw = [
      {
        channel: "gov:Укрінформ",
        text: "Ударні БпЛА курсом на Бровари з північного сходу",
        publishedAt: now - 8 * 60_000,
        lat: 50.51,
        lon: 30.79,
        targetType: "uav" as const
      },
      {
        channel: "web:РБК-Україна",
        text: "Ударні БпЛА курсом на Бровари з північного сходу України",
        publishedAt: now - 7 * 60_000,
        lat: 50.52,
        lon: 30.80,
        targetType: "uav" as const
      },
      {
        channel: "gov:Суспільне",
        text: "Офіційний відбій повітряної тривоги в районі Харкова",
        publishedAt: now - 1 * 60_000,
        lat: 49.99,
        lon: 36.23,
        targetType: "uav" as const,
        isAllClear: true
      },
      {
        channel: "web:LIGA.net",
        text: "БпЛА рухаються в напрямку Харкова",
        publishedAt: now - 12 * 60_000,
        lat: 49.98,
        lon: 36.22,
        targetType: "uav" as const
      }
    ];

    const deduped = deduplicateBulletins(raw, now);
    // The two Brovary duplicates collapse into 1 corroborated entry with 2 channels
    const brovary = deduped.filter((d) => d.text.includes("Бровари"));
    expect(brovary).toHaveLength(1);
    expect(brovary[0].corroboratingChannels.length).toBe(2);

    // Kharkiv older threat is suppressed by newer all-clear
    const resolved = resolveContradictions(deduped);
    expect(resolved.suppressedByAllClear).toBe(1);
    expect(resolved.resolved.some((r) => r.text.includes("Харкова"))).toBe(false);
    expect(resolved.resolved.some((r) => r.text.includes("Бровари"))).toBe(true);
  });

  it("detects cross-class contradictions, computes Shannon entropy, and never promotes unconfirmed siren to claimed drone class", () => {
    resetSectorPosteriorMemory();
    const now = Date.now();
    const uncorroborated = classifyAirThreatSector({
      sectorKey: "test-unconfirmed-izium",
      place: { name: "Izium", nameUk: "Ізюм", lat: 49.21, lon: 37.25, oblast: "Kharkiv" },
      regionName: "Ізюмський район",
      regionType: "District",
      alertType: "AIR",
      freshestTs: now - 4 * 60_000,
      now,
      frontlineDistKm: 55,
      inwardHeadingDeg: 275,
      waveHeadingDeg: 270,
      waveImpliedSpeedMs: 48,
      upstreamCity: "Куп'янськ",
      isBlanketNationwideSiren: false,
      recentBulletins: [],
      thermalHotspots: []
    });

    // Factual type MUST stay unknown / unconfirmed (never substitute wave hypothesis as confirmed fact!)
    expect(uncorroborated.trackType).toBe("unknown");
    expect(uncorroborated.modelName).toContain("тип не підтверджено");
    expect(uncorroborated.quality.factStatus).toBe("unconfirmed_alert");

    // Cross-class conflict (missile vs uav) triggers Shannon disagreement entropy penalty
    const conflicting = deduplicateBulletins(
      [
        {
          channel: "gov:Укрінформ",
          text: "Швидкісна ракета курсом на Дніпро",
          publishedAt: now - 3 * 60_000,
          lat: 48.46,
          lon: 35.05,
          targetType: "munition"
        },
        {
          channel: "web:NV.ua",
          text: "Ударні БпЛА фіксують поблизу Дніпра",
          publishedAt: now - 2 * 60_000,
          lat: 48.47,
          lon: 35.04,
          targetType: "uav"
        }
      ],
      now
    );
    const conflictResult = resolveContradictions(conflicting);
    expect(conflictResult.classConflictsResolved).toBe(1);
    expect(conflictResult.resolved[0].quality.contradictionEntropy).toBeGreaterThan(0.5);
  });
});

describe("ResilientPollerManager — Fault Isolation, Circuit Breaker & Auto-Recovery", () => {
  it("isolates failing sources, trips circuit OPEN after threshold, and recovers back to CLOSED on success", async () => {
    const manager = new ResilientPollerManager();
    let shouldFail = true;
    let healthyRuns = 0;

    manager.start({
      name: "failing-src",
      intervalMs: 60_000,
      initialDelayMs: 60_000,
      maxRetries: 0,
      failureThreshold: 2,
      openCooldownMs: 500,
      task: async () => {
        if (shouldFail) throw new Error("upstream 503");
      }
    });

    manager.start({
      name: "healthy-src",
      intervalMs: 60_000,
      initialDelayMs: 60_000,
      maxRetries: 0,
      task: async () => {
        healthyRuns += 1;
      }
    });

    await manager.triggerNow("failing-src");
    await manager.triggerNow("healthy-src");
    expect(healthyRuns).toBe(1);
    expect(manager.getDiagnostics()["failing-src"].state).toBe("CLOSED");

    await manager.triggerNow("failing-src");
    expect(manager.getDiagnostics()["failing-src"].state).toBe("OPEN");
    expect(manager.getOpenCircuitNames()).toContain("failing-src");

    // Recovery probe transitions OPEN -> HALF_OPEN -> CLOSED
    shouldFail = false;
    await manager.triggerNow("failing-src");
    expect(manager.getDiagnostics()["failing-src"].state).toBe("CLOSED");
    expect(manager.getDiagnostics()["failing-src"].totalSuccesses).toBe(1);

    manager.stopAll();
  });
});

describe("PrivateIntelConnector — Honest Unconfigured State, Auth Signature & Parallel Push Ingestion", () => {
  it("reports unconfigured cleanly when no private feeds exist and verifies HMAC-SHA256 signatures", () => {
    const connector = new PrivateIntelConnector("");
    expect(connector.isConfigured()).toBe(false);
    expect(connector.hasPullFeeds()).toBe(false);

    const body = JSON.stringify({ records: [{ id: "r1", lat: 50.45, lon: 30.52 }] });
    const secret = "test-hmac-secret-key";
    const goodSig = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
    expect(verifyPrivateIntelSignature(body, goodSig, secret)).toBe(true);
    expect(verifyPrivateIntelSignature(body, "sha256=badhex", secret)).toBe(false);
  });

  it("ingests valid Ukraine private sensor push records and rejects out-of-Ukraine / synthetic records", () => {
    const connector = new PrivateIntelConnector("");
    const now = Date.now();
    const accepted = connector.ingestPushBatch(
      [
        {
          id: "rad-01",
          sourceId: "partner-radar",
          classification: "uav",
          model: "Малорозмірний БпЛА (РЛС)",
          callsign: "RLS-NORTH",
          lat: 50.55,
          lon: 30.65,
          altitudeM: 420,
          speedMs: 46,
          headingDeg: 245,
          uncertaintyRadiusM: 120,
          observedAt: now - 3000,
          sensorFamily: "radar",
          details: "Підтверджений первинний радіолокаційний контакт"
        },
        {
          id: "outside-ua",
          lat: 48.85,
          lon: 2.35, // Paris -> must be rejected
          observedAt: now
        }
      ],
      "partner-radar",
      now
    );

    expect(accepted).toHaveLength(1);
    expect(accepted[0].source_id).toBe("private:partner-radar");
    expect(accepted[0].altitude).toBe(420);
    expect(accepted[0].evidence).toContain("private_authenticated_intel");
    expect(connector.isConfigured()).toBe(true);
  });
});

describe("Syndication De-Inflation, 5-Axis Warning Authenticity, Corridor Continuity & Unknown-Heading Codec", () => {
  it("prevents copy/repost reliability inflation when multiple media outlets syndicate the same primary Air Force post", () => {
    const now = Date.now();
    const singlePrimary = evaluateMessageQuality({
      channel: "gov:Повітряні сили ЗСУ",
      text: "ПС ЗСУ: ударний БпЛА курсом на Полтаву з півночі",
      publishedAt: now - 3 * 60_000,
      now,
      lat: 49.59,
      lon: 34.55,
      hasExplicitClass: true,
      hasExplicitDirection: true
    });

    const fiveMediaCopies = evaluateMessageQuality({
      channel: "web:УНІАН",
      corroboratingChannels: ["web:ТСН", "web:РБК-Україна", "web:NV.ua", "web:24 Канал"],
      corroboratingTexts: [
        "Повітряні сили ЗСУ повідомили про ударний БпЛА курсом на Полтаву з півночі",
        "У Повітряних силах повідомили: ударний БпЛА курсом на Полтаву з півночі",
        "ПС ЗСУ повідомили про ударний БпЛА курсом на Полтаву з півночі України"
      ],
      text: "Повітряні сили ЗСУ повідомили про ударний БпЛА курсом на Полтаву з півночі",
      publishedAt: now - 3 * 60_000,
      now,
      lat: 49.59,
      lon: 34.55,
      hasExplicitClass: true,
      hasExplicitDirection: true
    });

    // 5 copies quoting the same primary Air Force bulletin have ONLY 1 independent origin and do NOT outrank or inflate above primary!
    expect(fiveMediaCopies.independentOriginsCount).toBe(1);
    expect(fiveMediaCopies.isSyndicatedCopy).toBe(true);
    expect(fiveMediaCopies.reliability).toBeLessThanOrEqual(singlePrimary.reliability);
  });

  it("enforces mandatory 5-axis public warning authenticity (rejects synthetic, Telegram, OPSEC, future-skew, stale, and aftermath)", () => {
    const now = Date.now();
    expect(
      validatePublicWarningAuthenticity({
        channel: "gov:Повітряні сили ЗСУ",
        text: "simulation drill Shahed",
        publishedAt: now - 60_000,
        now,
        hasExplicitClass: true,
        isSynthetic: true
      }).valid
    ).toBe(false);

    expect(
      validatePublicWarningAuthenticity({
        channel: "@some_tg_channel",
        text: "БпЛА курсом на Суми",
        publishedAt: now - 60_000,
        now,
        hasExplicitClass: true
      }).rejectedReason
    ).toBe("telegram_scraping_disallowed");

    expect(
      validatePublicWarningAuthenticity({
        channel: "web:Новини",
        text: "Позиції ППО та військовий радар біля міста",
        publishedAt: now - 60_000,
        now,
        hasExplicitClass: true
      }).rejectedReason
    ).toBe("protected_defense_infrastructure");

    expect(
      validatePublicWarningAuthenticity({
        channel: "gov:Повітряні сили ЗСУ",
        text: "БпЛА курсом на Чернігів",
        publishedAt: now + 10 * 60_000,
        now,
        hasExplicitClass: true
      }).rejectedReason
    ).toBe("future_timestamp_anomaly");

    const validAirForce = validatePublicWarningAuthenticity({
      channel: "gov:Повітряні сили ЗСУ / alerts.in.ua",
      text: "A jet-powered drone passed Dymer heading toward Kyiv",
      publishedAt: now - 4 * 60_000,
      now,
      lat: 50.78,
      lon: 30.30,
      targetType: "uav",
      hasExplicitClass: true,
      hasExplicitDirection: true
    });
    expect(validAirForce.valid).toBe(true);
  });

  it("links consecutive sightings (Yahotyn -> Pereiaslav) into a verified corridor trail and supersedes upstream ghost", () => {
    const t0 = Date.parse("2026-12-06T16:29:00Z");
    const t1 = Date.parse("2026-12-06T16:50:00Z");
    const corridor = correlateCorridorSequence([
      {
        id: "sitrep-yahotyn",
        publishedAt: t0,
        lat: 50.257,
        lon: 31.764,
        trackType: "uav",
        isJet: false,
        heading: 215
      },
      {
        id: "sitrep-pereiaslav",
        publishedAt: t1,
        lat: 50.073,
        lon: 31.445,
        trackType: "uav",
        isJet: false,
        heading: undefined
      }
    ]);

    expect(corridor.supersededIds.has("sitrep-yahotyn")).toBe(true);
    expect(corridor.supersededIds.has("sitrep-pereiaslav")).toBe(false);
    const trail = corridor.trailById.get("sitrep-pereiaslav");
    expect(trail).toBeDefined();
    expect(trail?.length).toBe(2);
    const derivedHeading = corridor.derivedHeadingById.get("sitrep-pereiaslav");
    expect(derivedHeading).toBeGreaterThan(210);
    expect(derivedHeading).toBeLessThan(245);
  });

  it("suppresses origin+destination clone on 'passed Dymer heading toward Kyiv', guards multi-destination Zlatopil, and flags generic sirens", () => {
    const now = Date.parse("2026-12-06T16:57:00Z");
    const sampleSitrep = [
      "## 4. THREAT ACTIVITY",
      "### Active local threats",
      "- **18:45** (+02:00) over Dymer (Vyshhorodskyi district, Kyiv oblast) (1 tracked) — 🛵 A jet-powered drone passed Dymer heading toward Kyiv.",
      "- **18:45** (+02:00) over m. Kyiv (1 tracked) — 🛵 A jet-powered drone passed Dymer heading toward Kyiv.",
      "- **18:49** (+02:00) over Zlatopil (Lozivskyi district, Kharkiv oblast) (1 tracked) — 🛵 Kharkiv region: Strike drones toward Balakliia and toward Zlatopil.",
      "- **18:52** (+02:00) over Chorne more — 🛵 A UAV in the Black Sea heading toward Pivdenne from the sea.",
      "- **18:30** (+02:00) over Ovruch (Korostenskyi district, Zhytomyr oblast) — 🛵 The threat of using UAVs.",
      "## 6. LAST THREAT MESSAGES"
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(sampleSitrep, now);
    const dymer = parsed.activeThreats.find((t) => t.place.nameUk === "Димер");
    const kyivClone = parsed.activeThreats.find((t) => t.place.nameUk === "Київ");
    expect(dymer).toBeDefined();
    expect(dymer?.isTrackedTarget).toBe(true);
    expect(dymer?.destinationPlace?.nameUk).toBe("Київ");
    expect(dymer?.heading).toBeGreaterThan(145);
    expect(dymer?.heading).toBeLessThan(170);
    // Destination-only duplicate row on Kyiv MUST be suppressed!
    expect(kyivClone).toBeUndefined();

    // Multi-destination note on Zlatopil must NOT invent a backward Eastbound 80° bearing to Balakliia!
    const zlatopil = parsed.activeThreats.find((t) => t.place.nameUk === "Златопіль");
    expect(zlatopil).toBeDefined();
    expect(zlatopil?.isTrackedTarget).toBe(true);
    expect(zlatopil?.heading).toBeUndefined();

    // Sea approach resolves to coastal Pivdenne with 0° Northbound heading!
    const pivdenne = parsed.activeThreats.find((t) => t.place.nameUk === "Південне");
    expect(pivdenne).toBeDefined();
    expect(pivdenne?.isTrackedTarget).toBe(true);
    expect(pivdenne?.heading).toBe(0);

    // Boilerplate district UAV siren without (N tracked) is marked isTrackedTarget = false!
    const ovruch = parsed.activeThreats.find((t) => t.place.nameUk === "Овруч");
    expect(ovruch).toBeDefined();
    expect(ovruch?.isTrackedTarget).toBe(false);

    // Exact live 19:23 format: bold header + Kharkivskyi raion mis-geocoding disambiguated to Balakliia without overwriting Kharkiv 180°!
    const liveKharkivSnap = [
      "## 4. THREAT ACTIVITY",
      "- **19:23 — attack drones** over m. Marhanets (м. Марганець) — 🛵 The threat of using UAVs",
      "- **19:23 — attack drones (1 tracked)** over Kharkiv (Харків) — UAVs are approaching Kharkiv from the north",
      "- **19:22 — attack drones (1 tracked)** over Kharkivskyi raion (Харківський район) — 🏍 Kharkiv region: jet-powered drones towards Balakliia, Izyum from the east",
      "## 6. LAST THREAT MESSAGES"
    ].join("\n");
    const parsedKh = parseAlertsInUaSitrep(liveKharkivSnap, now);
    const marhanets = parsedKh.activeThreats.find((t) => t.place.nameUk === "Марганець");
    expect(marhanets?.isTrackedTarget).toBe(false);
    const kharkiv = parsedKh.activeThreats.find((t) => t.place.nameUk === "Харків");
    expect(kharkiv?.isTrackedTarget).toBe(true);
    expect(kharkiv?.heading).toBe(180);
    const balakliia = parsedKh.activeThreats.find((t) => t.place.nameUk === "Балаклія");
    expect(balakliia?.isTrackedTarget).toBe(true);
    expect(balakliia?.modelUk).toContain("Реактивний");
    expect(balakliia?.heading).toBe(270);
  });

  it("binary codec preserves BOTH unknown heading (-1 / 0xFFFF) and true due-North heading (0.0°)", () => {
    const now = Date.now();
    const packets: CompactTrackPacket[] = [
      ["osint-sitrep-zlatopil", "uav", 49.38, 36.22, UNKNOWN_HEADING_SENTINEL, 0, now, 0.88, 3800, "high", 0, "БпЛА · Златопіль", "ПС ЗСУ"],
      ["osint-sitrep-pivdenne", "uav", 46.62, 31.10, 0, 0, now, 0.88, 3800, "high", 0, "БпЛА · Південне", "ПС ЗСУ"]
    ];
    const snapBuf = encodeBinarySnapshot(packets, 1, now);
    const decodedSnap = decodeBinaryTracks(snapBuf);
    expect(decodedSnap.tracks[0][4]).toBe(-1);
    expect(decodedSnap.tracks[1][4]).toBe(0);

    const prevMap = new Map<string, CompactTrackPacket>(packets.map((p) => [p[0], p]));
    const updated: CompactTrackPacket[] = [
      ["osint-sitrep-zlatopil", "uav", 49.38, 36.22, 265.5, 0, now + 1000, 0.9, 3800, "high", 0, "БпЛА · Златопіль", "ПС ЗСУ"],
      ["osint-sitrep-pivdenne", "uav", 46.62, 31.10, UNKNOWN_HEADING_SENTINEL, 0, now + 1000, 0.9, 3800, "high", 0, "БпЛА · Південне", "ПС ЗСУ"]
    ];
    const deltaBuf = encodeBinaryDelta(updated, [], 2, now + 1000, prevMap);
    const decodedDelta = decodeBinaryTracks(deltaBuf, prevMap);
    expect(decodedDelta.tracks[0][4]).toBeCloseTo(265.5, 1);
    expect(decodedDelta.tracks[1][4]).toBe(-1);
  });

  it("resolves subregion corridors ('from the north of Chernihiv to the north of Kyiv'), urban §6 waypoint chains, and real-time corridor kinematics", () => {
    // 1. "north of <Region>" is a geographic subregion, NEVER cardinal 180° South or 0° North!
    const chernihivToKyiv = parseEnglishAirForceDirection(
      "Jet-powered drone from the north of Chernihiv region to the north of Kyiv region"
    );
    expect(chernihivToKyiv).toBeGreaterThan(195);
    expect(chernihivToKyiv).toBeLessThan(265);

    const bryanskToChernihiv = parseEnglishAirForceDirection(
      "Jet-powered drones from Bryansk region, Russia, to the north of Chernihiv region"
    );
    expect(bryanskToChernihiv).toBeGreaterThan(195);
    expect(bryanskToChernihiv).toBeLessThan(255);

    // 2. Minute-by-minute §6 urban waypoint chain across Kyiv + Zaporizhzhia oblast-approach rescue + KAB border guard
    const now = Date.parse("2026-12-06T17:56:00Z"); // 19:56 Kyiv
    const liveMd = [
      "## 4. THREAT ACTIVITY",
      "- **19:55 — missiles in flight** over Dniprovskyi raion (Дніпровський район) — | 💣guided aerial bombs (KAB) to Donetsk region",
      "",
      "Heading toward the eastern Dnipropetrovsk region",
      "- **19:53 — attack drones (1 tracked)** over Zaporizka oblast (Запорізька область) — A jet drone is approaching Zaporizhzhia from the south",
      "## 6. LAST THREAT MESSAGES",
      "- **19:49** — Повітряні сили ЗСУ, official: Darnytskyi Bridge Poznyaky",
      "- **19:49** — Повітряні сили ЗСУ, official: Podil Darnytskyi Bridge",
      "- **19:48** — Повітряні сили ЗСУ, official: Pochaina Podil",
      "- **19:48** — Повітряні сили ЗСУ, official: Vynohradar Pochaina",
      "- **19:47** — Повітряні сили ЗСУ, official: Jet-powered drone to Kyiv from the north Vynohradar"
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(liveMd, now);
    // Zaporizhzhia approach rescued from over-oblast row with 0° Northbound vector
    const zp = parsed.activeThreats.find((t) => t.place.nameUk === "Запоріжжя");
    expect(zp).toBeDefined();
    expect(zp?.heading).toBe(0);
    expect(zp?.modelUk).toBe("Реактивний БпЛА");

    // Frontline KABs anchored at Mezhova (eastern Dnipropetrovsk border) as bomb, NEVER Cruise Missile on Dnipro city!
    const mezhova = parsed.activeThreats.find((t) => t.place.nameUk === "Межова");
    expect(mezhova?.trackType).toBe("bomb");
    expect(parsed.activeThreats.find((t) => t.place.nameUk === "Дніпро")).toBeUndefined();

    // §6 urban chain resolves Poznyaky with SE bearing (Darnytskyi Bridge -> Poznyaky) and Реактивний БпЛА class!
    const poznyaky = parsed.airForceMessages.find((m) => m.place.nameUk.startsWith("Позняки"));
    expect(poznyaky).toBeDefined();
    expect(poznyaky?.modelUk).toBe("Реактивний БпЛА");
    expect(poznyaky?.heading).toBeGreaterThan(105);
    expect(poznyaky?.heading).toBeLessThan(145);

    // 3. Corridor kinematics advances target smoothly along course without overshooting destination
    const kin = computeCorridorKinematics({
      anchorLat: 47.943,
      anchorLon: 35.432,
      publishedAt: now - 120_000, // 2 min ago at Vilniansk
      now,
      headingDeg: 242,
      trackType: "uav",
      isJet: true,
      destLat: 47.839,
      destLon: 35.140 // Zaporizhzhia (~24.6 km)
    });
    expect(kin.liveSpeedMs).toBeGreaterThan(45);
    expect(kin.lat).toBeLessThan(47.943);
    expect(kin.lon).toBeLessThan(35.432);
    expect(kin.lon).toBeGreaterThan(35.140); // Never overshoots Zaporizhzhia!

    // 4. Inbound city approach ("heading toward Pryluky", "Kharkiv: jet-powered drones heading toward the city")
    // starts upstream and maintains non-zero velocity throughout its active lifetime (never freezes at 0 m/s!)
    const inboundKinT0 = computeCorridorKinematics({
      anchorLat: 50.591,
      anchorLon: 32.387, // Pryluky
      publishedAt: now - 30_000,
      now,
      headingDeg: 205, // SSW approach
      trackType: "uav",
      isJet: true,
      isInboundApproach: true
    });
    expect(inboundKinT0.lat).toBeGreaterThan(50.591); // Upstream NNE of Pryluky, flying SSW into Pryluky!
    expect(inboundKinT0.liveSpeedMs).toBeGreaterThanOrEqual(22);

    const inboundKinT14m = computeCorridorKinematics({
      anchorLat: 50.591,
      anchorLon: 32.387,
      publishedAt: now - 14 * 60_000,
      now,
      headingDeg: 205,
      trackType: "uav",
      isJet: true,
      isInboundApproach: true
    });
    const inboundKinT14mPlus10s = computeCorridorKinematics({
      anchorLat: 50.591,
      anchorLon: 32.387,
      publishedAt: now - 14 * 60_000,
      now: now + 10_000,
      headingDeg: 205,
      trackType: "uav",
      isJet: true,
      isInboundApproach: true
    });
    // Exact analytical derivative match: 10s tick velocity equals real 10s displacement (zero backwards rubber-banding!)
    expect(inboundKinT14m.liveSpeedMs).toBeGreaterThan(0);
    const actualStepM = Math.hypot(
      (inboundKinT14mPlus10s.lat - inboundKinT14m.lat) * 111_139,
      (inboundKinT14mPlus10s.lon - inboundKinT14m.lon) * 111_139 * Math.cos((50.591 * Math.PI) / 180)
    );
    expect(Math.abs(actualStepM - inboundKinT14m.liveSpeedMs * 10)).toBeLessThan(60);

    const khCityMd = [
      "## 4. THREAT ACTIVITY",
      "- **12:22 — attack drones (2 tracked)** over Kharkivska oblast (Харківська область) — 🏍  Kharkiv: jet-powered drones heading toward the city",
      "## 6. LAST THREAT MESSAGES"
    ].join("\n");
    const parsedKhCity = parseAlertsInUaSitrep(khCityMd, now);
    const khTarget = parsedKhCity.activeThreats.find((t) => t.place.nameUk === "Харків");
    expect(khTarget).toBeDefined();
    expect(khTarget?.isTrackedTarget).toBe(true);
    expect(khTarget?.isInboundApproach).toBe(true);
  });

  it("rejects aftermath & boilerplate sirens while disambiguating Vinnytsia Trostianets/Bershad and linking Balta->Bershad rural jet-UAV corridor", () => {
    const now = new Date("2026-12-07T19:56:00+02:00").getTime();
    const sitrepMd = [
      "## 4. THREAT ACTIVITY",
      "- **20:03 — attack drones (1 tracked)** over Mykolaivska oblast (Миколаївська область) — 🏍  Jet-powered drone in Mykolaiv region in the area of Kryve Ozero heading toward Kirovohrad region",
      "- **20:03 — attack drones (1 tracked)** over Kryve Ozero (Криве Озеро) — 🏍  Jet-powered drone in Mykolaiv region in the area of Kryve Ozero heading toward Kirovohrad region",
      "- **19:53 — guided aerial bombs** over Zaporizkyi raion (Запорізький район, Запорізька область) — 💣  The threat of using guided aerial bombs in the Zaporizhia region",
      "- **19:40 — attack drones (1 tracked)** over Bershad (Бершадь, Вінницька область) — 🏍  Vinnytsia region: A jet-powered drone heading toward Trostianets/Bershad",
      "- **19:28 — attack drones (1 tracked)** over Balta (Балта, Одеська область) — 🏍  Odesa region: Jet-powered drone heading toward Balta",
      "## 6. LAST THREAT MESSAGES",
      "- **20:03** — Повітряні сили ЗСУ: Jet-powered drone in Mykolaiv region in the area of Kryve Ozero heading toward Kirovohrad region",
      "- **19:56** — Повітряні сили ЗСУ: Bombers are heading towards Dnipropetrovsk region.",
      "- **19:42** · Повітряні сили ЗСУ: Bombs have been dropped in the Kharkiv region.",
      "- **19:40** · Повітряні сили ЗСУ: Vinnytsia region: A jet-powered drone heading toward Trostianets/Bershad."
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(sitrepMd, now);

    // 1. Aftermath & bomber advisories NEVER spawn fake UAVs on Kharkiv or Dnipro, and Kryve Ozero NEVER teleports 140 km south to Mykolaiv city!
    expect(parsed.airForceMessages.find((m) => m.place.nameUk === "Харків")).toBeUndefined();
    expect(parsed.airForceMessages.find((m) => m.place.nameUk === "Дніпро")).toBeUndefined();
    expect(parsed.airForceMessages.find((m) => m.place.nameUk === "Миколаїв")).toBeUndefined();
    expect(parsed.activeThreats.find((t) => t.place.nameUk === "Миколаїв")).toBeUndefined();

    const kryveOzero = parsed.activeThreats.find((t) => t.place.nameUk === "Криве Озеро");
    expect(kryveOzero?.isTrackedTarget).toBe(true);
    expect(kryveOzero?.modelUk).toBe("Реактивний БпЛА");
    expect(kryveOzero?.heading).toBeGreaterThan(45);
    expect(kryveOzero?.heading).toBeLessThan(80); // ~63° ENE toward Kirovohrad region

    // 2. Boilerplate KAB threat siren (without "(N tracked)") stays isTrackedTarget === false
    const zpSiren = parsed.activeThreats.find((t) => t.rawText.includes("Zaporizkyi raion"));
    expect(zpSiren?.isTrackedTarget).toBe(false);

    // 3. Vinnytsia Trostianets/Bershad resolves in Vinnytsia oblast (lat < 49.0), NEVER Sumy Trostianets (lat ~ 50.48)!
    const vnThreat = parsed.activeThreats.find((t) => t.rawText.includes("Trostianets/Bershad"));
    expect(vnThreat?.isTrackedTarget).toBe(true);
    expect(vnThreat?.place.lat).toBeLessThan(49.0);
    expect(vnThreat?.modelUk).toBe("Реактивний БпЛА");

    const vnMsg = parsed.airForceMessages.find((m) => m.rawText.includes("Trostianets/Bershad"));
    expect(vnMsg?.place.lat).toBeLessThan(49.0);

    // 4. Rural corridor sequence links Balta (19:28) -> Bershad (19:40) (~48 km NNW) and supersedes Balta
    const corridor = correlateCorridorSequence([
      {
        id: "balta-1928",
        lat: 47.94,
        lon: 29.622,
        publishedAt: now - 28 * 60_000,
        trackType: "uav",
        isJet: true
      },
      {
        id: "bershad-1940",
        lat: 48.372,
        lon: 29.532,
        publishedAt: now - 16 * 60_000,
        trackType: "uav",
        isJet: true
      }
    ]);
    expect(corridor.supersededIds.has("balta-1928")).toBe(true);
    expect(corridor.supersededIds.has("bershad-1940")).toBe(false);
    expect(corridor.derivedHeadingById.get("bershad-1940")).toBeGreaterThan(335); // ~351° NNW from Balta to Bershad

    // 5. Coalesced KAB + Jet-UAV bullet on Zaporizhzhia preserves tracked Реактивний БпЛА (never overwritten as short-lived bomb),
    // Krasyatychi transliteration resolves cleanly, and inbound city approach converges INTO Mykolaiv without overshooting north past city!
    const nightMd = [
      "## 4. THREAT ACTIVITY",
      "- **21:56 — attack drones (1 tracked)** over Krasiatychi (Красятичі) — 🏍 Kyiv region: a jet-powered drone (jet UAV) at Krasyatychi",
      "- **21:38 — attack drones (1 tracked)** over Zaporizka oblast (Запорізька область) — 💣 guided aerial bombs on Zaporizhzhia",
      "🏍 Zaporizhzhia: jet-powered drone heading toward the city from the south",
      "## 6. LAST THREAT MESSAGES"
    ].join("\n");
    const nightNow = new Date("2026-12-07T21:56:30+02:00").getTime();
    const parsedNight = parseAlertsInUaSitrep(nightMd, nightNow);
    const zpJet = parsedNight.activeThreats.find((t) => t.place.nameUk === "Запоріжжя");
    expect(zpJet?.isTrackedTarget).toBe(true);
    expect(zpJet?.trackType).toBe("uav");
    expect(zpJet?.modelUk).toBe("Реактивний БпЛА");
    expect(zpJet?.heading).toBe(0);

    const kras = parsedNight.activeThreats.find((t) => t.place.nameUk === "Красятичі");
    expect(kras?.isTrackedTarget).toBe(true);
    expect(kras?.modelUk).toBe("Реактивний БпЛА");

    const mykolaivInbound21m = computeCorridorKinematics({
      anchorLat: 46.975,
      anchorLon: 31.9946,
      publishedAt: nightNow - 21 * 60_000,
      now: nightNow,
      headingDeg: 0, // From the south
      trackType: "uav",
      isJet: true,
      isInboundApproach: true
    });
    expect(mykolaivInbound21m.lat).toBeLessThanOrEqual(46.975); // Approaches from south into Mykolaiv, NEVER overshoots 8 km north!
  });

  it("keeps a missile and a jet UAV at the same city as separate targets and anchors raion-level contacts at the raion", () => {
    const md = [
      "## 4. THREAT ACTIVITY",
      "- **23:35 — missiles in flight (2 tracked)** over Nizhynskyi raion (Ніжинський район) — ❗️ Launch of Kh-32 missiles heading toward Chernihiv region",
      "- **23:23 — attack drones (1 tracked)** over Chernihiv (Чернігів) — 🏍 A jet-powered drone (jet UAV) heading toward Chernihiv",
      "## 6. LAST THREAT MESSAGES"
    ].join("\n");
    const parsed = parseAlertsInUaSitrep(md, new Date("2026-12-10T23:36:00+02:00").getTime());
    const missile = parsed.activeThreats.find((t) => t.trackType === "munition");
    const drone = parsed.activeThreats.find((t) => t.trackType === "uav");
    expect(drone?.place.nameUk).toBe("Чернігів");
    expect(missile).toBeDefined();
    expect(missile?.place.nameUk).not.toBe("Чернігів"); // raion contact stays in Nizhyn raion, not teleported to the oblast capital
    expect(new Set(parsed.activeThreats.map((t) => t.id)).size).toBe(parsed.activeThreats.length);
  });

  it("extracts active Ukrainian oblasts from alerts.in.ua/llm §3 while excluding Russian cross-border territories and labels NASA FIRMS hotspots honestly", () => {
    const sitrepSec3 = [
      "## 3. CURRENT WARNING STATUS",
      "**Donetska oblast (Донецька область)** — air raid alert in effect since Dec 12, 21:45, ongoing for 16 h 15 min.",
      "**Zaporizka oblast (Запорізька область)** — air raid alert in effect since 13:10, ongoing for 50 min.",
      "**m. Kyiv (м. Київ)** — air raid alert in effect since 13:55, ongoing for 5 min.",
      "**Respublika Adyheia (Республіка Адигея)** — air raid alert in effect since 13:20.",
      "**Krasnodarskyi krai (Краснодарський край)** — air raid alert in effect since 13:20.",
      "## 4. THREAT ACTIVITY"
    ].join("\n");

    const regions = parseAlertsInUaSitrepOblasts(sitrepSec3, Date.now());
    const names = regions.map((r) => r.name);
    expect(names).toContain("Донецька область");
    expect(names).toContain("Запорізька область");
    expect(names).toContain("м. Київ");
    expect(names).not.toContain("Республіка Адигея");
    expect(names).not.toContain("Краснодарський край");

    const thermalMeta = getTargetDisplayMeta("thermal", "firms-viirs-123", "Теплова аномалія NASA FIRMS (VIIRS)", "NASA FIRMS VIIRS");
    expect(thermalMeta.dataCategoryBadge).toContain("NASA FIRMS");
    expect(thermalMeta.dataCategoryBadge).not.toContain("ADS-B");
  });

  it("recognizes Ukrainian inbound city approaches and keeps reconnaissance UAV activity truthfully unoriented without drift", () => {
    const now = new Date("2026-12-13T15:38:00+02:00").getTime();
    const md = [
      "## 4. THREAT ACTIVITY",
      "- **15:21 — attack drones (1 tracked)** over Kharkiv (Харків) — 🏍 Реактивний БпЛА на Харків",
      "- **15:26 — attack drones** over m. Kramatorsk (м. Краматорськ) — 🛸 Activity of reconnaissance UAVs",
      "## 6. LAST THREAT MESSAGES",
      "- **15:37** — Повітряні сили ЗСУ: Запоріжжя: реактивні БпЛА в напрямку міста"
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(md, now);
    const kh = parsed.activeThreats.find((t) => t.place.nameUk === "Харків");
    expect(kh).toBeDefined();
    expect(kh?.modelUk).toBe("Реактивний БпЛА");
    expect(kh?.isInboundApproach).toBe(true);

    const kram = parsed.activeThreats.find((t) => t.place.nameUk === "Краматорськ");
    expect(kram).toBeDefined();
    expect(kram?.modelUk).toBe("Розвідувальний БпЛА");
    expect(kram?.isInboundApproach).toBe(false);
    expect(kram?.heading).toBeUndefined();

    const zp = parsed.airForceMessages.find((m) => m.place.nameUk === "Запоріжжя");
    expect(zp).toBeDefined();
    expect(zp?.modelUk).toBe("Реактивний БпЛА");
    expect(zp?.isInboundApproach).toBe(true);

    // Real Black Sea coastal approach & corridor-linked Dnipro south inbound approach NEVER overshoot past target cities!
    const seaAndDniproMd = [
      "## 4. THREAT ACTIVITY",
      "- **15:38 — attack drones (1 tracked)** over Chorne more (Чорне море) — 🏍 Реактивний БпЛА з акваторії Чорного моря, курсом на Одесу/Чорноморськ",
      "## 6. LAST THREAT MESSAGES",
      "- **15:50** — Повітряні сили ЗСУ: Дніпро: реактивний БпЛА в напрямку міста з півдня"
    ].join("\n");
    const parsedLive2 = parseAlertsInUaSitrep(seaAndDniproMd, new Date("2026-12-13T16:00:00+02:00").getTime());
    const seaOdesa = parsedLive2.activeThreats.find((t) => t.place.nameUk === "Одеса");
    expect(seaOdesa).toBeDefined();
    expect(seaOdesa?.isInboundApproach).toBe(true);
    expect(seaOdesa?.heading).toBe(0);
    const seaKin = computeCorridorKinematics({
      anchorLat: seaOdesa!.place.lat,
      anchorLon: seaOdesa!.place.lon,
      publishedAt: new Date("2026-12-13T15:38:00+02:00").getTime(),
      now: new Date("2026-12-13T15:41:00+02:00").getTime(),
      headingDeg: seaOdesa!.heading,
      trackType: "uav",
      isJet: true,
      isInboundApproach: true
    });
    expect(seaKin.lat).toBeLessThan(seaOdesa!.place.lat); // Approaches Odesa from the Black Sea (south), NEVER overshoots inland!

    const dniproSouth = parsedLive2.airForceMessages.find((m) => m.place.nameUk === "Дніпро");
    expect(dniproSouth).toBeDefined();
    expect(dniproSouth?.isInboundApproach).toBe(true);
    expect(dniproSouth?.heading).toBe(0);
    const dniproKin10m = computeCorridorKinematics({
      anchorLat: dniproSouth!.place.lat,
      anchorLon: dniproSouth!.place.lon,
      publishedAt: new Date("2026-12-13T15:50:00+02:00").getTime(),
      now: new Date("2026-12-13T16:00:00+02:00").getTime(),
      headingDeg: dniproSouth!.heading,
      trackType: "uav",
      isJet: true,
      isInboundApproach: true
    });
    expect(dniproKin10m.lat).toBeLessThanOrEqual(dniproSouth!.place.lat); // Approaches Dnipro from south, NEVER overshoots 29 km north!
  });

  it("parses multi-city plural Air Force bulletins, oblast-summary direct city approaches, and rural corridor towns (Shyriaieve, Pobuzke, Sedniv)", () => {
    const md = [
      "## 4. THREAT ACTIVITY",
      "- **22:06 — attack drones (1 tracked)** over Zaporizka oblast (Запорізька область) — 🏍 A jet-powered drone heading toward Zaporizhzhia from the east",
      "- **03:48 — attack drones (1 tracked)** over Shyriaieve (Ширяєве) — 🏍 Одещина: реактивний БпЛА на Ширяєве",
      "## 6. LAST THREAT MESSAGES",
      "- **22:13** — Повітряні сили ЗСУ: Реактивні БпЛА над Дніпром та Запоріжжям.",
      "- **21:29** — Повітряні сили ЗСУ: Реактивний БпЛА на межі Кіровоградщини та Миколаївщини, курсом на Побузьке",
      "- **03:27** — Повітряні сили ЗСУ: Чернігівщина: реактивний БпЛА на Седнів"
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(md, new Date("2026-12-14T04:00:00+02:00").getTime());

    // 1. Oblast-summary direct approach for Zaporizhzhia is captured (heading 270° west from the east)
    const zp4 = parsed.activeThreats.find((t) => t.place.nameUk === "Запоріжжя");
    expect(zp4).toBeDefined();
    expect(zp4?.isTrackedTarget).toBe(true);
    expect(zp4?.isInboundApproach).toBe(true);
    expect(zp4?.heading).toBe(270);

    // 2. Rural corridor town Shyriaieve resolves accurately in Odesa oblast
    const shyr = parsed.activeThreats.find((t) => t.place.nameUk === "Ширяєве");
    expect(shyr).toBeDefined();
    expect(shyr?.isTrackedTarget).toBe(true);
    expect(shyr?.isInboundApproach).toBe(true);
    expect(shyr?.modelUk).toBe("Реактивний БпЛА");

    // 3. Multi-city plural §6 dispatch ("над Дніпром та Запоріжжям") emits BOTH Dnipro and Zaporizhzhia
    const multiCities = parsed.airForceMessages.filter((m) => m.rawText.includes("над Дніпром та Запоріжжям"));
    expect(multiCities.map((m) => m.place.nameUk).sort()).toEqual(["Дніпро", "Запоріжжя"]);

    // 4. Rural towns Pobuzke and Sedniv resolve without falling back or dropping
    expect(parsed.airForceMessages.find((m) => m.place.nameUk === "Побузьке")).toBeDefined();
    expect(parsed.airForceMessages.find((m) => m.place.nameUk === "Седнів")).toBeDefined();

    // 5. Ukrainian subregion corridor ("з півночі Київщини курсом на Житомирщину") computes WSW bearing (~240..265°),
    // NEVER false 180° South from matching "з півночі" out of context!
    const ukCorridorMd = [
      "## 4. THREAT ACTIVITY",
      "- **05:55 — attack drones (1 tracked)** over smt Ivankiv (смт Іванків) — 🏍 Реактивний БпЛА з півночі Київщини курсом на Житомирщину",
      "## 6. LAST THREAT MESSAGES",
      "- **05:17** — Повітряні сили ЗСУ: Черкащина: реактивні БпЛА повз Буки курсом на захід"
    ].join("\n");
    const parsedUk = parseAlertsInUaSitrep(ukCorridorMd, new Date("2026-12-14T06:00:00+02:00").getTime());
    const ivankiv = parsedUk.activeThreats.find((t) => t.place.nameUk === "Іванків");
    expect(ivankiv).toBeDefined();
    expect(ivankiv?.heading).toBeGreaterThanOrEqual(230);
    expect(ivankiv?.heading).toBeLessThanOrEqual(270);

    const buky = parsedUk.airForceMessages.find((m) => m.place.nameUk === "Буки");
    expect(buky).toBeDefined();
    expect(buky?.heading).toBe(270);
  });

  it("propagates outbound subregion corridors (Ivankiv -> Slovechne) without freezing, keeps direct city approaches inbound, and retains unindexed villages via subregion fallback", () => {
    const now = new Date("2026-12-14T06:20:00+02:00").getTime();
    const md = [
      "## 4. THREAT ACTIVITY",
      "- **05:55 — attack drones (1 tracked)** over smt Ivankiv (смт Іванків) — 🏍 Реактивний БпЛА з півночі Київщини курсом на Житомирщину",
      "- **06:17 — attack drones (1 tracked)** over s. Slovechne (с. Словечне) — 🏍 Реактивний БпЛА з півночі Житомирщини на Рівненщину",
      "- **06:18 — attack drones (1 tracked)** over s. MoshnyTest (с. МошниТест) — 🏍 Реактивний БпЛА з півночі Житомирщини на Рівненщину",
      "## 6. LAST THREAT MESSAGES",
      "- **05:50** — Повітряні сили ЗСУ: Дніпро: реактивний БпЛА на місто",
      "- **05:37** — Повітряні сили ЗСУ: Житомирщина: реактивний БпЛА на Бердичів"
    ].join("\n");

    const parsed = parseAlertsInUaSitrep(md, now);

    // 1. Ivankiv outbound corridor must set isInboundApproach=false & move WSW in real time
    const ivankiv = parsed.activeThreats.find((t) => t.place.nameUk === "Іванків");
    expect(ivankiv).toBeDefined();
    expect(ivankiv?.isInboundApproach).toBe(false);
    expect(ivankiv?.heading).toBeGreaterThanOrEqual(240);
    expect(ivankiv?.heading).toBeLessThanOrEqual(260);
    const ivankivKin = computeCorridorKinematics({
      anchorLat: ivankiv!.place.lat,
      anchorLon: ivankiv!.place.lon,
      publishedAt: ivankiv!.publishedAt,
      now: ivankiv!.publishedAt + 5 * 60_000,
      headingDeg: ivankiv!.heading,
      trackType: "uav",
      isJet: true,
      isInboundApproach: ivankiv!.isInboundApproach
    });
    expect(ivankivKin.lon).toBeLessThan(ivankiv!.place.lon - 0.1);
    expect(ivankivKin.liveSpeedMs).toBeGreaterThan(20);

    // 2. Slovechne resolves exact coordinates, outbound flag, and links with Ivankiv to supersede upstream ghost
    const slovechne = parsed.activeThreats.find((t) => t.place.nameUk === "Словечне");
    expect(slovechne).toBeDefined();
    expect(slovechne?.place.lat).toBeCloseTo(51.3779, 3);
    expect(slovechne?.place.lon).toBeCloseTo(28.3582, 3);
    expect(slovechne?.isInboundApproach).toBe(false);
    expect(slovechne?.isSubregionFallback).toBe(false);

    const corridor = correlateCorridorSequence([
      {
        id: ivankiv!.id,
        publishedAt: ivankiv!.publishedAt,
        lat: ivankiv!.place.lat,
        lon: ivankiv!.place.lon,
        trackType: ivankiv!.trackType,
        isJet: true,
        heading: ivankiv!.heading
      },
      {
        id: slovechne!.id,
        publishedAt: slovechne!.publishedAt,
        lat: slovechne!.place.lat,
        lon: slovechne!.place.lon,
        trackType: slovechne!.trackType,
        isJet: true,
        heading: slovechne!.heading
      }
    ]);
    expect(corridor.supersededIds.has(ivankiv!.id)).toBe(true);
    expect(corridor.trailById.get(slovechne!.id)?.length).toBe(2);

    // 3. Direct city approaches stay inbound (isInboundApproach=true)
    const dnipro = parsed.airForceMessages.find((m) => m.place.nameUk === "Дніпро");
    expect(dnipro?.isInboundApproach).toBe(true);
    const berdychiv = parsed.airForceMessages.find((m) => m.place.nameUk === "Бердичів");
    expect(berdychiv?.isInboundApproach).toBe(true);

    // 4. Unindexed (1 tracked) village triggers non-dropping subregion fallback and records unresolvedPlaces
    const unknownVillage = parsed.activeThreats.find((t) => t.place.nameUk === "МошниТест");
    expect(unknownVillage).toBeDefined();
    expect(unknownVillage?.isSubregionFallback).toBe(true);
    expect(parsed.unresolvedPlaces?.some((p) => p.nameEn === "MoshnyTest")).toBe(true);
  });
});
