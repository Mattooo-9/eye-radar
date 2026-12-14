import { describe, expect, it } from "vitest";
import {
  getTacticalIconMeta,
  resolveTargetIconKey,
  TACTICAL_SVG_ICONS,
  type TacticalIconKey
} from "../client/lib/tacticalSvgIcons.js";
import { mergeAlertRegion, parseAlertsInUaSitrepOblasts } from "../server/sources/alertsInUa.js";
import type { AlertRegion } from "../server/domain/types.js";

describe("Unified Tactical SVG Pictograms & Regional Alert Classification", () => {
  it("resolves distinct recognizable SVG icon keys and Ukrainian labels for every threat/warning class", () => {
    const cases: Array<[string, string | undefined, TacticalIconKey]> = [
      ["munition", "Х-47М2 Кинджал", "missile_aeroballistic"],
      ["munition", "Іскандер-М балістика", "missile_ballistic"],
      ["munition", "Крилата ракета Х-101", "missile_cruise"],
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
});
