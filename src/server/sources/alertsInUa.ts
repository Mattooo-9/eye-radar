import type { AlertFeedMetadata, AlertFeedStatus, AlertRegion } from "../domain/types.js";
import { lifecycleCleanupService, RETENTION_POLICY } from "../core/lifecyclePolicy.js";
import { findCityInText } from "./ukraineGeo.js";

/**
 * Canonical mapping from internal oblast key -> official Ukrainian oblast title
 * used when deriving parent oblast alert state from live UkraineAlarm v3 district triggers.
 */
const OBLAST_KEY_TO_UK_TITLE: Record<string, string> = {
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

const STANDING_OCCUPIED_ALERT_KEYS = new Set([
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

function normalizeAlertKey(name: string): string {
  const clean = name.trim().toLowerCase().replace(/\s+/g, " ");
  if (clean === "м. київ" || clean === "київ" || clean === "місто київ") return "м. київ";
  if (clean === "м. севастополь" || clean === "севастополь") return "севастополь";
  if (clean.startsWith("м. запоріжжя")) return "запорізька область";
  if (clean.startsWith("м. харків")) return "харківська область";
  if (clean.startsWith("м. миколаїв")) return "миколаївська область";
  return clean;
}

/**
 * Extracts active Ukrainian oblast/Kyiv alerts from Section 3 (`## 3. CURRENT WARNING STATUS`)
 * of the live https://alerts.in.ua/llm civil-defense SITREP. Strictly filters out Russian
 * cross-border territories (e.g. Rostovska oblast, Krasnodarskyi krai) via the canonical Ukraine whitelist.
 */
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

/**
 * Validates that a mirror's state table is actually updating (not frozen for days/weeks
 * like alerts.com.ua stuck on 2026-11-07) and filters out stale non-occupied regions (>24h old).
 */
export function filterFreshAlertsComUaStates(
  states: Array<{ id: number; name: string; alert: boolean; changed?: string | null }>,
  now = Date.now()
): { mirrorFresh: boolean; activeRegions: AlertRegion[] } {
  let newestChangedTs = 0;
  for (const st of states) {
    const ts = parseChangedTimestamp(st.changed);
    if (ts && ts > newestChangedTs) newestChangedTs = ts;
  }
  // If no state in the entire country changed within the last 72h, the mirror is frozen/dead
  const mirrorFresh = newestChangedTs > 0 && now - newestChangedTs <= 72 * 3600 * 1000;
  if (!mirrorFresh) {
    return { mirrorFresh: false, activeRegions: [] };
  }

  const activeRegions: AlertRegion[] = [];
  for (const st of states) {
    if (!st.alert || !st.name) continue;
    const key = normalizeAlertKey(st.name);
    const startedAt = parseChangedTimestamp(st.changed);
    // Reject stale (> 24h) active alerts on controlled territory (e.g. stuck м. Київ)
    if (!STANDING_OCCUPIED_ALERT_KEYS.has(key) && (!startedAt || now - startedAt > 24 * 3600 * 1000)) {
      continue;
    }
    activeRegions.push({
      id: key,
      name: st.name,
      active: true,
      type: st.name.includes("область") ? "oblast" : "city",
      updatedAt: now,
      changedAt: st.changed || undefined,
      startedAt
    });
  }
  return { mirrorFresh: true, activeRegions };
}

const THREAT_KIND_PRIORITY: Record<NonNullable<AlertRegion["threatKind"]>, number> = {
  missile: 4,
  artillery: 3,
  drone: 2,
  air_raid: 1
};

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

/**
 * After 3 minutes without a fresh confirmed response from an official alert source,
 * the feed transitions to status="stale" (unknown current state — NEVER an all-clear!).
 * The last confirmed alert set and its timestamp are strictly preserved until a new
 * official response supersedes them.
 */
export const ALERT_STALE_TTL_MS = RETENTION_POLICY.OFFICIAL_ALERT_SOURCE_STALE_MS;

const parseChangedTimestamp = (raw?: string | null): number | undefined => {
  if (!raw || typeof raw !== "string") return undefined;
  const iso = raw.includes("T") ? raw : `${raw.trim().replace(" ", "T")}+02:00`;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && ts > 0 ? ts : undefined;
};

export class AlertsInUaSource {
  private lastConfirmedAlerts = new Map<string, AlertRegion>();
  private hasBaseline = false;
  private lastAttemptAt = 0;
  private lastConfirmedAt = 0;
  private lastSource = "alerts.in.ua / ubilling";
  private consecutiveFailures = 0;
  private lastError: string | null = null;
  private readonly apiKey?: string;

  constructor(apiKey?: string) {
    this.apiKey = apiKey;
  }

  getStatus(now = Date.now()): AlertFeedStatus {
    if (this.lastConfirmedAt === 0) return "unavailable";
    if (now - this.lastConfirmedAt > ALERT_STALE_TTL_MS) return "stale";
    return "fresh";
  }

  isStale(now = Date.now()): boolean {
    return this.getStatus(now) !== "fresh";
  }

  getMetadata(now = Date.now()): AlertFeedMetadata {
    const status = this.getStatus(now);
    return {
      status,
      source: this.lastSource,
      sourceAvailable: this.lastConfirmedAt > 0 && this.consecutiveFailures === 0,
      stale: status !== "fresh",
      lastConfirmedAt: this.lastConfirmedAt > 0 ? this.lastConfirmedAt : null,
      updatedAt: this.lastConfirmedAt,
      lastAttemptAt: this.lastAttemptAt > 0 ? this.lastAttemptAt : null,
      consecutiveFailures: this.consecutiveFailures,
      lastError: this.lastError
    };
  }

  private commitConfirmedAlerts(next: Map<string, AlertRegion>, source: string, now: number): AlertRegion[] {
    const isStandingOccupied = (id: string, region?: AlertRegion): boolean => {
      if (STANDING_OCCUPIED_ALERT_KEYS.has(normalizeAlertKey(id))) return true;
      if (region?.startedAt && now - region.startedAt > 30 * 24 * 3600 * 1000) return true;
      return false;
    };

    if (this.hasBaseline) {
      for (const [id, region] of next.entries()) {
        if (!this.lastConfirmedAlerts.has(id) && !isStandingOccupied(id, region)) {
          void lifecycleCleanupService.recordOfficialAlertTransition({
            oblast: region.name,
            eventType: "alert_start",
            source,
            recordedAt: now
          });
        }
      }
      for (const [id, prevRegion] of this.lastConfirmedAlerts.entries()) {
        if (!next.has(id) && !isStandingOccupied(id, prevRegion)) {
          void lifecycleCleanupService.recordOfficialAlertTransition({
            oblast: prevRegion.name,
            eventType: "alert_clear",
            source,
            recordedAt: now
          });
        }
      }
    }
    this.hasBaseline = true;
    this.lastConfirmedAlerts = next;
    this.lastConfirmedAt = now;
    this.lastSource = source;
    this.consecutiveFailures = 0;
    this.lastError = null;
    return [...this.lastConfirmedAlerts.values()];
  }

  async fetchAlerts(now = Date.now()): Promise<AlertRegion[]> {
    // Cache confirmed response for 15 seconds to respect upstream rate limits
    if (this.lastConfirmedAt > 0 && now - this.lastConfirmedAt < 15_000) {
      return [...this.lastConfirmedAlerts.values()];
    }
    // Brief retry backoff on transient errors (5s) without clearing last confirmed state
    if (this.lastAttemptAt > 0 && now - this.lastAttemptAt < 5_000 && this.lastConfirmedAt < this.lastAttemptAt) {
      return [...this.lastConfirmedAlerts.values()];
    }
    this.lastAttemptAt = now;

    const errors: string[] = [];

    // 1. Try official API key if configured
    if (this.apiKey) {
      try {
        const response = await fetch("https://api.alerts.in.ua/v1/alerts/active.json", {
          headers: { Authorization: `Bearer ${this.apiKey}` },
          signal: AbortSignal.timeout(4500)
        });

        if (response.ok) {
          const data = (await response.json()) as {
            alerts?: Array<{
              location_title: string;
              location_type: string;
              started_at?: string | null;
              finished_at: string | null;
            }>;
          };
          const next = new Map<string, AlertRegion>();
          for (const item of data.alerts ?? []) {
            if (!item.finished_at) {
              const id = item.location_title.toLowerCase();
              const startedAt = parseChangedTimestamp(item.started_at);
              next.set(id, {
                id,
                name: item.location_title,
                active: true,
                type: item.location_type === "oblast" ? "oblast" : "raion",
                updatedAt: now,
                changedAt: item.started_at || undefined,
                startedAt
              });
            }
          }
          return this.commitConfirmedAlerts(next, "api.alerts.in.ua", now);
        }
        errors.push(`alerts.in.ua HTTP ${response.status}`);
      } catch (err) {
        errors.push(`alerts.in.ua ${err instanceof Error ? err.message : "network error"}`);
      }
    }

    // 2. Parallel 2-Mirror Official Siren Consensus Fusion:
    //    Query live ubilling.net.ua + siren.pp.ua SIMULTANEOUSLY and fuse confirmed states.
    //    alerts.com.ua is NOT unioned into live consensus because it frequently freezes for weeks
    //    (e.g. stuck м. Київ from 2026-11-07) — it is strictly kept as a freshness-gated last-resort fallback.
    type MirrorResult = { source: string; regions: AlertRegion[] };

    const pollUbilling = async (): Promise<MirrorResult> => {
      const response = await fetch("https://ubilling.net.ua/aerialalerts/", {
        headers: { "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness)" },
        signal: AbortSignal.timeout(6500)
      });
      if (!response.ok) throw new Error(`ubilling HTTP ${response.status}`);
      const data = (await response.json()) as { states?: Record<string, { alertnow: boolean; changed?: string }> };
      if (!data.states || typeof data.states !== "object") throw new Error("ubilling invalid payload");
      const regions: AlertRegion[] = [];
      for (const [regionName, info] of Object.entries(data.states)) {
        if (info.alertnow) {
          regions.push({
            id: normalizeAlertKey(regionName),
            name: regionName,
            active: true,
            type: regionName.includes("область") ? "oblast" : "city",
            updatedAt: now,
            changedAt: info.changed || undefined,
            startedAt: parseChangedTimestamp(info.changed)
          });
        }
      }
      return { source: "ubilling", regions };
    };

    const pollAlertsComUa = async (): Promise<MirrorResult> => {
      const response = await fetch("https://alerts.com.ua/api/states", {
        headers: { "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness)" },
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error(`alerts.com.ua HTTP ${response.status}`);
      const data = (await response.json()) as {
        states?: Array<{ id: number; name: string; alert: boolean; changed?: string | null }>;
      };
      if (!Array.isArray(data.states) || data.states.length === 0) throw new Error("alerts.com.ua invalid payload");
      const checked = filterFreshAlertsComUaStates(data.states, now);
      if (!checked.mirrorFresh) {
        throw new Error("alerts.com.ua frozen/stale (>72h without any update)");
      }
      return { source: "alerts.com.ua", regions: checked.activeRegions };
    };

    const pollSirenPpUa = async (): Promise<MirrorResult> => {
      const response = await fetch("https://siren.pp.ua/api/v3/alerts", {
        headers: { "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness)" },
        signal: AbortSignal.timeout(6500)
      });
      if (!response.ok) throw new Error(`siren.pp.ua HTTP ${response.status}`);
      const regionsRaw = (await response.json()) as Array<{
        regionId: string;
        regionType: string;
        regionName: string;
        lastUpdate?: string;
        activeAlerts?: Array<{
          regionId: string;
          type?: string;
          lastUpdate?: string;
          activeAlertLevels?: Array<{ alertLevel?: string }>;
        }>;
      }>;
      if (!Array.isArray(regionsRaw)) throw new Error("siren.pp.ua invalid payload");
      const regions: AlertRegion[] = [];
      const resolveAlertLevel = (alertsArr: NonNullable<(typeof regionsRaw)[number]["activeAlerts"]>): "red" | "yellow" | undefined => {
        for (const al of alertsArr) {
          const lvlStr = al.activeAlertLevels?.map((x) => (x.alertLevel || "").toLowerCase()).join(" ") || "";
          if (lvlStr.includes("red") || lvlStr.includes("critical") || lvlStr.includes("missile")) return "red";
        }
        return undefined;
      };
      for (const reg of regionsRaw) {
        if (!reg?.regionName || !Array.isArray(reg.activeAlerts)) continue;
        const airAlerts = reg.activeAlerts.filter((al) => al.type === "AIR");
        if (airAlerts.length === 0) continue;
        const sirenLevel = resolveAlertLevel(airAlerts);

        if (reg.regionType === "State") {
          const regionKey = normalizeAlertKey(reg.regionName);
          const effectiveLevel = STANDING_OCCUPIED_ALERT_KEYS.has(regionKey) ? undefined : sirenLevel;
          regions.push({
            id: regionKey,
            name: reg.regionName,
            active: true,
            type: reg.regionName.includes("область") ? "oblast" : "city",
            updatedAt: now,
            changedAt: reg.lastUpdate || undefined,
            startedAt: parseChangedTimestamp(reg.lastUpdate),
            alertLevel: effectiveLevel,
            threatKind: effectiveLevel === "red" ? "missile" : "air_raid"
          });
        } else if (reg.regionType === "District" || reg.regionType === "Community") {
          // Derive parent oblast for active (< 24h) district/community AIR alerts so long frontline
          // alerts (e.g. 16h Kramatorsk/Donetsk) and localized yellow drone sirens stay synchronized
          const freshestTs = Math.max(
            ...airAlerts.map((al) => Date.parse(al.lastUpdate || reg.lastUpdate || "") || 0)
          );
          if (freshestTs > 0 && now - freshestTs <= 24 * 3600 * 1000) {
            const place = findCityInText(reg.regionName);
            const parentTitle = place?.oblast ? OBLAST_KEY_TO_UK_TITLE[place.oblast.toLowerCase()] : undefined;
            if (parentTitle) {
              regions.push({
                id: normalizeAlertKey(parentTitle),
                name: parentTitle,
                active: true,
                type: "oblast",
                updatedAt: now,
                changedAt: reg.lastUpdate || undefined,
                startedAt: freshestTs,
                alertLevel: sirenLevel,
                threatKind: sirenLevel === "red" ? "missile" : "air_raid"
              });
            }
          }
        }
      }
      return { source: "siren.pp.ua", regions };
    };

    const pollVadimKlimenko = async (): Promise<MirrorResult> => {
      const response = await fetch("https://vadimklimenko.com/map/statuses.json", {
        headers: { "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness)" },
        signal: AbortSignal.timeout(6500)
      });
      if (!response.ok) throw new Error(`vadimklimenko HTTP ${response.status}`);
      const data = (await response.json()) as {
        version?: number;
        states?: Record<
          string,
          {
            enabled?: boolean;
            enabled_at?: string | null;
            disabled_at?: string | null;
            districts?: Record<
              string,
              { enabled?: boolean; enabled_at?: string | null; disabled_at?: string | null }
            >;
          }
        >;
      };
      if (typeof data.version !== "number" || !data.states || typeof data.states !== "object") {
        throw new Error("vadimklimenko invalid payload");
      }

      let newestEventTs = 0;
      const regions: AlertRegion[] = [];
      for (const [stateNameRaw, stateInfo] of Object.entries(data.states)) {
        if (!stateInfo || typeof stateInfo !== "object") continue;
        const stateName = stateNameRaw === "АР Крим" ? "Автономна Республіка Крим" : stateNameRaw;
        const stateKey = normalizeAlertKey(stateName);
        const stateStartedAt = parseChangedTimestamp(stateInfo.enabled_at);
        const stateDisabledAt = parseChangedTimestamp(stateInfo.disabled_at);
        if (stateStartedAt && stateStartedAt > newestEventTs) newestEventTs = stateStartedAt;
        if (stateDisabledAt && stateDisabledAt > newestEventTs) newestEventTs = stateDisabledAt;

        const activeDistricts: string[] = [];
        let freshestDistTs = 0;
        let freshestDistStr: string | undefined;
        if (stateInfo.districts && typeof stateInfo.districts === "object") {
          for (const [distName, distInfo] of Object.entries(stateInfo.districts)) {
            const dEn = parseChangedTimestamp(distInfo?.enabled_at);
            const dDis = parseChangedTimestamp(distInfo?.disabled_at);
            if (dEn && dEn > newestEventTs) newestEventTs = dEn;
            if (dDis && dDis > newestEventTs) newestEventTs = dDis;
            if (distInfo?.enabled && dEn && now - dEn <= 24 * 3600 * 1000) {
              activeDistricts.push(distName);
              if (dEn > freshestDistTs) {
                freshestDistTs = dEn;
                freshestDistStr = distInfo.enabled_at || undefined;
              }
            }
          }
        }

        if (stateInfo.enabled) {
          if (STANDING_OCCUPIED_ALERT_KEYS.has(stateKey) || (stateStartedAt && now - stateStartedAt <= 24 * 3600 * 1000)) {
            regions.push({
              id: stateKey,
              name: stateName,
              active: true,
              type: stateName.includes("область") ? "oblast" : "city",
              updatedAt: now,
              changedAt: stateInfo.enabled_at || undefined,
              startedAt: stateStartedAt,
              ...(activeDistricts.length > 0 ? { activeDistricts } : {})
            });
          }
        } else if (freshestDistTs > 0) {
          regions.push({
            id: stateKey,
            name: stateName,
            active: true,
            type: stateName.includes("область") ? "oblast" : "city",
            updatedAt: now,
            changedAt: freshestDistStr,
            startedAt: freshestDistTs,
            ...(activeDistricts.length > 0 ? { activeDistricts } : {})
          });
        }
      }

      if (newestEventTs === 0 || now - newestEventTs > 72 * 3600 * 1000) {
        throw new Error("vadimklimenko stale (>72h without updates)");
      }
      return { source: "vadimklimenko", regions };
    };

    const pollAlertsInUaLlm = async (): Promise<MirrorResult> => {
      const response = await fetch("https://alerts.in.ua/llm", {
        headers: { "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness; Non-Telegram)" },
        signal: AbortSignal.timeout(5500)
      });
      if (!response.ok) throw new Error(`alerts.in.ua/llm HTTP ${response.status}`);
      const md = await response.text();
      if (!md.includes("CURRENT WARNING STATUS")) {
        throw new Error("alerts.in.ua/llm missing warning status section");
      }
      return { source: "alerts.in.ua", regions: parseAlertsInUaSitrepOblasts(md, now) };
    };

    const mirrorResults = await Promise.allSettled([
      pollUbilling(),
      pollSirenPpUa(),
      pollVadimKlimenko(),
      pollAlertsInUaLlm()
    ]);
    const succeededSources: string[] = [];
    const fused = new Map<string, AlertRegion>();

    for (const res of mirrorResults) {
      if (res.status === "fulfilled") {
        succeededSources.push(res.value.source);
        for (const r of res.value.regions) {
          mergeAlertRegion(fused, r);
        }
      } else {
        errors.push(res.reason instanceof Error ? res.reason.message : String(res.reason));
      }
    }

    // Emergency fallback ONLY when both primary live mirrors fail (still freshness-gated!)
    if (succeededSources.length === 0) {
      try {
        const emergency = await pollAlertsComUa();
        succeededSources.push(emergency.source);
        for (const r of emergency.regions) {
          mergeAlertRegion(fused, r);
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    if (succeededSources.length > 0) {
      const sourceLabel =
        succeededSources.length > 1
          ? `consensus(${succeededSources.join("+")})`
          : succeededSources[0];
      return this.commitConfirmedAlerts(fused, sourceLabel, now);
    }

    // Upstream failure: NEVER wipe lastConfirmedAlerts (loss of connection != all-clear!).
    this.consecutiveFailures += 1;
    this.lastError = errors.join("; ") || "Official alert source unreachable";
    return [...this.lastConfirmedAlerts.values()];
  }

  getActiveAlerts(): AlertRegion[] {
    return [...this.lastConfirmedAlerts.values()];
  }

  getActiveAlertOblastNames(): string[] {
    return [...this.lastConfirmedAlerts.values()]
      .filter((a) => a.active)
      .map((a) => a.name);
  }

  getMissileThreatOblasts(): string[] {
    return [...this.lastConfirmedAlerts.values()]
      .filter((a) => {
        if (!a.active) return false;
        const key = normalizeAlertKey(a.name);
        if (STANDING_OCCUPIED_ALERT_KEYS.has(key)) return false;
        return a.alertLevel === "red" || a.threatKind === "missile";
      })
      .map((a) => a.name);
  }
}
