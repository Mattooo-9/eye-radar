import { describe, expect, it } from "vitest";
import { ImpactManager } from "../server/core/impactManager.js";
import { UncertaintyEventManager } from "../server/core/uncertaintyEventManager.js";
import { TrackCorrelator } from "../server/core/trackCorrelator.js";
import { AlertsInUaSource } from "../server/sources/alertsInUa.js";
import { shouldIngestAdsbContact } from "../server/sources/adsbClassifier.js";
import { parseAlertsInUaSitrep } from "../server/sources/alertsSitrepParser.js";
import {
  isCitizenAirDefenseOrMilitaryReport,
  isProtectedDefenseInfrastructureText
} from "../server/domain/opsecGuard.js";

describe("OPSEC Air-Defense / Radar Protection, 3-Mirror Siren Resilience & Adjacent Settlement Isolation", () => {
  it("completely excludes air-defense interceptions and military radar positions from public stores & citizen reports", () => {
    const im = new ImpactManager();
    im.createAndRecord("intercept", 50.45, 30.52, "БпЛА", "uav", "Київ", "Збито БпЛА");
    im.createAndRecord("impact", 49.99, 36.23, "КАБ", "bomb", "Харків", "Вибух у місті");

    const pubImpacts = im.getPublicEvents();
    expect(pubImpacts).toHaveLength(1);
    expect(pubImpacts[0].type).toBe("impact");
    expect(pubImpacts.some((e) => e.type === "intercept")).toBe(false);

    const um = new UncertaintyEventManager();
    um.ingest({
      id: "unc-radar-1",
      lat: 50.1,
      lon: 30.2,
      uncertaintyRadius: 500,
      confidence: 0.9,
      source: "ground.radar",
      sourceFamily: "radar",
      label: "Наземна РЛС",
      timestamp: Date.now()
    });
    um.ingest({
      id: "unc-acoustic-1",
      lat: 50.3,
      lon: 30.4,
      uncertaintyRadius: 12_000,
      confidence: 0.65,
      source: "acoustic",
      sourceFamily: "acoustic",
      label: "Акустичний контакт",
      timestamp: Date.now()
    });
    const pubUnc = um.getActiveEvents();
    expect(pubUnc).toHaveLength(1);
    expect(pubUnc[0].sourceFamily).toBe("acoustic");

    // Friendly Ukrainian defense aviation excluded; allied NATO AWACS inside Ukraine allowed
    expect(shouldIngestAdsbContact(50.45, 30.52, "UKR01", "Ukrainian Air Force", "IL76").allowed).toBe(false);
    expect(shouldIngestAdsbContact(50.45, 30.52, "UAF204", "Fighter", "SU27").allowed).toBe(false);
    expect(shouldIngestAdsbContact(49.84, 24.03, "NATO08", "Boeing E-3A Sentry", "E3TF").allowed).toBe(true);

    // Citizen reports attempting to disclose ППО / mobile fire groups / radars / military facilities are blocked
    expect(isCitizenAirDefenseOrMilitaryReport("air_defense_intercept", "")).toBe(true);
    expect(isCitizenAirDefenseOrMilitaryReport("visual", "Працює мобільна вогнева група ППО біля лісу")).toBe(true);
    expect(isCitizenAirDefenseOrMilitaryReport("visual", "Стоїть військова РЛС Patriot")).toBe(true);
    expect(isProtectedDefenseInfrastructureText("Позиції ППО та військовий радар біля міста")).toBe(true);
    expect(isCitizenAirDefenseOrMilitaryReport("uav_sound", "Чую звук мопеда курсом на захід")).toBe(false);
  });

  it("maintains fresh official air-raid alerts when 2 of 3 upstream mirrors fail (vadimklimenko.com failover)", async () => {
    const src = new AlertsInUaSource();
    const now = Date.parse("2026-12-06T12:00:00.000Z");
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("vadimklimenko.com")) {
          return new Response(
            JSON.stringify({
              version: 10,
              states: {
                "Харківська область": {
                  enabled: false,
                  districts: {
                    "Харківський район": { enabled: true, enabled_at: "2026-12-06T11:41:32.140Z" }
                  }
                },
                "Львівська область": {
                  enabled: false,
                  disabled_at: "2026-12-06T08:00:00.000Z",
                  districts: {}
                }
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("Gateway Timeout", { status: 504 });
      }) as typeof fetch;

      const alerts = await src.fetchAlerts(now);
      expect(src.getStatus(now)).toBe("fresh");
      expect(src.getMetadata(now).source).toBe("vadimklimenko");
      expect(alerts.map((a) => a.name)).toEqual(["Харківська область"]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("never merges distinct adjacent osint-sitrep-* settlement targets (<15 km) and resolves hromada KABs & multi-clause headings", () => {
    const correlator = new TrackCorrelator();
    const now = Date.parse("2026-12-06T11:52:00.000Z");

    const chabanyTrack: any = {
      id: "osint-sitrep-chabany",
      type: "uav",
      lat: 50.34,
      lon: 30.422,
      speed: 0,
      heading: 0,
      timestamp: now,
      uncertaintyRadius: 3800
    };
    const khodosivkaObs: any = {
      id: "osint-sitrep-feodosiivska",
      type: "uav",
      lat: 50.281,
      lon: 30.525,
      speed: 0,
      timestamp: now,
      source: "osint",
      confidence: 0.88,
      uncertaintyRadius: 3800
    };
    // Chabany and Khodosivka are ~9.8 km apart — MUST NOT merge into one ping-ponging track!
    expect(correlator.findBestMatch(khodosivkaObs, [chabanyTrack]).matchedTrackId).toBeNull();
    // Same settlement ID still correlates directly 1-to-1
    expect(
      correlator.findBestMatch({ ...khodosivkaObs, id: "osint-sitrep-chabany" }, [chabanyTrack]).matchedTrackId
    ).toBe("osint-sitrep-chabany");

    const md = `# SITREP
## 4. THREAT ACTIVITY

- **13:47 — guided aerial bombs** over Derhachivska terytorialna hromada (Дергачівська територіальна громада) — 💣 The threat of using guided aerial bombs
- **13:44 — attack drones** over Kushuhumska terytorialna hromada (Кушугумська територіальна громада) — 🛵 The threat of using UAVs
- **13:33 — attack drones (2 tracked)** over Pyriatyn (Пирятин) — | 🏍 Poltava region: jet-powered drones (jet UAVs) toward Hadyach from the southeast

🏍 Poltava region: jet-powered drones (jet UAVs) past Pyriatyn heading toward Kyiv region

## 5. INCIDENT REPORTS
NSTR.`;
    const parsed = parseAlertsInUaSitrep(md, now);
    const byName = new Map(parsed.activeThreats.map((t) => [t.place.nameUk, t]));
    expect(byName.get("Дергачі")?.trackType).toBe("bomb");
    expect(byName.get("Дергачі")?.modelUk).toBe("КАБ / УМПК");
    expect(byName.get("Кушугум")?.trackType).toBe("uav");
    // Pyriatyn uses its own sub-clause ("past Pyriatyn heading toward Kyiv region", ~278°), NOT Hadyach's 315°!
    expect(byName.get("Пирятин")?.modelUk).toBe("Реактивний БпЛА");
    expect(byName.get("Пирятин")?.heading).toBeGreaterThan(265);
    expect(byName.get("Пирятин")?.heading).toBeLessThan(295);
  });
});
