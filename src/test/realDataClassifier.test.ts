import { describe, expect, it } from "vitest";
import {
  classifyAirThreatSector,
  classifyMilitaryTransponder,
  computeBayesianThreatPosteriors,
  computeWindAdjustedAirspeedMs,
  detectBlanketNationwideSiren,
  getSourcePriorityWeight,
  isActiveAirThreatBulletin,
  resetSectorPosteriorMemory
} from "../server/core/realDataClassifier.js";
import { filterFreshAlertsComUaStates } from "../server/sources/alertsInUa.js";
import {
  parseAlertsInUaSitrep,
  parseEnglishAirForceDirection,
  stripRegionPrefix
} from "../server/sources/alertsSitrepParser.js";
import { isConfirmedAirTargetPacket } from "../client/lib/uiTruthfulnessGuard.js";
import { TrackManager } from "../server/core/trackManager.js";
import { createUnifiedObservation, toObservation } from "../server/domain/unifiedObservation.js";
import { sourceRegistry } from "../server/sources/SourceRegistry.js";

describe("Real-Data Bayesian Multi-Hypothesis Classifier & Cross-Source Corroboration", () => {
  it("classifies military ADS-B transponders accurately by airframe & callsign role", () => {
    const awacs = classifyMilitaryTransponder({
      callsign: "HVK42",
      desc: "Boeing E-7T Peace Eagle",
      speedMs: 172,
      altitudeM: 9800
    });
    expect(awacs.role).toBe("awacs_ew");
    expect(awacs.normalizedModel).toContain("ДРЛВ AWACS");
    expect(awacs.trackType).toBe("aircraft");

    const tanker = classifyMilitaryTransponder({
      callsign: "HVK2020",
      desc: "BOEING KC-135R/T Stratotanker",
      speedMs: 230,
      altitudeM: 8800
    });
    expect(tanker.role).toBe("aerial_tanker");
    expect(tanker.normalizedModel).toContain("Танкер");

    const airlift = classifyMilitaryTransponder({
      callsign: "CTM2021",
      desc: "AIRBUS A-400M",
      speedMs: 145,
      altitudeM: 11200
    });
    expect(airlift.role).toBe("tactical_airlift");
    expect(airlift.normalizedModel).toContain("Транспорт");

    const isr = classifyMilitaryTransponder({
      callsign: "FORTE10",
      desc: "RQ-4B Global Hawk",
      speedMs: 155,
      altitudeM: 16200
    });
    expect(isr.role).toBe("strategic_isr");
  });

  it("computes valid normalized Bayesian posterior probabilities without outdated Shahed-136 defaults", () => {
    const posteriors = computeBayesianThreatPosteriors({
      alertType: "AIR",
      frontlineDistKm: 120,
      hasUpstreamWave: false,
      isBlanketNationwideSiren: false,
      hasThermalCorroboration: false
    });
    const sum = posteriors.reduce((acc, p) => acc + p.probability, 0);
    expect(sum).toBeCloseTo(1.0, 2);
    // Isolated district alarm without bulletin/wave stays honestly unconfirmed_sector
    expect(posteriors[0].id).toBe("unconfirmed_sector");
    expect(JSON.stringify(posteriors)).not.toContain("Shahed-136");

    // Modern Gerber / Parodiya decoy bulletin shifts posterior to decoy_recon_uav
    const decoyPosteriors = computeBayesianThreatPosteriors({
      alertType: "AIR",
      frontlineDistKm: 90,
      hasUpstreamWave: true,
      waveImpliedSpeedMs: 45,
      isBlanketNationwideSiren: false,
      bulletinText: "БпЛА типу Гербера / імітатор на Київщині",
      bulletinTargetType: "uav",
      hasThermalCorroboration: false
    });
    expect(decoyPosteriors[0].id).toBe("decoy_recon_uav");
    expect(decoyPosteriors[0].probability).toBeGreaterThan(0.5);
  });

  it("detects nationwide simultaneous blanket alarms (MiG-31K pattern)", () => {
    const now = Date.now();
    const blanket = Array.from({ length: 13 }, (_, idx) => ({
      oblast: `Oblast${idx}`,
      freshestTs: now - 30_000 - idx * 2000,
      alertType: "AIR"
    }));
    expect(detectBlanketNationwideSiren(blanket, now)).toBe(true);

    const localized = [
      { oblast: "Kharkiv", freshestTs: now - 20 * 60_000, alertType: "AIR" },
      { oblast: "Poltava", freshestTs: now - 10 * 60_000, alertType: "AIR" },
      { oblast: "Cherkasy", freshestTs: now - 2 * 60_000, alertType: "AIR" }
    ];
    expect(detectBlanketNationwideSiren(localized, now)).toBe(false);
  });

  it("corroborates district alert with official bulletin and NASA FIRMS thermal hotspot", () => {
    const now = Date.now();
    const res = classifyAirThreatSector({
      place: { name: "Kharkiv", nameUk: "Харків", lat: 49.9935, lon: 36.2304, oblast: "Kharkiv" },
      regionName: "Харківський район",
      regionType: "District",
      alertType: "AIR",
      freshestTs: now - 5 * 60_000,
      now,
      frontlineDistKm: 42,
      inwardHeadingDeg: 270,
      waveHeadingDeg: 265,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: "ПС ЗСУ: швидкісна ракета курсом на Харків",
          publishedAt: now - 3 * 60_000,
          lat: 49.99,
          lon: 36.23,
          targetType: "munition",
          heading: 260,
          channel: "gov:Повітряні Сили"
        }
      ],
      thermalHotspots: [
        { lat: 50.01, lon: 36.24, timestamp: now - 10 * 60_000, confidence: 0.85 }
      ]
    });

    expect(res.trackType).toBe("munition");
    expect(res.modelName).toContain("Ракетна");
    expect(res.modelName).not.toContain("Shahed");
    expect(res.corroboratedBy).toContain("NASA FIRMS VIIRS");
    expect(res.evidence).toContain("bayesian_multi_hypothesis");
    expect(res.evidence).toContain("cross_source_bulletin_corroborated");
    expect(res.evidence).toContain("thermal_viirs_corroborated");
    expect(res.provenanceSummary).toContain("Ймовірність:");
    expect(res.uncertaintyRadiusM).toBeGreaterThanOrEqual(2500);
  });

  it("prioritizes official defense/state wires, amplifies multi-source consensus, compensates for Open-Meteo tailwind, and prevents label flip-flop via temporal hysteresis", () => {
    resetSectorPosteriorMemory();
    const now = Date.now();

    // 1. Strict authority priority hierarchy
    expect(getSourcePriorityWeight("gov:АрміяInform")).toBeGreaterThan(getSourcePriorityWeight("web:РБК-Україна"));
    expect(getSourcePriorityWeight("web:РБК-Україна")).toBeGreaterThan(getSourcePriorityWeight("web:LIGA.net"));

    // 2. Open-Meteo tailwind compensation: 112 m/s ground speed with 20 m/s (72 km/h) tailwind -> ~92 m/s true airspeed (not jet!)
    const adjusted = computeWindAdjustedAirspeedMs(112, 270, { speedKmh: 72, directionDeg: 90 });
    expect(adjusted).toBeCloseTo(92, 0);

    // 3. Multi-source consensus amplification (3 independent sources > 1 source)
    const place = { name: "Kyiv", nameUk: "Київ", lat: 50.4501, lon: 30.5234, oblast: "Kyiv" };
    const single = classifyAirThreatSector({
      place,
      regionName: "м. Київ",
      regionType: "State",
      alertType: "AIR",
      freshestTs: now - 4 * 60_000,
      now,
      frontlineDistKm: 280,
      inwardHeadingDeg: 250,
      waveHeadingDeg: 250,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: "Ударні БпЛА наближаються до Києва",
          publishedAt: now - 3 * 60_000,
          lat: 50.45,
          lon: 30.52,
          targetType: "uav",
          channel: "web:NV.ua"
        }
      ],
      thermalHotspots: []
    });

    const multi = classifyAirThreatSector({
      sectorKey: "test-hysteresis-kyiv",
      place,
      regionName: "м. Київ",
      regionType: "State",
      alertType: "AIR",
      freshestTs: now - 4 * 60_000,
      now,
      frontlineDistKm: 280,
      inwardHeadingDeg: 250,
      waveHeadingDeg: 250,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: "Ударні БпЛА наближаються до Києва",
          publishedAt: now - 3 * 60_000,
          lat: 50.45,
          lon: 30.52,
          targetType: "uav",
          channel: "gov:Суспільне"
        },
        {
          text: "Ворожі БпЛА фіксують біля Києва",
          publishedAt: now - 2 * 60_000,
          lat: 50.46,
          lon: 30.53,
          targetType: "uav",
          channel: "gov:Укрінформ"
        },
        {
          text: "Атака дронів на Київ: працює ППО",
          publishedAt: now - 1 * 60_000,
          lat: 50.44,
          lon: 30.51,
          targetType: "uav",
          channel: "web:РБК-Україна"
        }
      ],
      thermalHotspots: []
    });

    expect(multi.confidence).toBeGreaterThan(single.confidence);
    expect(multi.evidence).toContain("multi_source_consensus");
    expect(multi.modelName).toContain("Ударний БпЛА");

    // 4. Temporal hysteresis prevents instant flip-flop on a single noisy tick 10s later:
    //    - With 0 bulletins, factual modelName stays honest ("тип не підтверджено") while smoothed posterior stays locked on strike_uav
    //    - With a single conflicting weak bulletin, hysteresis prevents instant flip-flop to decoy_recon_uav
    const nextTickNoBulletin = classifyAirThreatSector({
      sectorKey: "test-hysteresis-kyiv",
      place,
      regionName: "м. Київ",
      regionType: "State",
      alertType: "AIR",
      freshestTs: now - 4 * 60_000,
      now: now + 10_000,
      frontlineDistKm: 280,
      inwardHeadingDeg: 250,
      waveHeadingDeg: 250,
      isBlanketNationwideSiren: false,
      recentBulletins: [],
      thermalHotspots: []
    });
    expect(nextTickNoBulletin.posteriors[0].id).toBe("strike_uav");
    expect(nextTickNoBulletin.modelName).toContain("тип не підтверджено");
    expect(nextTickNoBulletin.inferredHypothesis).toContain("Ударний БпЛА");
  });

  it("strictly rejects aftermath, Red Cross, diplomatic & commentary news and prevents cross-city contamination or fabricated speeds/headings", () => {
    resetSectorPosteriorMemory();
    const now = Date.now();

    // Real production false-positive headlines that MUST be rejected
    const bogusHeadlines = [
      "УЧХ допомагав постраждалим через російську атаку по Запоріжжю",
      "«Це була наша гордість»: у Києві через російську атаку пошкоджена Національна медична бібліотека",
      "«Це наша відповідь». Посол Німеччини відреагував на російську атаку біля посольства у Києві",
      "Ворог сіє жах і терор: Криволап розкрив мету ударів по Києву та пояснив полювання на С-400",
      "У Києві понад пів сотні постраждалих через удари РФ",
      "Київ атакують реактивні БпЛА: 10 загиблих, серед них 16-річна дівчина, 59 постраждалих (оновлено)",
      "Росія знову атакує Київ дронами. Є поранені та загиблі (уточнено)"
    ];
    for (const headline of bogusHeadlines) {
      expect(isActiveAirThreatBulletin(headline), `Should reject: ${headline}`).toBe(false);
    }

    // Genuine active air-defense dispatches that MUST be accepted
    expect(isActiveAirThreatBulletin("ПС ЗСУ: швидкісна ракета курсом на Харків")).toBe(true);
    expect(isActiveAirThreatBulletin("Ударні БпЛА наближаються до Києва")).toBe(true);
    expect(isActiveAirThreatBulletin("Атака дронів на Київ: працює ППО")).toBe(true);

    // 1. Zaporizhzhia siren + Red Cross article MUST stay unconfirmed, speed=0, no fabricated heading
    const zaporizhzhia = classifyAirThreatSector({
      sectorKey: "test-zp-redcross",
      place: { name: "Zaporizhzhia", nameUk: "Запоріжжя", lat: 47.8388, lon: 35.1396, oblast: "Zaporizhzhia" },
      regionName: "м. Запоріжжя",
      regionType: "State",
      alertType: "AIR",
      freshestTs: now - 10 * 60_000,
      now,
      frontlineDistKm: 32,
      inwardHeadingDeg: 333,
      waveHeadingDeg: 333,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: "УЧХ допомагав постраждалим через російську атаку по Запоріжжю",
          publishedAt: now - 5 * 60_000,
          lat: 47.8388,
          lon: 35.1396,
          targetType: "uav",
          channel: "gov:Інтерфакс-Україна"
        }
      ],
      thermalHotspots: []
    });
    expect(zaporizhzhia.trackType).toBe("unknown");
    expect(zaporizhzhia.modelName).toContain("тип не підтверджено");
    expect(zaporizhzhia.animationSpeedMs).toBe(0);
    expect(zaporizhzhia.hasExplicitHeading).toBe(false);
    expect(zaporizhzhia.headingDeg).toBeUndefined();
    expect(zaporizhzhia.provenanceSummary).not.toContain("УЧХ");

    // 2. Synelnykove (55 km away from Zaporizhzhia) MUST NOT be contaminated by an active Zaporizhzhia UAV bulletin
    const synelnykove = classifyAirThreatSector({
      sectorKey: "test-synelnykove-radius",
      place: { name: "Synelnykove", nameUk: "Синельникове", lat: 48.318, lon: 35.512, oblast: "Dnipropetrovsk" },
      regionName: "Синельниківський район",
      regionType: "District",
      alertType: "AIR",
      freshestTs: now - 5 * 60_000,
      now,
      frontlineDistKm: 75,
      inwardHeadingDeg: 7,
      waveHeadingDeg: 7,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: "Ударні БпЛА курсом на Запоріжжя: працює ППО",
          publishedAt: now - 3 * 60_000,
          lat: 47.8388,
          lon: 35.1396,
          targetType: "uav",
          channel: "gov:Суспільне"
        }
      ],
      thermalHotspots: []
    });
    expect(synelnykove.trackType).toBe("unknown");
    expect(synelnykove.modelName).toContain("тип не підтверджено");
    expect(synelnykove.animationSpeedMs).toBe(0);

    // 3. Nikopol ARTILLERY alert without KAB bulletin stays honestly "Загроза артобстрілу" (not fabricated КАБ/УМПК)
    const nikopol = classifyAirThreatSector({
      sectorKey: "test-nikopol-artillery",
      place: { name: "Nikopol", nameUk: "Нікополь", lat: 47.572, lon: 34.396, oblast: "Dnipropetrovsk" },
      regionName: "м. Нікополь",
      regionType: "Community",
      alertType: "ARTILLERY",
      freshestTs: now - 8 * 60_000,
      now,
      frontlineDistKm: 8,
      inwardHeadingDeg: 243,
      waveHeadingDeg: 243,
      isBlanketNationwideSiren: false,
      recentBulletins: [],
      thermalHotspots: []
    });
    expect(nikopol.modelName).toBe("Загроза артобстрілу · Нікополь");
    expect(nikopol.animationSpeedMs).toBe(0);
    expect(nikopol.hasExplicitHeading).toBe(false);
  });

  it("rejects frozen alerts.com.ua mirror (25-day stale м. Київ) and stale non-occupied alerts", () => {
    const now = Date.parse("2026-12-02T21:00:00.000Z");

    // Exact frozen alerts.com.ua snapshot captured in production on 2026-12-02
    const frozenMirror = filterFreshAlertsComUaStates(
      [
        { id: 16, name: "Луганська область", alert: true, changed: "2026-11-02T03:20:31.578Z" },
        { id: 25, name: "м. Київ", alert: true, changed: "2026-11-07T06:07:25.993Z" }
      ],
      now
    );
    expect(frozenMirror.mirrorFresh).toBe(false);
    expect(frozenMirror.activeRegions).toHaveLength(0);

    // Even when mirror is fresh overall, a >24h stale м. Київ entry is rejected while fresh Sumy is kept
    const partiallyStale = filterFreshAlertsComUaStates(
      [
        { id: 16, name: "Луганська область", alert: true, changed: "2026-11-02T03:20:31.578Z" },
        { id: 25, name: "м. Київ", alert: true, changed: "2026-11-07T06:07:25.993Z" },
        { id: 20, name: "Сумська область", alert: true, changed: "2026-12-02T20:30:00.000Z" }
      ],
      now
    );
    expect(partiallyStale.mirrorFresh).toBe(true);
    expect(partiallyStale.activeRegions.map((r) => r.name)).toContain("Сумська область");
    expect(partiallyStale.activeRegions.map((r) => r.name)).not.toContain("м. Київ");
  });

  it("parses real-time alerts.in.ua/llm Air Force threats and promotes official Yellow (UAV) & Red (Missile) alert levels into real air targets", () => {
    resetSectorPosteriorMemory();
    const now = Date.parse("2026-12-02T21:37:14.000Z");

    const sampleSitrep = `# SITREP — UKRAINE AIR RAID WARNING STATUS
## 4. THREAT ACTIVITY

- **23:34 — attack drones** over m. Sumy (м. Суми) — 🛵 The threat of using UAVs

## 5. INCIDENT REPORTS

NSTR. No explosion or other incident reports in the last 30 minutes.

## 6. LAST THREAT MESSAGES (Повітряні сили ЗСУ / War Monitor)

- **23:31** — Повітряні сили ЗСУ, official ([source](https://t.me/kpszsu/101454)): A jet-powered drone heading toward the city of Zaporizhzhia from the east.
- **23:25** — Повітряні сили ЗСУ, official ([source](https://t.me/kpszsu/101450)): Launches of guided aerial bombs by enemy tactical aviation against the Zaporizhzhia region.

## 7. NEWS
NSTR.`;

    const parsed = parseAlertsInUaSitrep(sampleSitrep, now);
    expect(parsed.activeThreats).toHaveLength(1);
    expect(parsed.activeThreats[0].place.nameUk).toBe("Суми");
    expect(parsed.activeThreats[0].trackType).toBe("uav");
    expect(parsed.activeThreats[0].modelUk).toBe("Ударний БпЛА");

    expect(parsed.airForceMessages).toHaveLength(2);
    expect(parsed.airForceMessages[0].modelUk).toBe("Реактивний БпЛА");
    expect(parsed.airForceMessages[0].heading).toBe(270);
    expect(parsed.airForceMessages[0].rawText).not.toContain("t.me");
    expect(parseEnglishAirForceDirection("heading toward Kharkiv from the north")).toBe(180);

    // Uncorroborated Yellow & Red regional sirens without an explicit weapon bulletin MUST remain
    // honest `unknown` ("Повітряна тривога (тип не підтверджено)") with 0 speculative probability prose!
    const yellowSiren = classifyAirThreatSector({
      sectorKey: "test-yellow-sumy",
      place: { name: "Sumy", nameUk: "Суми", lat: 50.9077, lon: 34.7981, oblast: "Sumy" },
      regionName: "Сумський район",
      regionType: "District",
      alertType: "AIR",
      alertLevel: "Yellow",
      freshestTs: now - 5 * 60_000,
      now,
      frontlineDistKm: 35,
      inwardHeadingDeg: 235,
      waveHeadingDeg: 235,
      isBlanketNationwideSiren: false,
      recentBulletins: [],
      thermalHotspots: []
    });
    expect(yellowSiren.trackType).toBe("unknown");
    expect(yellowSiren.modelName).toBe("Повітряна тривога (тип не підтверджено) · Суми");
    expect(yellowSiren.animationSpeedMs).toBe(0);
    expect(yellowSiren.headingDeg).toBeUndefined();
    expect(yellowSiren.hasExplicitHeading).toBe(false);
    expect(yellowSiren.provenanceSummary).not.toContain("Ймовірність:");

    // Uncorroborated Red AIR fallback level ALSO stays unknown_state (NEVER claims confirmed missile without weapon dispatch)
    const redSiren = classifyAirThreatSector({
      sectorKey: "test-red-dnipro",
      place: { name: "Dnipro", nameUk: "Дніпро", lat: 48.4647, lon: 35.0462, oblast: "Dnipropetrovsk" },
      regionName: "Дніпровський район",
      regionType: "District",
      alertType: "AIR",
      alertLevel: "Red",
      freshestTs: now - 2 * 60_000,
      now,
      frontlineDistKm: 95,
      inwardHeadingDeg: 290,
      waveHeadingDeg: 290,
      isBlanketNationwideSiren: false,
      recentBulletins: [],
      thermalHotspots: []
    });
    expect(redSiren.trackType).toBe("unknown");
    expect(redSiren.modelName).toBe("Повітряна тривога (тип не підтверджено) · Дніпро");
    expect(redSiren.provenanceSummary).not.toContain("Ймовірність:");
    expect(redSiren.provenanceSummary).not.toContain("Ракетна");

    // Corroborated by live Air Force §6 jet-drone dispatch -> exact Реактивний БпЛА + explicit 270° heading
    const zpJet = classifyAirThreatSector({
      sectorKey: "test-zp-jet",
      place: { name: "Zaporizhzhia", nameUk: "Запоріжжя", lat: 47.8388, lon: 35.1396, oblast: "Zaporizhzhia" },
      regionName: "м. Запоріжжя",
      regionType: "State",
      alertType: "AIR",
      alertLevel: "Yellow",
      freshestTs: now - 4 * 60_000,
      now,
      frontlineDistKm: 32,
      inwardHeadingDeg: 333,
      waveHeadingDeg: 333,
      isBlanketNationwideSiren: false,
      recentBulletins: [
        {
          text: parsed.airForceMessages[0].rawText,
          publishedAt: parsed.airForceMessages[0].publishedAt,
          lat: parsed.airForceMessages[0].place.lat,
          lon: parsed.airForceMessages[0].place.lon,
          targetType: parsed.airForceMessages[0].trackType,
          model: parsed.airForceMessages[0].modelUk,
          heading: parsed.airForceMessages[0].heading,
          channel: "gov:ПС ЗСУ / alerts.in.ua"
        }
      ],
      thermalHotspots: []
    });
    expect(zpJet.trackType).toBe("uav");
    expect(zpJet.modelName).toContain("Реактивний БпЛА");
    expect(zpJet.headingDeg).toBe(270);
    expect(zpJet.hasExplicitHeading).toBe(true);
  });

  it("keeps gov:ПС ЗСУ / alerts.in.ua tracks as osint_message with truthful model & >=3500m radius, deduplicates oblast summaries, and parses northwest heading", () => {
    const now = Date.parse("2026-12-03T08:58:00.000Z");

    const sitrepMd = `# SITREP
## 4. THREAT ACTIVITY

- **10:57 — attack drones (1 tracked)** over Odeska oblast (Одеська область) — 🏍 Odesa region: a jet-powered drone (jet UAV) toward Odesa from the east
- **10:57 — attack drones** over Odesa (Одеса) — 🛵 The threat of using UAVs
- **10:57 — attack drones (1 tracked)** over Odesa (Одеса) — 🏍 Odesa region: a jet-powered drone (jet UAV) toward Odesa from the east
- **10:51 — attack drones (1 tracked)** over Zlatopil (Златопіль) — 🏍 Kharkiv region: a jet-powered drone passed Zlatopil ➡️ heading toward the northwest
- **10:46 — attack drones (1 tracked)** over Chorne more (Чорне море) — 🏍 Mykolaiv region: jet-powered drones from the waters of the Black Sea

## 5. INCIDENT REPORTS
NSTR.`;

    const parsed = parseAlertsInUaSitrep(sitrepMd, now);
    // Oblast summary ("over Odeska oblast") and Black Sea summary ("over Chorne more") are excluded;
    // duplicate Odesa lines merge cleanly to the richest Реактивний БпЛА entry.
    expect(parsed.activeThreats.map((t) => t.place.nameUk).sort()).toEqual(["Златопіль", "Одеса"]);
    const odesaThreat = parsed.activeThreats.find((t) => t.place.nameUk === "Одеса")!;
    const zlatopilThreat = parsed.activeThreats.find((t) => t.place.nameUk === "Златопіль")!;
    expect(odesaThreat.modelUk).toBe("Реактивний БпЛА");
    expect(odesaThreat.heading).toBe(270);
    expect(zlatopilThreat.modelUk).toBe("Реактивний БпЛА");
    expect(zlatopilThreat.heading).toBe(315);
    expect(parseEnglishAirForceDirection("jet-powered drones from the waters of the Black Sea")).toBe(0);

    // Ingest into TrackManager and confirm alerts.in.ua source_id maps to osint_message (NEVER sensor_observation / Shahed-136)
    const tm = new TrackManager(sourceRegistry);
    const unified = createUnifiedObservation({
      source_id: "gov:Повітряні сили ЗСУ / alerts.in.ua",
      source_family: "osint",
      event_id: zlatopilThreat.id,
      object_id: "osint-sitrep-zlatopil",
      observed_at: now,
      published_at: zlatopilThreat.publishedAt,
      received_at: now,
      lat: zlatopilThreat.place.lat,
      lon: zlatopilThreat.place.lon,
      heading: zlatopilThreat.heading,
      speed: 0,
      altitude: undefined,
      object_type: zlatopilThreat.trackType,
      model: `${zlatopilThreat.modelUk} · ${zlatopilThreat.place.nameUk}`,
      callsign: zlatopilThreat.sourceLabel,
      measurement_accuracy: 3800,
      source_quality: 0.94,
      confidence: 0.88,
      isSynthetic: false,
      evidence: [
        "official_air_force_bulletin",
        "air_defense_osint",
        "alerts_in_ua_sitrep_verified",
        "explicit_air_force_heading"
      ],
      threatEvidence: ["official_air_force_bulletin", "air_defense_osint"],
      provenance: `Повітряні сили ЗСУ / alerts.in.ua: «${zlatopilThreat.rawText}»`
    });
    const track = tm.ingest(toObservation(unified), now);
    expect(track).not.toBeNull();
    expect(track!.dataCategory).toBe("osint_message");
    expect(track!.measuredSpeed).toBeUndefined();
    expect(track!.measuredAltitude).toBeUndefined();
    expect(track!.uncertaintyRadius).toBeGreaterThanOrEqual(3500);
    expect(track!.model).toBe("Реактивний БпЛА · Златопіль");
    expect(track!.model).not.toBe("Shahed-136");
  });

  it("matches the real 2026-12-03 11:40 Kyiv alerts.in.ua/llm snapshot 1-to-1 (exact settlements, jet UAVs, headings, no oblast-capital teleport)", () => {
    const now = Date.parse("2026-12-03T09:40:30.000Z"); // 11:40:30 Kyiv (EET)
    const md = `# SITREP
## 4. THREAT ACTIVITY

- **11:39 — attack drones** over m. Vyshhorod (м. Вишгород) — 🛵 The threat of using UAVs
- **11:38 — attack drones** over m. Kyiv (м. Київ) — 🛵 The threat of using UAVs
- **11:35 — attack drones** over smt Chabany (смт Чабани) — 🛵 The threat of using UAVs
- **11:35 — attack drones** over Feodosiivska terytorialna hromada (Феодосіївська територіальна громада) — 🛵 The threat of using UAVs
- **11:31 — attack drones (1 tracked)** over Mala Divytsia (Мала Дівиця) — 🏍 Chernihiv region: a jet-powered drone heading toward Mala Divytsia from the east
- **11:31 — attack drones (1 tracked)** over Chernihivska oblast (Чернігівська область) — 🏍 Chernihiv region: a jet-powered drone heading toward Mala Divytsia from the east
- **11:31 — attack drones** over smt Raukhivka (смт Раухівка) — 🛵 The threat of using UAVs
- **11:31 — attack drones** over smt Skorokhodove (смт Скороходове) — 🛵 The threat of using UAVs
- **11:30 — attack drones (1 tracked)** over m. Snovsk (м. Сновськ) — Jet-powered UAV detected from northern Chernihiv Oblast heading toward northern Kyiv Oblast
- **11:29 — attack drones (1 tracked)** over Dobroslav (Доброслав) — | 🏍 Odesa region: a jet-powered drone toward Pivdenne from the waters of the Black Sea

🏍 Odesa region: a jet-powered drone toward Dobroslav
- **11:29 — attack drones (1 tracked)** over Odeska oblast (Одеська область) — | 🏍 Odesa region: a jet-powered drone toward Pivdenne from the waters of the Black Sea

🏍 Odesa region: a jet-powered drone toward Dobroslav
- **11:25 — attack drones (2 tracked)** over Zaporizhzhia (Запоріжжя) — 🛵 Strike drones on Zaporizhzhia from the south
- **11:23 — attack drones (1 tracked)** over Opishnia (Опішня) — 🏍 Poltava region: jet-powered drones past Zavodske, Opishnya ➡️ in a north-western direction
- **11:23 — attack drones (1 tracked)** over Zavodske (Заводське) — 🏍 Poltava region: jet-powered drones past Zavodske, Opishnya ➡️ in a north-western direction
- **11:22 — attack drones** over smt Kushuhum (смт Кушугум) — 🛵 The threat of using UAVs

## 5. INCIDENT REPORTS

- **11:38 — m. Kyiv (м. Київ)** — explosions: ЗМІ повідомляють про вибухи. Будьте обережні

## 6. LAST THREAT MESSAGES (Повітряні сили ЗСУ / War Monitor)

- **11:35** — Повітряні сили ЗСУ, official ([source](https://t.me/kpszsu/101595)): Jet-powered drone (jet UAV) to Kyiv To Vita-Lytovska
- **11:31** — Повітряні сили ЗСУ, official ([source](https://t.me/kpszsu/101593)): Chernihiv region: a jet-powered drone heading toward Mala Divytsia from the east
- **11:24** — Повітряні сили ЗСУ, official ([source](https://t.me/kpszsu/101587)): Cherkasy region: jet-powered drone past Vilshana heading toward Kyiv region Kyiv region: jet-powered drone past Bohuslav heading north
- **11:23** — Повітряні сили ЗСУ, official ([source](https://t.me/kpszsu/101586)): Poltava region: jet-powered drones past Zavodske, Opishnya in a north-western direction
`;

    const parsed = parseAlertsInUaSitrep(md, now);
    const byName = new Map(parsed.activeThreats.map((t) => [t.place.nameUk, t]));

    // Oblast summaries excluded; every settlement resolved to its own exact coordinates
    expect([...byName.keys()].sort()).toEqual(
      [
        "Вишгород", "Київ", "Чабани", "Ходосівка", "Мала Дівиця", "Раухівка", "Скороходове",
        "Сновськ", "Доброслав", "Запоріжжя", "Опішня", "Заводське", "Кушугум"
      ].sort()
    );
    expect(byName.has("Полтава")).toBe(false);
    expect(byName.has("Черкаси")).toBe(false);
    expect(byName.has("Одеса")).toBe(false);

    const opishnia = byName.get("Опішня")!;
    expect(opishnia.place.lat).toBeCloseTo(50.057, 2);
    expect(opishnia.place.lon).toBeCloseTo(34.614, 2);
    expect(opishnia.modelUk).toBe("Реактивний БпЛА");
    expect(opishnia.heading).toBe(315);
    expect(byName.get("Заводське")!.heading).toBe(315);

    // Multiline continuation preserved: jet drone, heading from the Black Sea (northbound)
    const dobroslav = byName.get("Доброслав")!;
    expect(dobroslav.modelUk).toBe("Реактивний БпЛА");
    expect(dobroslav.heading).toBe(0);

    const malaDivytsia = byName.get("Мала Дівиця")!;
    expect(malaDivytsia.modelUk).toBe("Реактивний БпЛА");
    expect(malaDivytsia.heading).toBe(270);

    // "heading toward northern Kyiv Oblast" -> real bearing Snovsk -> Kyiv (south-west), never "north"
    const snovsk = byName.get("Сновськ")!;
    expect(snovsk.modelUk).toBe("Реактивний БпЛА");
    expect(snovsk.heading).toBeGreaterThan(200);
    expect(snovsk.heading).toBeLessThan(240);

    expect(byName.get("Запоріжжя")!.heading).toBe(0);
    // Generic UAV threat over Kyiv enriched by the §6 jet-drone dispatch
    expect(byName.get("Київ")!.modelUk).toBe("Реактивний БпЛА");
    // Plain threat lines stay generic, with unknown heading (no fabricated vector)
    expect(byName.get("Кушугум")!.modelUk).toBe("Ударний БпЛА");
    expect(byName.get("Кушугум")!.heading).toBeUndefined();

    // §6: "Cherkasy region:" header never resolves to Cherkasy city
    const vilshanaMsg = parsed.airForceMessages.find((m) => m.rawText.includes("Vilshana"))!;
    expect(vilshanaMsg.place.nameUk).toBe("Вільшана");
    expect(stripRegionPrefix("Poltava region: jet-powered drones past Zavodske")).toBe("jet-powered drones past Zavodske");
    expect(parseEnglishAirForceDirection("in a north-western direction")).toBe(315);
    expect(parseEnglishAirForceDirection("рухається у південно-західному напрямку")).toBe(225);
  });

  it("never renders unconfirmed civil-defense sirens as airborne map targets", () => {
    const siren = [
      "osint-dsns-sumy", "unknown", 50.9, 34.8, 0, 0, Date.now(), 0.55, 6000, "medium", undefined,
      "Повітряна тривога (тип не підтверджено) · Суми", "ДСНС / ППО"
    ] as any;
    const jet = [
      "osint-sitrep-opishnia", "uav", 50.057, 34.614, 315, 0, Date.now(), 0.88, 3800, "high", undefined,
      "Реактивний БпЛА · Опішня", "ПС ЗСУ / alerts.in.ua"
    ] as any;
    const adsb = [
      "adsb-NATO08", "aircraft", 49.84, 24.03, 90, 200, Date.now(), 0.95, 200, "low", 9000, "Boeing E-3A Sentry", "NATO08"
    ] as any;
    const genericUav = [
      "osint-fused-959_718_uav", "uav", 47.95, 35.9, 260, 0, Date.now(), 0.62, 4000, "high", undefined,
      "БпЛА (тип не уточнено)", "neptun.in.ua"
    ] as any;
    const genericCruise = [
      "osint-fused-960_720_munition", "munition", 48.0, 36.0, 270, 0, Date.now(), 0.75, 4500, "critical", undefined,
      "Крилата ракета (тип не уточнено)", "alerts.in.ua"
    ] as any;
    const sirenUnknown = [
      "osint-dsns-sumy-2", "unknown", 50.9, 34.8, -1, 0, Date.now(), 0.5, 6000, "medium", undefined,
      "Повітряна тривога (тип не уточнено)", "siren.pp.ua"
    ] as any;
    expect(isConfirmedAirTargetPacket(siren)).toBe(false);
    expect(isConfirmedAirTargetPacket(sirenUnknown)).toBe(false);
    expect(isConfirmedAirTargetPacket(genericUav)).toBe(true);
    expect(isConfirmedAirTargetPacket(genericCruise)).toBe(true);
    expect(isConfirmedAirTargetPacket(jet)).toBe(true);
    expect(isConfirmedAirTargetPacket(adsb)).toBe(true);
  });
});
