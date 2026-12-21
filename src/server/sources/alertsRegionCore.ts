// src/server/sources/alertsRegionCore.ts
// Pure, zero-DB canonical oblast alert normalization, SITREP §3 parser, and merge logic.
// Shared identically by AlertsInUaSource (Render) and Vercel serverless failover APIs (zero duplication, zero pg import).

import type { AlertRegion } from "../domain/types.js";

export const OBLAST_KEY_TO_UK_TITLE: Record<string, string> = {
  kyiv: "Київська область",
  kharkiv: "Харківська область",
  odesa: "Одеська область",
  dnipropetrovsk: "Дніпропетровська область",
  zaporizhzhia: "Запорізька область",
  lviv: "Львівська область",
  mykolaiv: "Миколаївська область",
  donetsk: "Донецька область",
  luhansk: "Луганська область",
  kherson: "Херсонська область",
  vinnytsia: "Вінницька область",
  poltava: "Полтавська область",
  chernihiv: "Чернігівська область",
  cherkasy: "Черкаська область",
  zhytomyr: "Житомирська область",
  sumy: "Сумська область",
  khmelnytskyi: "Хмельницька область",
  chernivtsi: "Чернівецька область",
  rivne: "Рівненська область",
  kirovohrad: "Кіровоградська область",
  "ivano-frankivsk": "Івано-Франківська область",
  ternopil: "Тернопільська область",
  volyn: "Волинська область",
  zakarpattia: "Закарпатська область"
};

export const STANDING_OCCUPIED_ALERT_KEYS = new Set([
  "луганська область",
  "автономна республіка крим",
  "севастополь",
  "м. севастополь"
]);

const CANONICAL_UK_OBLAST_TITLES = new Set([
  ...Object.values(OBLAST_KEY_TO_UK_TITLE).map((v) => v.toLowerCase()),
  "м. київ",
  "автономна республіка крим",
  "севастополь"
]);

const THREAT_KIND_PRIORITY: Record<NonNullable<AlertRegion["threatKind"]>, number> = {
  missile: 4,
  artillery: 3,
  drone: 2,
  air_raid: 1
};

export function normalizeAlertKey(name: string): string {
  const clean = name.trim().toLowerCase().replace(/\s+/g, " ");
  if (clean === "м. київ" || clean === "київ" || clean === "місто київ") return "м. київ";
  if (clean === "м. севастополь" || clean === "севастополь") return "севастополь";
  if (clean.startsWith("м. запоріжжя")) return "запорізька область";
  if (clean.startsWith("м. харків")) return "харківська область";
  if (clean.startsWith("м. миколаїв")) return "миколаївська область";
  return clean;
}

function getKyivOffsetString(datePart: string, timePart: string): string {
  // Determine Ukraine DST (EET +02:00 / EEST +03:00) cleanly via Intl Europe/Kyiv
  try {
    const probe = new Date(`${datePart}T${timePart}Z`);
    if (Number.isFinite(probe.getTime())) {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "Europe/Kyiv",
        timeZoneName: "shortOffset"
      }).formatToParts(probe);
      const tz = parts.find((p) => p.type === "timeZoneName")?.value || "";
      const m = tz.match(/GMT([+-]\d{1,2})/);
      if (m) {
        const hrs = Number.parseInt(m[1], 10);
        const sign = hrs >= 0 ? "+" : "-";
        return `${sign}${String(Math.abs(hrs)).padStart(2, "0")}:00`;
      }
    }
  } catch {}
  return "+02:00";
}

export function parseChangedTimestamp(raw?: string | null): number | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  const hasTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed);
  let iso = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  if (!hasTz) {
    const [dPart, tPart = "00:00:00"] = iso.split("T");
    iso = `${dPart}T${tPart}${getKyivOffsetString(dPart, tPart)}`;
  }
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && ts > 0 ? ts : undefined;
}

export function parseAlertsInUaSitrepOblasts(markdown: string, now = Date.now()): AlertRegion[] {
  if (!markdown || markdown.length < 100) return [];
  const startIdx = markdown.indexOf("## 3. CURRENT WARNING STATUS");
  if (startIdx < 0) return [];
  const after = markdown.slice(startIdx + "## 3. CURRENT WARNING STATUS".length);
  const nextSec = after.match(/\n## \d+\./);
  const sec3 = nextSec && typeof nextSec.index === "number" ? after.slice(0, nextSec.index) : after;

  const regions: AlertRegion[] = [];
  const lineRe = /^\*\*[^*\n]+\(([^)\n]+)\)\*\*\s*—\s*(.+)$/gmi;
  let m: RegExpExecArray | null;
  while ((m = lineRe.exec(sec3)) !== null) {
    const rawUkName = m[1].trim();
    const restLine = m[2].trim();
    if (!/(?:air raid alert|artillery shelling|urban fighting)\s+in effect/i.test(restLine)) continue;
    const key = normalizeAlertKey(rawUkName);
    if (!CANONICAL_UK_OBLAST_TITLES.has(key)) continue;
    const canonicalName =
      Object.values(OBLAST_KEY_TO_UK_TITLE).find((t) => t.toLowerCase() === key) ??
      (key === "м. київ" ? "м. Київ" : rawUkName);
    const isStandingOccupied = STANDING_OCCUPIED_ALERT_KEYS.has(key);
    const isRedMissile = !isStandingOccupied && /Alert level:\s*red\b|\bred\s*\(\s*missile/i.test(restLine);
    const isYellowDrone = !isStandingOccupied && /Alert level:\s*yellow\b|\byellow\s*\(\s*drone/i.test(restLine);
    const isArtillery = !isStandingOccupied && /artillery shelling/i.test(restLine);
    regions.push({
      id: key,
      name: canonicalName,
      active: true,
      type: canonicalName.includes("область") ? "oblast" : "city",
      updatedAt: now,
      alertLevel: isRedMissile ? "red" : isYellowDrone ? "yellow" : undefined,
      threatKind: isArtillery ? "artillery" : isRedMissile ? "missile" : isYellowDrone ? "drone" : "air_raid"
    });
  }
  return regions;
}

export function mergeAlertRegion(target: Map<string, AlertRegion>, incoming: AlertRegion): void {
  const key = normalizeAlertKey(incoming.name);
  const canonicalOblast = Object.values(OBLAST_KEY_TO_UK_TITLE).find((t) => t.toLowerCase() === key);
  const preferredName = canonicalOblast ?? incoming.name;
  const isStandingOccupied = STANDING_OCCUPIED_ALERT_KEYS.has(key);
  const existing = target.get(key);
  if (!existing) {
    target.set(key, {
      ...incoming,
      id: key,
      name: preferredName,
      alertLevel: isStandingOccupied ? undefined : incoming.alertLevel,
      threatKind: isStandingOccupied ? "air_raid" : incoming.threatKind
    });
    return;
  }
  const earliestStart =
    existing.startedAt && incoming.startedAt
      ? Math.min(existing.startedAt, incoming.startedAt)
      : existing.startedAt ?? incoming.startedAt;
  const mergedAlertLevel = isStandingOccupied
    ? undefined
    : existing.alertLevel === "red" || incoming.alertLevel === "red"
      ? "red"
      : existing.alertLevel ?? incoming.alertLevel;
  const existingRank = existing.threatKind ? THREAT_KIND_PRIORITY[existing.threatKind] ?? 0 : 0;
  const incomingRank = incoming.threatKind ? THREAT_KIND_PRIORITY[incoming.threatKind] ?? 0 : 0;
  const mergedThreatKind = isStandingOccupied
    ? "air_raid"
    : incomingRank >= existingRank
      ? incoming.threatKind ?? existing.threatKind
      : existing.threatKind ?? incoming.threatKind;
  const mergedDistricts = Array.from(
    new Set([...(existing.activeDistricts ?? []), ...(incoming.activeDistricts ?? [])])
  );
  target.set(key, {
    ...existing,
    name: canonicalOblast ?? existing.name,
    startedAt: earliestStart,
    changedAt: existing.changedAt || incoming.changedAt,
    updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
    alertLevel: mergedAlertLevel,
    threatKind: mergedThreatKind,
    ...(mergedDistricts.length > 0 ? { activeDistricts: mergedDistricts } : {})
  });
}
