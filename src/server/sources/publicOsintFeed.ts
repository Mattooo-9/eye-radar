import { createUnifiedObservation, type UnifiedObservation } from "../domain/unifiedObservation.js";
import { haversineMeters } from "../domain/geo.js";
import type { TrackType } from "../domain/types.js";
import {
  parseOsintBulletin,
  parseOsintImpact,
  parseOsintText,
  type ParsedOsintImpact
} from "../ingest/osintParser.js";
import {
  calculateBearing,
  findCityInText,
  getNearestFrontlinePoint,
  isControlledUkraineLocation,
  isInsideUkraineGeo,
  registerDynamicCity,
  type GeoPoint
} from "./ukraineGeo.js";
import { intelligenceStore, type PersistedOsintBulletin } from "../db/intelligenceStore.js";
import { query, getPool } from "../db/pool.js";
import {
  classifyAirThreatSector,
  detectBlanketNationwideSiren,
  isActiveAirThreatBulletin,
  type CorroboratingBulletin,
  type ThermalCorroborationPoint
} from "../core/realDataClassifier.js";
import { parseAlertsInUaSitrep, type SitrepAirThreat, type UnresolvedSitrepPlace } from "./alertsSitrepParser.js";
import {
  isCitizenAirDefenseOrMilitaryReport,
  isProtectedDefenseInfrastructureText
} from "../domain/opsecGuard.js";
import { interpolateWindVectorIDW } from "./openMeteoWind.js";
import { isSafeExternalUrl } from "./privateIntelConnector.js";
import {
  computeCorridorKinematics,
  correlateCorridorSequence,
  extractCitedPrimaryOrigin,
  fuseConsensusThreats,
  getSourceLineageGroup,
  validatePublicWarningAuthenticity
} from "../core/dataQualityEngine.js";
import { fetchAllPublicThreatRelays } from "./publicThreatRelays.js";

export { isActiveAirThreatBulletin };

const ALERTS_IN_UA_SITREP_URL = "https://alerts.in.ua/llm";

interface NonTelegramWebFeed {
  id: string;
  label: string;
  url: string;
}

const OFFICIAL_WEB_RSS_FEEDS: NonTelegramWebFeed[] = [
  {
    id: "gov:Укрінформ",
    label: "Укрінформ (Державне агентство)",
    url: "https://www.ukrinform.ua/rss/block-lastnews"
  },
  {
    id: "gov:АрміяInform",
    label: "АрміяInform (Міноборони України)",
    url: "https://armyinform.com.ua/feed/"
  },
  {
    id: "gov:Суспільне",
    label: "Суспільне Мовлення",
    url: "https://suspilne.media/rss/all.rss"
  },
  {
    id: "web:Українська Правда",
    label: "Українська Правда",
    url: "https://www.pravda.com.ua/rss/view_news/"
  },
  {
    id: "web:Еспресо",
    label: "Еспресо",
    url: "https://espreso.tv/rss"
  },
  {
    id: "web:24 Канал",
    label: "24 Канал (Новини)",
    url: "https://24tv.ua/rss/all.xml"
  },
  {
    id: "web:Цензор.НЕТ",
    label: "Цензор.НЕТ",
    url: "https://censor.net/includes/news_uk.xml"
  },
  {
    id: "web:УНІАН",
    label: "УНІАН (Оперативні новини)",
    url: "https://rss.unian.net/site/news_ukr.rss"
  },
  {
    id: "web:LIGA.net",
    label: "LIGA.net",
    url: "https://news.liga.net/ua/all/rss.xml"
  },
  {
    id: "web:NV.ua",
    label: "NV.ua (Новое Время)",
    url: "https://nv.ua/ukr/rss/all.xml"
  },
  {
    id: "gov:Мілітарний",
    label: "Мілітарний (Оборонний портал)",
    url: "https://mil.in.ua/uk/feed/"
  },
  {
    id: "gov:Інтерфакс-Україна",
    label: "Інтерфакс-Україна (Офіційна стрічка)",
    url: "https://interfax.com.ua/news/last.rss"
  },
  {
    id: "web:РБК-Україна",
    label: "РБК-Україна (Оперативна стрічка)",
    url: "https://www.rbc.ua/static/rss/ukrnet.strong.ukr.rss.xml"
  },
  {
    id: "web:ТСН",
    label: "ТСН (Оперативні зведення)",
    url: "https://tsn.ua/rss/full.rss"
  },
  {
    id: "web:Радіо Свобода",
    label: "Радіо Свобода Україна",
    url: "https://www.radiosvoboda.org/api/zrqiteuuir"
  },
  {
    id: "web:LB.ua",
    label: "LB.ua (Лівий берег)",
    url: "https://lb.ua/rss/ukr/news.xml"
  },
  {
    id: "web:Главком",
    label: "Главком",
    url: "https://glavcom.ua/xml/rss.xml"
  },
  {
    id: "web:ZAXID.NET",
    label: "ZAXID.NET (Західний регіон)",
    url: "https://zaxid.net/rss/all.xml"
  },
  {
    id: "web:Дзеркало тижня",
    label: "Дзеркало тижня (ZN.UA)",
    url: "https://zn.ua/ukr/rss/full.rss"
  },
  {
    id: "web:Фокус Україна",
    label: "Фокус Україна (Оперативна стрічка)",
    url: "https://focus.ua/uk/modules/rss.php"
  },
  {
    id: "web:Накипіло (Харків)",
    label: "Накипіло (Харківський регіон)",
    url: "https://nakypilo.ua/feed/"
  },
  {
    id: "web:Кордон.Медіа (Суми)",
    label: "Кордон.Медіа (Північний кордон / Суми)",
    url: "https://kordon.org.ua/feed/"
  },
  {
    id: "web:УНН",
    label: "УНН (Українські Національні Новини)",
    url: "https://unn.ua/rss/news_uk.xml"
  },
  {
    id: "web:Телеграф Україна",
    label: "Телеграф Україна (Моніторинг)",
    url: "https://telegraf.com.ua/ukr/rss/"
  },
  {
    id: "web:Думська (Одеса)",
    label: "Думська (Одеський регіон / Чорне море)",
    url: "https://dumskaya.net/rssnews/"
  },
  {
    id: "web:18000 (Черкаси)",
    label: "18000 (Черкаський регіон)",
    url: "https://18000.com.ua/feed/"
  },
  {
    id: "web:ЧЕline (Чернігів)",
    label: "ЧЕline (Чернігівський регіон)",
    url: "https://cheline.com.ua/feed"
  },
  {
    id: "web:057.ua (Харків)",
    label: "057.ua (Харківський регіон)",
    url: "https://www.057.ua/rss"
  },
  {
    id: "web:056.ua (Дніпро)",
    label: "056.ua (Дніпропетровський регіон)",
    url: "https://www.056.ua/rss"
  },
  {
    id: "web:048.ua (Одеса)",
    label: "048.ua (Одеський регіон)",
    url: "https://www.048.ua/rss"
  },
  {
    id: "web:061.ua (Запоріжжя)",
    label: "061.ua (Запорізький регіон)",
    url: "https://www.061.ua/rss"
  },
  {
    id: "web:Обозреватель",
    label: "Обозреватель (Оперативна стрічка)",
    url: "https://www.obozrevatel.com/ukr/rss.xml"
  },
  {
    id: "web:Новинарня",
    label: "Новинарня (Військова хроніка)",
    url: "https://novynarnia.com/feed/"
  },
  {
    id: "web:Факти ICTV",
    label: "Факти ICTV (Новини)",
    url: "https://fakty.com.ua/ua/feed/"
  },
  {
    id: "web:МОСТ (Херсон)",
    label: "МОСТ (Херсонський регіон)",
    url: "https://most.ks.ua/feed/"
  },
  {
    id: "web:Kolo.news (Полтава)",
    label: "Kolo.news (Полтавський регіон)",
    url: "https://kolo.news/rss"
  },
  {
    id: "web:Всім (Хмельницький)",
    label: "Всім (Хмельницький регіон)",
    url: "https://vsim.ua/rss"
  },
  {
    id: "web:ZPRZ.CITY (Запоріжжя)",
    label: "ZPRZ.CITY (Запорізький регіон)",
    url: "https://zprz.city/rss"
  },
  {
    id: "web:Вежа (Вінниця)",
    label: "Вежа (Вінницький регіон)",
    url: "https://vezha.ua/feed/"
  },
  {
    id: "web:Гречка (Кропивницький)",
    label: "Гречка (Кіровоградський регіон)",
    url: "https://gre4ka.info/feed/"
  }
];

const UKRAINE_ALARM_V3_URL = "https://siren.pp.ua/api/v3/alerts";

const OCCUPIED_STANDING_ALERT_REGIONS = new Set([
  "9999", // Crimea
  "16",   // Luhansk oblast
  "49",   // Kalmiuskyi
  "51",   // Horlivskyi
  "52",   // Mariupolskyi
  "53",   // Donetskyi
  "54",   // Bakhmutskyi
  "55",   // Volnovaskyi
  "145",  // Polohivskyi
  "146",  // Vasylivskyi
  "147",  // Berdianskyi
  "148"   // Melitopolskyi
]);

interface UkraineAlarmActiveAlert {
  regionId: string;
  regionType: "State" | "District" | "Community";
  type: "AIR" | "ARTILLERY" | "URBAN_FIGHTS" | "CHEMICAL" | "NUCLEAR" | string;
  lastUpdate: string;
  activeAlertLevels?: Array<{ alertLevel?: string; createdAt?: string }>;
}

interface UkraineAlarmRegionEntry {
  regionId: string;
  regionType: "State" | "District" | "Community";
  regionName: string;
  lastUpdate: string;
  activeAlerts?: UkraineAlarmActiveAlert[];
}

function computeInwardThreatHeading(lat: number, lon: number, explicitHeading?: number): number {
  const nearestFront = getNearestFrontlinePoint(lat, lon);
  const nearRfBorder = lat > 49.0 && lon > 33.0 && nearestFront.distKm < 80;
  if (typeof explicitHeading === "number" && Number.isFinite(explicitHeading)) {
    const norm = ((Math.round(explicitHeading) % 360) + 360) % 360;
    // Hostile targets right along the NE RF border never fly 20°..135° back into RF
    if (!(nearRfBorder && norm >= 20 && norm <= 135)) {
      return norm;
    }
  }
  let heading: number;
  if (nearestFront.distKm < 145) {
    heading = calculateBearing(nearestFront.lat, nearestFront.lon, lat, lon);
  } else if (lat >= 49.25) {
    // Northern / Northeastern / Central axis (from Kursk/Bryansk/Belgorod launch sector inward)
    heading = calculateBearing(51.65, 36.45, lat, lon);
  } else {
    // Southern / Central-West axis (from Crimea / Primorsko-Akhtarsk launch sector inward)
    heading = calculateBearing(45.65, 35.25, lat, lon);
  }
  if (nearRfBorder && heading >= 20 && heading <= 135) {
    heading = (heading + 180) % 360;
  }
  return Math.round(heading);
}

interface DistrictWaveNode {
  place: GeoPoint;
  freshestTs: number;
  alertType: string;
}

function shortestAngleDiffDeg(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
}

/**
 * Computes the empirical threat-wave heading from consecutive district alert activations.
 * Enforces strict frontline-inward consistency so simultaneous alerts in unrelated oblasts
 * NEVER produce backward headings pointing toward occupied territory or RF.
 */
function computeEmpiricalWaveVector(
  current: DistrictWaveNode,
  allDistricts: DistrictWaveNode[],
  defaultSpeedMs: number
): { headingDeg: number; speedMs: number; impliedSpeedMs?: number; crossOblast?: boolean; upstreamCity?: string } {
  const inwardHeading = computeInwardThreatHeading(current.place.lat, current.place.lon);
  const currFrontDistKm = getNearestFrontlinePoint(current.place.lat, current.place.lon).distKm;

  let bestScore = Infinity;
  let bestCandidate: { headingDeg: number; impliedSpeedMs: number; crossOblast: boolean; upstreamCity: string } | null = null;

  for (const prev of allDistricts) {
    if (prev === current) continue;
    // Never correlate mismatched alert categories (e.g. Zaporizhzhia AIR siren vs Nikopol ARTILLERY alert)
    if (prev.alertType !== "AIR" || current.alertType !== "AIR") continue;
    const dtSec = (current.freshestTs - prev.freshestTs) / 1000;
    if (dtSec < 120 || dtSec > 45 * 60) continue; // 2 min .. 45 min wave progression window

    const distM = haversineMeters(prev.place.lat, prev.place.lon, current.place.lat, current.place.lon);
    if (distM < 20_000 || distM > 220_000) continue; // 20 km .. 220 km realistic district hop

    const impliedSpeedMs = distM / dtSec;
    if (impliedSpeedMs < 22 || impliedSpeedMs > 250) continue; // 80..900 km/h aerial corridor

    // Strict frontline & forward-sector bounds prevent unrelated sirens from flipping targets eastward/back into RF
    const prevFrontDistKm = getNearestFrontlinePoint(prev.place.lat, prev.place.lon).distKm;
    if (prevFrontDistKm > currFrontDistKm + 25) {
      continue;
    }

    const bearing = Math.round(calculateBearing(prev.place.lat, prev.place.lon, current.place.lat, current.place.lon));
    if (shortestAngleDiffDeg(bearing, inwardHeading) > 78) {
      continue;
    }

    const isCrossOblast =
      Boolean(prev.place.oblast && current.place.oblast && prev.place.oblast.toLowerCase() !== current.place.oblast.toLowerCase()) &&
      distM >= 100_000;
    const anglePenalty = shortestAngleDiffDeg(bearing, inwardHeading) * 600;
    const score = distM + dtSec * 15 + anglePenalty;
    if (score < bestScore) {
      bestScore = score;
      bestCandidate = {
        headingDeg: bearing,
        impliedSpeedMs: Math.round(impliedSpeedMs),
        crossOblast: isCrossOblast,
        upstreamCity: prev.place.nameUk
      };
    }
  }

  if (bestCandidate) {
    return {
      headingDeg: bestCandidate.headingDeg,
      speedMs: defaultSpeedMs,
      impliedSpeedMs: bestCandidate.impliedSpeedMs,
      crossOblast: bestCandidate.crossOblast,
      upstreamCity: bestCandidate.upstreamCity
    };
  }

  return {
    headingDeg: inwardHeading,
    speedMs: defaultSpeedMs
  };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function readResponseTextCapped(res: Response, maxBytes = 131_072): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    const full = await res.text();
    return full.length > maxBytes ? full.slice(0, maxBytes) : full;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(take === value.byteLength ? value : value.subarray(0, take));
      total += take;
      if (total >= maxBytes) break;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

export interface PublicFeedDiagnostic {
  id: string;
  label: string;
  status: "live" | "empty" | "error" | "pending";
  httpStatus: number | null;
  lastAttemptAt: number;
  lastSuccessAt: number;
  recordsCount: number;
  lastError: string | null;
}

/**
 * Non-Telegram Departmental, State Civil-Defense & Public Web Bulletin Adapter.
 *
 * Telegram channels and chats (t.me / telegram.org) are strictly disconnected.
 * Ingests official district/community civil-defense threat telemetry (UkraineAlarm v3 / ДСНС / ОВА),
 * official Ukrainian state & defense agency RSS feeds (Укрінформ, АрміяInform, Суспільне),
 * and optional non-Telegram JSON endpoints configured via PUBLIC_OSINT_URL.
 */
export class PublicOsintFeedSource {
  private pendingImpactEvents: Array<ParsedOsintImpact & { id: string; channel: string }> = [];
  private seenImpactRefs = new Set<string>();
  private activeAlertOblasts = new Set<string>();
  private activeAlertOblastFreshAt = 0;
  private lastRssPollAt = Date.now() - 25_500;
  private rssSweepInFlight = false;
  private cachedChronologyDispatches: Array<{ text: string; publishedAt: number }> = [];
  private recentCorroboratingBulletins: CorroboratingBulletin[] = [];
  private thermalHotspots: ThermalCorroborationPoint[] = [];
  private liveFrontlinePoints: Array<{ lat: number; lon: number }> = [];
  private liveWindSamples: Array<{ lat: number; lon: number; speedKmh: number; directionDeg: number }> = [];
  private lastConfirmedAlarmObs: UnifiedObservation[] = [];
  private lastConfirmedAlarmAt = 0;
  private lastSitrepPollAt = 0;
  private cachedSitrepActiveThreats: SitrepAirThreat[] = [];
  private cachedSitrepAirForceMessages: SitrepAirThreat[] = [];
  private lockedApproachHeadings = new Map<string, { heading: number; lockedAt: number }>();
  private sitrepCanonicalIds = new Map<string, { objectId: string; updatedAt: number }>();
  private feedDiagnostics = new Map<string, PublicFeedDiagnostic>();
  private dynamicGeoLookupInFlight = false;
  private lastDynamicGeoLookupAt = 0;
  private dynamicGeoMissCache = new Map<string, number>();

  constructor() {
    this.feedDiagnostics.set("gov:ukrainealarm_v3", {
      id: "gov:ukrainealarm_v3",
      label: "UkraineAlarm v3 (ДСНС / ОВА)",
      status: "pending",
      httpStatus: null,
      lastAttemptAt: 0,
      lastSuccessAt: 0,
      recordsCount: 0,
      lastError: null
    });
    this.feedDiagnostics.set("gov:alerts.in.ua_sitrep", {
      id: "gov:alerts.in.ua_sitrep",
      label: "alerts.in.ua / ПС ЗСУ (Реальні повітряні цілі)",
      status: "pending",
      httpStatus: null,
      lastAttemptAt: 0,
      lastSuccessAt: 0,
      recordsCount: 0,
      lastError: null
    });
    for (const relay of [
      { id: "relay:neptun.in.ua", label: "neptun.in.ua (Відкрите реле загроз)" },
      { id: "relay:mapa.ua", label: "mapa.ua (Відкрите реле загроз)" },
      { id: "relay:ua-alert.online", label: "ua-alert.online (Відкрите реле загроз)" }
    ]) {
      this.feedDiagnostics.set(relay.id, {
        id: relay.id,
        label: relay.label,
        status: "pending",
        httpStatus: null,
        lastAttemptAt: 0,
        lastSuccessAt: 0,
        recordsCount: 0,
        lastError: null
      });
    }
    for (const feed of OFFICIAL_WEB_RSS_FEEDS) {
      this.feedDiagnostics.set(feed.id, {
        id: feed.id,
        label: feed.label,
        status: "pending",
        httpStatus: null,
        lastAttemptAt: 0,
        lastSuccessAt: 0,
        recordsCount: 0,
        lastError: null
      });
    }
  }

  getFeedDiagnostics(): PublicFeedDiagnostic[] {
    return Array.from(this.feedDiagnostics.values());
  }

  private recordFeedResult(
    id: string,
    label: string,
    result: { ok: boolean; httpStatus: number | null; recordsCount: number; error?: string | null; now: number }
  ): void {
    const prev = this.feedDiagnostics.get(id);
    this.feedDiagnostics.set(id, {
      id,
      label,
      status: !result.ok ? "error" : result.recordsCount > 0 ? "live" : "empty",
      httpStatus: result.httpStatus,
      lastAttemptAt: result.now,
      lastSuccessAt: result.ok ? result.now : (prev?.lastSuccessAt ?? 0),
      recordsCount: result.ok ? result.recordsCount : 0,
      lastError: result.ok ? null : (result.error || `HTTP ${result.httpStatus ?? 0}`)
    });
  }

  /**
   * Purges any legacy Telegram-sourced bulletins, mislabeled RSS feeds, aftermath/non-threat news,
   * and stale mirror-flapping alert history from Neon PostgreSQL on startup,
   * then loads only strictly validated active air-defense bulletins.
   */
  async hydrateFromDb(): Promise<number> {
    try {
      const pool = getPool();
      if (pool) {
        // Run cleanup DELETE queries asynchronously so server boot & /health never stall waiting for DB maintenance
        void (async () => {
          await query(
            `DELETE FROM osint_bulletins
             WHERE (channel NOT LIKE 'gov:%' AND channel NOT LIKE 'web:%')
                OR channel = 'gov:Повітряні Сили (24)'`
          ).catch(() => {});
          await query(
            `DELETE FROM osint_bulletins
             WHERE text ~* '(учх|червон[а-яіїєґ]* хрест|постраждал|загиб|поранен|пошкоджен|зруйнован|посол|криволап|гордість|бібліотек|відреагував|розкрив|наслідк|через.*атак|через.*удар|внаслідок|унаслідок|оновлено|уточнено|— головне|\\(відео\\)|хвиля запоріжжя)'`
          ).catch(() => {});
          await query(
            `DELETE FROM official_alert_history
             WHERE lower(oblast) IN ('севастополь', 'м. севастополь', 'автономна республіка крим', 'луганська область')
                OR (source LIKE '%alerts.com.ua%' AND lower(oblast) LIKE '%київ%')`
          ).catch(() => {});
          await query(
            `DELETE FROM track_history_snapshots
             WHERE tracks_json::text LIKE '%osint-consensus-kyiv%'
                OR tracks_json::text LIKE '%УЧХ допомагав%'`
          ).catch(() => {});
        })();
      }
      intelligenceStore.clearMemoryBulletins();
      const persisted = await intelligenceStore.loadRecentBulletins(60 * 60 * 1000);
      // Filter memory cache strictly to valid active air-defense/siren records
      const clean = persisted.filter(
        (p) =>
          (p.channel.startsWith("gov:") || p.channel.startsWith("web:")) &&
          (p.channel.includes("тривоги районів") ||
            p.channel.includes("Повітряні сили") ||
            isActiveAirThreatBulletin(p.text))
      );
      intelligenceStore.clearMemoryBulletins();
      if (clean.length > 0) {
        await intelligenceStore.saveBulletins(clean);
      }
      return clean.length;
    } catch {
      return 0;
    }
  }

  drainImpactEvents(): Array<ParsedOsintImpact & { id: string; channel: string }> {
    const out = this.pendingImpactEvents;
    this.pendingImpactEvents = [];
    return out;
  }

  getChannelSummary(): {
    totalChannels: number;
    respondingChannels: number;
    activeBulletins: number;
    telegramScrapingDisabled: boolean;
  } {
    return {
      totalChannels: 0,
      respondingChannels: 0,
      activeBulletins: this.getLiveFeed(30).length,
      telegramScrapingDisabled: true
    };
  }

  getLiveFeed(limit = 25): Array<PersistedOsintBulletin & { channelLabel: string }> {
    return intelligenceStore
      .getLatestFeedItems(limit * 2)
      .filter(
        (b) =>
          (b.channel.startsWith("gov:") || b.channel.startsWith("web:")) &&
          !isProtectedDefenseInfrastructureText(b.text)
      )
      .slice(0, limit)
      .map((b) => {
        // OPSEC: strip coordinates if text mentions air-defense shootdowns/interceptions
        const redactCoords = isCitizenAirDefenseOrMilitaryReport("", b.text);
        return {
          ...b,
          lat: redactCoords ? undefined : b.lat,
          lon: redactCoords ? undefined : b.lon,
          channelLabel: b.channel.replace(/^(gov|web):/i, "")
        };
      });
  }

  setActiveAlertOblasts(oblasts: string[]): void {
    this.activeAlertOblasts = new Set(
      oblasts.map((o) => o.toLowerCase().replace("область", "").replace("обл.", "").trim())
    );
    this.activeAlertOblastFreshAt = Date.now();
  }

  setThermalHotspots(points: ThermalCorroborationPoint[]): void {
    this.thermalHotspots = points.slice(0, 80);
  }

  setLiveFrontlinePoints(points: Array<{ lat: number; lon: number }>): void {
    if (Array.isArray(points) && points.length > 0) {
      this.liveFrontlinePoints = points.slice(0, 300);
    }
  }

  setLiveWindSamples(samples: Array<{ lat: number; lon: number; speedKmh: number; directionDeg: number }>): void {
    if (Array.isArray(samples) && samples.length > 0) {
      this.liveWindSamples = samples.slice(0, 16);
    }
  }

  private getNearestLiveFrontline(lat: number, lon: number): { lat: number; lon: number; distKm: number } {
    if (this.liveFrontlinePoints.length > 0) {
      let best = this.liveFrontlinePoints[0];
      let minM = Infinity;
      for (const pt of this.liveFrontlinePoints) {
        const d = haversineMeters(lat, lon, pt.lat, pt.lon);
        if (d < minM) {
          minM = d;
          best = pt;
        }
      }
      return { lat: best.lat, lon: best.lon, distKm: minM / 1000 };
    }
    return getNearestFrontlinePoint(lat, lon);
  }

  private getWindAt(lat: number, lon: number): { speedKmh: number; directionDeg: number } | null {
    return interpolateWindVectorIDW(lat, lon, this.liveWindSamples);
  }

  hasFreshSitrep(now = Date.now()): boolean {
    const diag = this.feedDiagnostics.get("gov:alerts.in.ua_sitrep");
    return Boolean(diag && diag.lastSuccessAt > 0 && now - diag.lastSuccessAt < 60_000);
  }

  private scheduleDynamicPlaceLookup(places: UnresolvedSitrepPlace[], now: number): void {
    if (process.env.NODE_ENV === "test" || this.dynamicGeoLookupInFlight) return;
    if (now - this.lastDynamicGeoLookupAt < 2_000) return;

    const candidate = places.find((p) => {
      const qKey = (p.nameUk || p.nameEn || "").trim().toLowerCase();
      if (qKey.length < 3) return false;
      const missedAt = this.dynamicGeoMissCache.get(qKey);
      return !missedAt || now - missedAt >= 30 * 60_000;
    });
    if (!candidate) return;

    const queryName = (candidate.nameUk || candidate.nameEn).trim();
    const qKey = queryName.toLowerCase();
    this.dynamicGeoLookupInFlight = true;
    this.lastDynamicGeoLookupAt = now;

    void (async () => {
      try {
        const lang = candidate.nameUk ? "uk" : "en";
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(queryName)}&count=5&language=${lang}&format=json&countryCode=UA`;
        const res = await fetch(url, {
          headers: { "User-Agent": "EyeRadar/5.0 (Civil Airspace Awareness)" },
          signal: AbortSignal.timeout(4000)
        });
        if (!res.ok) {
          this.dynamicGeoMissCache.set(qKey, Date.now());
          return;
        }
        const data = (await res.json()) as {
          results?: Array<{
            name?: string;
            latitude?: number;
            longitude?: number;
            country_code?: string;
            admin1?: string;
            population?: number;
          }>;
        };
        const uaResults = (data.results ?? []).filter(
          (r) =>
            r.country_code === "UA" &&
            typeof r.latitude === "number" &&
            typeof r.longitude === "number" &&
            isControlledUkraineLocation(r.latitude, r.longitude)
        );
        if (uaResults.length === 0) {
          this.dynamicGeoMissCache.set(qKey, Date.now());
          return;
        }
        const oblastHintStem = candidate.oblastHint?.toLowerCase().slice(0, 4);
        const hintMatched = oblastHintStem
          ? uaResults.filter((r) => (r.admin1 || "").toLowerCase().includes(oblastHintStem))
          : [];
        const pool = hintMatched.length > 0 ? hintMatched : uaResults;
        pool.sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
        const best = pool[0];
        const oblastClean = candidate.oblastHint
          ? candidate.oblastHint.charAt(0).toUpperCase() + candidate.oblastHint.slice(1)
          : undefined;
        const ok = registerDynamicCity(`dyn_${qKey}`, {
          name: candidate.nameEn || best.name || queryName,
          nameUk: candidate.nameUk || best.name || queryName,
          lat: Number(best.latitude!.toFixed(4)),
          lon: Number(best.longitude!.toFixed(4)),
          oblast: oblastClean
        });
        if (!ok) {
          this.dynamicGeoMissCache.set(qKey, Date.now());
        }
      } catch {
        this.dynamicGeoMissCache.set(qKey, Date.now());
      } finally {
        this.dynamicGeoLookupInFlight = false;
      }
    })();
  }

  /**
   * Live alerts.in.ua §4 THREAT ACTIVITY + fresh (<= 10 min) §6 minute-by-minute Air Force waypoint dispatches,
   * gated by realistic weapon-class flight lifetimes (KAB <= 8 min, Missile <= 10 min, Jet UAV <= 15 min, Prop UAV <= 22 min)
   * and currently active official oblast sirens.
   */
  private getLiveSitrepTargets(now: number): SitrepAirThreat[] {
    const getMaxAgeMs = (t: SitrepAirThreat, isSec6 = false): number => {
      if (t.trackType === "bomb") return 10 * 60_000;
      if (t.trackType === "munition") return 14 * 60_000;
      const isJetThreat = /реактив|jet|герань-?3|герань-?5|geran-?3|geran-?5|shahed-?238/iu.test(
        `${t.modelUk} ${t.rawText}`
      );
      if (isSec6) return isJetThreat ? 25 * 60_000 : 35 * 60_000;
      return 38 * 60_000;
    };

    const sec4Fresh = this.cachedSitrepActiveThreats.filter(
      (t) =>
        t.isTrackedTarget &&
        now - t.publishedAt <= getMaxAgeMs(t, false) &&
        this.isPlaceInActiveOblast(t.place, now)
    );

    // Fresh §6 Air Force dispatches (<= 22 min), newest-first, deduplicated per-location (<= 15 km & same trackType)
    // so a brand-new 15:03 dispatch ALWAYS supersedes a stale 14:43 dispatch at the same settlement!
    const sec6Raw = this.cachedSitrepAirForceMessages
      .filter(
        (m) =>
          m.isTrackedTarget &&
          now - m.publishedAt <= getMaxAgeMs(m, true) &&
          this.isPlaceInActiveOblast(m.place, now)
      )
      .sort((a, b) => b.publishedAt - a.publishedAt);
    const sec6Fresh: SitrepAirThreat[] = [];
    for (const s6 of sec6Raw) {
      const shadowedByNewerSameCity = sec6Fresh.some(
        (newer) =>
          newer.trackType === s6.trackType &&
          haversineMeters(newer.place.lat, newer.place.lon, s6.place.lat, s6.place.lon) <= 15_000
      );
      if (!shadowedByNewerSameCity) {
        sec6Fresh.push(s6);
      }
    }

    const combined: SitrepAirThreat[] = [];
    for (const s4 of sec4Fresh) {
      const supersededByNewerSec6 = sec6Fresh.some(
        (s6) =>
          s6.publishedAt > s4.publishedAt + 90_000 &&
          haversineMeters(s4.place.lat, s4.place.lon, s6.place.lat, s6.place.lon) <= 22_000
      );
      if (!supersededByNewerSec6) {
        combined.push(s4);
      }
    }

    for (const s6 of sec6Fresh) {
      const duplicateOfFreshSec4 = combined.some(
        (c) =>
          c.trackType === s6.trackType &&
          Math.abs(c.publishedAt - s6.publishedAt) <= 90_000 &&
          haversineMeters(c.place.lat, c.place.lon, s6.place.lat, s6.place.lon) <= 8_000
      );
      if (!duplicateOfFreshSec4) {
        combined.push(s6);
      }
    }

    return combined;
  }

  private isCoveredByLiveSitrep(lat: number, lon: number, now: number, radiusM = 25_000): boolean {
    return this.getLiveSitrepTargets(now).some(
      (t) => haversineMeters(lat, lon, t.place.lat, t.place.lon) < radiusM
    );
  }

  private isPlaceInActiveOblast(place: GeoPoint, now: number): boolean {
    // Only enforce cross-check when official alerts.in.ua feed was updated recently (< 3 min)
    if (this.activeAlertOblastFreshAt === 0 || now - this.activeAlertOblastFreshAt > 180_000) {
      return true;
    }
    if (this.activeAlertOblasts.size === 0) {
      return false;
    }
    const oblastEnToUkStem: Record<string, string[]> = {
      kyiv: ["київ"],
      kharkiv: ["харків"],
      odesa: ["одес"],
      dnipropetrovsk: ["дніпро"],
      zaporizhzhia: ["запорі"],
      lviv: ["львів"],
      mykolaiv: ["микола"],
      donetsk: ["донец"],
      luhansk: ["луган"],
      kherson: ["херсон"],
      vinnytsia: ["вінниц"],
      poltava: ["полтав"],
      chernihiv: ["чернігів"],
      cherkasy: ["черкас"],
      zhytomyr: ["житомир"],
      sumy: ["сум"],
      khmelnytskyi: ["хмельниц"],
      chernivtsi: ["чернів"],
      rivne: ["рівн"],
      kirovohrad: ["кіровоград", "кропивниц"],
      "ivano-frankivsk": ["івано-франків"],
      ternopil: ["терноп"],
      volyn: ["волин"],
      zakarpattia: ["закарпат"]
    };
    const key = (place.oblast || "").toLowerCase();
    const stems = oblastEnToUkStem[key];
    if (!stems) return true;
    for (const active of this.activeAlertOblasts) {
      if (stems.some((s) => active.includes(s))) {
        return true;
      }
    }
    return false;
  }

  async fetchPublicOsintObservations(): Promise<UnifiedObservation[]> {
    const now = Date.now();
    const bestByKey = new Map<string, UnifiedObservation>();
    const toPersist: PersistedOsintBulletin[] = [];

    // 0 + 1 Parallel Fetch: alerts.in.ua/llm SITREP + UkraineAlarm v3 district threat API
    // Run concurrently (~250-500ms total) so cold-boot & poll cadence stay fast without sequential stalls.
    const shouldPollSitrep = now - this.lastSitrepPollAt >= 5_500;
    if (shouldPollSitrep) {
      this.lastSitrepPollAt = now;
    }
    const sitrepFetchPromise = shouldPollSitrep
      ? fetch(ALERTS_IN_UA_SITREP_URL, {
          headers: { "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness; Non-Telegram)" },
          signal: AbortSignal.timeout(4500)
        })
      : null;
    const alarmFetchPromise = fetch(UKRAINE_ALARM_V3_URL, {
      headers: { "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness; Non-Telegram)" },
      signal: AbortSignal.timeout(4500)
    });
    const [sitrepOutcome, alarmOutcome, relaysOutcome] = await Promise.allSettled([
      sitrepFetchPromise ?? Promise.resolve(null),
      alarmFetchPromise,
      fetchAllPublicThreatRelays(now)
    ]);

    if (shouldPollSitrep) {
      try {
        if (sitrepOutcome.status === "fulfilled" && sitrepOutcome.value) {
          const sitrepRes = sitrepOutcome.value;
          if (sitrepRes.ok) {
            const md = await readResponseTextCapped(sitrepRes, 1_048_576);
            // Reject HTTP 200 Cloudflare challenges, HTML errors, or truncated payloads so they never wipe live tracks!
            const looksValidSitrep =
              md.length >= 200 &&
              (md.includes("## 4. THREAT ACTIVITY") || md.includes("CURRENT WARNING STATUS"));
            if (!looksValidSitrep) {
              throw new Error("alerts.in.ua/llm invalid or challenge HTML payload");
            }
            const parsed = parseAlertsInUaSitrep(md, now);
            if (parsed.unresolvedPlaces && parsed.unresolvedPlaces.length > 0) {
              this.scheduleDynamicPlaceLookup(parsed.unresolvedPlaces, now);
            }
            this.cachedSitrepActiveThreats = parsed.activeThreats.filter(
              (t) => now - t.publishedAt <= 40 * 60 * 1000
            );
            this.cachedSitrepAirForceMessages = parsed.airForceMessages.filter(
              (t) => now - t.publishedAt <= 2 * 3600 * 1000
            );

            // Ingest fresh live incidents from §5 (strict OPSEC + exclude air-defense shootdowns/interceptions!)
            for (const inc of parsed.incidents) {
              if (
                isProtectedDefenseInfrastructureText(inc.rawText) ||
                isCitizenAirDefenseOrMilitaryReport("", inc.rawText) ||
                /перехоп|збит|ппо|air\s*defense|intercept/i.test(inc.rawText)
              ) {
                continue;
              }
              if (!this.seenImpactRefs.has(inc.id) && now - inc.publishedAt <= 60 * 60 * 1000) {
                if (this.seenImpactRefs.size > 2000) {
                  const first = this.seenImpactRefs.values().next().value;
                  if (first !== undefined) this.seenImpactRefs.delete(first);
                }
                this.seenImpactRefs.add(inc.id);
                if (this.pendingImpactEvents.length > 200) {
                  this.pendingImpactEvents.splice(0, this.pendingImpactEvents.length - 200);
                }
                this.pendingImpactEvents.push({
                  type: "impact",
                  lat: Number(inc.place.lat.toFixed(3)),
                  lon: Number(inc.place.lon.toFixed(3)),
                  timestamp: inc.publishedAt,
                  region: inc.place.nameUk,
                  targetType: "unknown",
                  targetModel: "Повідомлення про вибух / приліт",
                  details: inc.rawText,
                  id: `evt-${inc.id}`,
                  channel: "alerts.in.ua / ОВА"
                });
              }
            }

            // Feed ONLY currently active tracked §4 targets into Bayesian corroboration — never boilerplate district
            // sirens ("The threat of using UAVs") and never retired §6 log entries that §4 has already cleared!
            this.recentCorroboratingBulletins = this.recentCorroboratingBulletins.filter(
              (b) => b.channel !== "gov:ПС ЗСУ / alerts.in.ua"
            );
            const sitrepCorr = this.cachedSitrepActiveThreats.filter((t) => t.isTrackedTarget);
            for (const st of sitrepCorr) {
              const exists = this.recentCorroboratingBulletins.some(
                (b) => b.channel === "gov:ПС ЗСУ / alerts.in.ua" && b.text === st.rawText
              );
              if (!exists) {
                this.recentCorroboratingBulletins.unshift({
                  text: st.rawText,
                  publishedAt: st.publishedAt,
                  lat: st.place.lat,
                  lon: st.place.lon,
                  targetType: st.trackType,
                  model: st.modelUk,
                  heading: st.heading,
                  channel: "gov:ПС ЗСУ / alerts.in.ua"
                });
              }
            }
            this.recentCorroboratingBulletins = this.recentCorroboratingBulletins
              .filter((b) => now - b.publishedAt <= 35 * 60 * 1000)
              .slice(0, 64);

            // Persist official Air Force / SITREP dispatches into Neon DB (skip OPSEC-protected & split unofficial monitors!)
            for (const st of [...this.cachedSitrepActiveThreats, ...this.cachedSitrepAirForceMessages.slice(0, 12)]) {
              if (isProtectedDefenseInfrastructureText(st.rawText)) continue;
              toPersist.push({
                postRef: st.id,
                channel: st.isUnofficialMonitor ? "osint:Неофіційний моніторинг" : "gov:Повітряні сили ЗСУ",
                text: st.rawText.slice(0, 400),
                publishedAt: st.publishedAt,
                targetType: st.trackType,
                oblast: st.place.oblast,
                cityName: st.place.nameUk,
                lat: st.place.lat,
                lon: st.place.lon,
                model: `${st.modelUk} · ${st.place.nameUk}`
              });
            }

            this.recordFeedResult("gov:alerts.in.ua_sitrep", "alerts.in.ua / ПС ЗСУ (Реальні повітряні цілі)", {
              ok: true,
              httpStatus: sitrepRes.status,
              recordsCount: this.cachedSitrepActiveThreats.length + this.cachedSitrepAirForceMessages.length,
              now
            });
          } else {
            this.recordFeedResult("gov:alerts.in.ua_sitrep", "alerts.in.ua / ПС ЗСУ (Реальні повітряні цілі)", {
              ok: false,
              httpStatus: sitrepRes.status,
              recordsCount: 0,
              error: `HTTP ${sitrepRes.status}`,
              now
            });
          }
        } else {
          const err = sitrepOutcome.status === "rejected" ? sitrepOutcome.reason : null;
          this.recordFeedResult("gov:alerts.in.ua_sitrep", "alerts.in.ua / ПС ЗСУ (Реальні повітряні цілі)", {
            ok: false,
            httpStatus: null,
            recordsCount: 0,
            error: err instanceof Error ? err.message : "Помилка мережі",
            now
          });
        }
      } catch (err) {
        this.recordFeedResult("gov:alerts.in.ua_sitrep", "alerts.in.ua / ПС ЗСУ (Реальні повітряні цілі)", {
          ok: false,
          httpStatus: null,
          recordsCount: 0,
          error: err instanceof Error ? err.message : "Помилка мережі",
          now
        });
      }
    }

    // 1. Official State Civil-Defense District & Community Threat API (UkraineAlarm v3 / ДСНС / ОВА)
    let alarmApiOk = false;
    let alarmApiErr: string | null = null;
    let liveAlarmWaveNodes: DistrictWaveNode[] = [];
    try {
      const res = alarmOutcome.status === "fulfilled" ? alarmOutcome.value : null;
      if (res && res.ok) {
        const regions = (await res.json()) as UkraineAlarmRegionEntry[];
        if (Array.isArray(regions)) {
          alarmApiOk = true;
          interface ResolvedDistrictThreat {
            reg: UkraineAlarmRegionEntry;
            freshestAlert: UkraineAlarmActiveAlert;
            freshestTs: number;
            place: GeoPoint;
          }
          const byCityName = new Map<string, ResolvedDistrictThreat>();

          for (const reg of regions) {
            if (!reg?.regionName || !Array.isArray(reg.activeAlerts) || reg.activeAlerts.length === 0) {
              continue;
            }
            if (OCCUPIED_STANDING_ALERT_REGIONS.has(String(reg.regionId))) {
              continue;
            }
            if (reg.regionType === "State" && !reg.regionName.trim().startsWith("м.")) {
              continue;
            }

            let freshestAlert: UkraineAlarmActiveAlert | null = null;
            let freshestTs = 0;
            for (const al of reg.activeAlerts) {
              // Strictly require alert to belong directly to this regionId (prevent communities from duplicating parent District alerts)
              if (String(al.regionId) !== String(reg.regionId)) continue;
              const createdStr = al.activeAlertLevels?.[0]?.createdAt || al.lastUpdate;
              const parsedTs = Date.parse(createdStr);
              if (Number.isFinite(parsedTs) && parsedTs > freshestTs) {
                freshestTs = parsedTs;
                freshestAlert = al;
              }
            }
            if (!freshestAlert || freshestTs <= 0) continue;
            // Strictly keep genuinely fresh active alerts (AIR <= 4h, ARTILLERY/URBAN <= 2h) so stale standing alerts never clutter the live map
            const maxAlertAgeMs = freshestAlert.type === "AIR" ? 4 * 3600 * 1000 : 2 * 3600 * 1000;
            if (now - freshestTs > maxAlertAgeMs) continue;

            const place = findCityInText(reg.regionName);
            if (!place || !isControlledUkraineLocation(place.lat, place.lon)) continue;
            // Cross-verify District/State AIR alerts against official alerts.in.ua oblast state so cleared oblasts NEVER show ghost targets.
            // Keep localized Community alerts (e.g., м. Нікополь) independent since frontline communities often alarm separately from whole oblasts.
            if (freshestAlert.type === "AIR" && reg.regionType !== "Community" && !this.isPlaceInActiveOblast(place, now)) {
              continue;
            }

            const existingForCity = byCityName.get(place.nameUk);
            const preferCandidate =
              !existingForCity ||
              (reg.regionType === "Community" && existingForCity.reg.regionType !== "Community") ||
              (reg.regionType === "State" && existingForCity.reg.regionType === "District") ||
              freshestTs > existingForCity.freshestTs;
            if (preferCandidate) {
              byCityName.set(place.nameUk, { reg, freshestAlert, freshestTs, place });
            }
          }

          // Prune stale corroborating RSS bulletins (> 45 min)
          this.recentCorroboratingBulletins = this.recentCorroboratingBulletins.filter(
            (b) => now - b.publishedAt <= 45 * 60 * 1000
          );

          // Priority ordering: localized ARTILLERY/URBAN > major State cities (м. Харків, м. Київ, м. Запоріжжя) & Community > District, then freshest first
          const sortedByFreshness = Array.from(byCityName.values()).sort((a, b) => {
            const aSpec = a.freshestAlert.type !== "AIR" ? 2 : a.reg.regionType !== "District" ? 1 : 0;
            const bSpec = b.freshestAlert.type !== "AIR" ? 2 : b.reg.regionType !== "District" ? 1 : 0;
            if (aSpec !== bSpec) return bSpec - aSpec;
            return b.freshestTs - a.freshestTs;
          });

          const isBlanketNationwide = detectBlanketNationwideSiren(
            sortedByFreshness.map((d) => ({
              oblast: d.place.oblast,
              freshestTs: d.freshestTs,
              alertType: d.freshestAlert.type
            })),
            now
          );

          const allWaveNodes: DistrictWaveNode[] = sortedByFreshness.map((d) => ({
            place: d.place,
            freshestTs: d.freshestTs,
            alertType: d.freshestAlert.type
          }));
          liveAlarmWaveNodes = allWaveNodes;

          // During a simultaneous nationwide MiG-31K blanket alarm, keep max 8 widely-spaced strategic hubs;
          // during active regional attacks, keep up to 22 distinct active districts (>= 26 km separation) so Kharkiv, Boryspil, Obukhiv, Bila Tserkva all display accurately.
          const maxSectors = isBlanketNationwide ? 8 : 22;
          const activeDistricts: ResolvedDistrictThreat[] = [];
          for (const candidate of sortedByFreshness) {
            if (activeDistricts.length >= maxSectors) break;
            const isLocalizedFrontlineThreat =
              candidate.freshestAlert.type === "ARTILLERY" || candidate.freshestAlert.type === "URBAN_FIGHTS";
            const minSeparationM = isBlanketNationwide
              ? 110_000
              : isLocalizedFrontlineThreat
              ? 20_000
              : 26_000;
            const tooClose = activeDistricts.some(
              (kept) =>
                haversineMeters(kept.place.lat, kept.place.lon, candidate.place.lat, candidate.place.lon) <
                minSeparationM
            );
            if (!tooClose) {
              activeDistricts.push(candidate);
            }
          }

          for (const item of activeDistricts) {
            const { reg, freshestAlert, freshestTs, place } = item;
            const isArtillery = freshestAlert.type === "ARTILLERY";
            const citySlug = place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
            // Canonical city-keyed ID prevents duplicate overlapping icons for city vs surrounding rayon (e.g. Kharkiv 124 + 1293)
            const objectId = `osint-dsns-${citySlug || reg.regionId}`;
            const postRef = `gov-ua-alarm-${citySlug || reg.regionId}-${Math.floor(freshestTs / 60000)}`;

            const defaultSpeedMs = isArtillery ? 140 : 46;
            const liveFront = this.getNearestLiveFrontline(place.lat, place.lon);
            const inwardHeading =
              liveFront.distKm < 145
                ? computeInwardThreatHeading(place.lat, place.lon, calculateBearing(liveFront.lat, liveFront.lon, place.lat, place.lon))
                : computeInwardThreatHeading(place.lat, place.lon);
            const frontlineDistKm = liveFront.distKm;
            const wave = computeEmpiricalWaveVector(
              { place, freshestTs, alertType: freshestAlert.type },
              allWaveNodes,
              defaultSpeedMs
            );

            const alertLevel = freshestAlert.activeAlertLevels?.[0]?.alertLevel;
            const classified = classifyAirThreatSector({
              sectorKey: objectId,
              sourceOrigin: "ukrainealarm_v3",
              place,
              regionName: reg.regionName,
              regionType: reg.regionType,
              alertType: freshestAlert.type,
              alertLevel,
              freshestTs,
              now,
              frontlineDistKm,
              inwardHeadingDeg: inwardHeading,
              waveHeadingDeg: wave.headingDeg,
              waveImpliedSpeedMs: wave.impliedSpeedMs,
              waveCrossOblast: wave.crossOblast,
              upstreamCity: wave.upstreamCity,
              isBlanketNationwideSiren: isBlanketNationwide,
              recentBulletins: this.recentCorroboratingBulletins,
              thermalHotspots: this.thermalHotspots,
              windVector: this.getWindAt(place.lat, place.lon)
            });

            // Stationary verified district anchor (AGENTS.md: speed=0, ZERO fake coordinate drift)
            const liveLat = place.lat;
            const liveLon = place.lon;

            // A civil-defense siren is NOT an airborne target. When the authoritative alerts.in.ua/llm Air Force
            // tracked-target feed is live (`hasFreshSitrep`), never clutter the map with motionless `speed=0` DSNS sirens!
            const emitAsMapTarget =
              !this.hasFreshSitrep(now) &&
              classified.trackType !== "unknown" &&
              !this.isCoveredByLiveSitrep(liveLat, liveLon, now);

            toPersist.push({
              postRef,
              channel: "gov:ДСНС / ППО (тривоги районів)",
              text: classified.provenanceSummary,
              publishedAt: freshestTs,
              targetType: classified.trackType,
              oblast: place.oblast,
              cityName: place.nameUk,
              lat: liveLat,
              lon: liveLon,
              model: classified.modelName
            });

            const unified = createUnifiedObservation({
              source_id: "gov:ДСНС / ППО (тривоги районів)",
              source_family: "osint",
              event_id: postRef,
              object_id: objectId,
              observed_at: now,
              published_at: freshestTs,
              received_at: now,
              lat: liveLat,
              lon: liveLon,
              heading: classified.headingDeg,
              speed: 0,
              altitude: undefined,
              object_type: classified.trackType,
              model: classified.modelName,
              callsign: classified.callsign,
              measurement_accuracy: classified.uncertaintyRadiusM,
              source_quality: classified.sourceQuality,
              confidence: classified.confidence,
              isSynthetic: false,
              evidence: classified.hasExplicitHeading
                ? [...classified.evidence, "explicit_air_force_heading"]
                : classified.evidence,
              threatEvidence: classified.evidence,
              provenance: classified.provenanceSummary
            });
            if (emitAsMapTarget) {
              bestByKey.set(objectId, unified);
            }
          }
          this.lastConfirmedAlarmObs = Array.from(bestByKey.values()).filter((o) => o.object_type !== "unknown");
          this.lastConfirmedAlarmAt = now;
          this.recordFeedResult("gov:ukrainealarm_v3", "UkraineAlarm v3 (ДСНС / ОВА)", {
            ok: true,
            httpStatus: res.status,
            recordsCount: activeDistricts.length,
            now
          });
        } else {
          alarmApiErr = "Некоректний формат JSON (UkraineAlarm v3)";
          this.recordFeedResult("gov:ukrainealarm_v3", "UkraineAlarm v3 (ДСНС / ОВА)", {
            ok: false,
            httpStatus: res.status,
            recordsCount: 0,
            error: alarmApiErr,
            now
          });
        }
      } else {
        alarmApiErr = res ? `HTTP ${res.status}` : "Помилка мережі";
        this.recordFeedResult("gov:ukrainealarm_v3", "UkraineAlarm v3 (ДСНС / ОВА)", {
          ok: false,
          httpStatus: res ? res.status : null,
          recordsCount: 0,
          error: alarmApiErr,
          now
        });
      }
    } catch (err) {
      alarmApiErr = err instanceof Error ? err.message : "Помилка мережі";
      this.recordFeedResult("gov:ukrainealarm_v3", "UkraineAlarm v3 (ДСНС / ОВА)", {
        ok: false,
        httpStatus: null,
        recordsCount: 0,
        error: alarmApiErr,
        now
      });
    }

    // Tier-2 Failover Resilience:
    // 1) If UkraineAlarm v3 hiccups briefly (< 3 min), keep last confirmed sector observations (preserve real observed_at!)
    if (!alarmApiOk && this.lastConfirmedAlarmObs.length > 0 && now - this.lastConfirmedAlarmAt < 180_000 && this.activeAlertOblasts.size > 0) {
      for (const prevObs of this.lastConfirmedAlarmObs) {
        if (prevObs.object_id) {
          bestByKey.set(prevObs.object_id, prevObs);
        }
      }
    }

    // 2) If UkraineAlarm v3 is completely unreachable (> 3 min) while our 3-mirror alerts.in.ua scanner
    // confirms active alarmed oblasts, automatically fail over to oblast-level corroborated threat sectors
    // so the map & bot NEVER go blind during a single-provider outage!
    if (!alarmApiOk && bestByKey.size === 0 && this.activeAlertOblasts.size > 0 && now - this.activeAlertOblastFreshAt < 180_000) {
      for (const oblastRaw of this.activeAlertOblasts) {
        const place =
          findCityInText(oblastRaw) ||
          findCityInText(`${oblastRaw} область`) ||
          findCityInText(`м. ${oblastRaw}`);
        if (!place || !isControlledUkraineLocation(place.lat, place.lon)) continue;
        const citySlug = place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const objectId = `osint-dsns-${citySlug}`;
        const inwardHeading = computeInwardThreatHeading(place.lat, place.lon);
        const frontlineDistKm = getNearestFrontlinePoint(place.lat, place.lon).distKm;
        const classified = classifyAirThreatSector({
          place,
          regionName: `${place.nameUk} (резервний канал тривог)`,
          regionType: "State",
          alertType: "AIR",
          freshestTs: this.activeAlertOblastFreshAt || now,
          now,
          frontlineDistKm,
          inwardHeadingDeg: inwardHeading,
          waveHeadingDeg: inwardHeading,
          isBlanketNationwideSiren: this.activeAlertOblasts.size >= 8,
          recentBulletins: this.recentCorroboratingBulletins,
          thermalHotspots: this.thermalHotspots
        });
        if (classified.trackType === "unknown" || this.isCoveredByLiveSitrep(place.lat, place.lon, now)) continue;
        bestByKey.set(
          objectId,
          createUnifiedObservation({
            source_id: "gov:ДСНС / ППО (резервний канал)",
            source_family: "osint",
            event_id: `failover-${citySlug}-${Math.floor(now / 60000)}`,
            object_id: objectId,
            observed_at: now,
            published_at: this.activeAlertOblastFreshAt || now,
            received_at: now,
            lat: place.lat,
            lon: place.lon,
            heading: classified.hasExplicitHeading ? classified.headingDeg : undefined,
            speed: 0,
            altitude: undefined,
            object_type: classified.trackType,
            model: classified.modelName,
            callsign: "ДСНС (резерв)",
            measurement_accuracy: 8500,
            source_quality: 0.80,
            confidence: classified.confidence,
            isSynthetic: false,
            evidence: [...classified.evidence, "alerts_in_ua_failover"],
            threatEvidence: classified.evidence,
            provenance: classified.provenanceSummary
          })
        );
      }
    }

    // 1.5 Direct Live Air Targets from alerts.in.ua SITREP §4 (THREAT ACTIVITY) — the authoritative real-time list.
    //     §6 (LAST THREAT MESSAGES) is a historical log: it feeds /api/osint/feed and enriches §4 entries,
    //     but NEVER spawns separate map targets (that resurrected expired targets onto oblast capitals).
    //     Corridor-sequence correlation links consecutive sightings (P1@t1 -> P2@t2) into verified trails
    //     and supersedes stale upstream ghost clones when a target advances to the next settlement.
    const liveSitrepTargets = this.getLiveSitrepTargets(now);
    const liveIds = new Set(liveSitrepTargets.map((t) => t.id));
    const upstreamHistory = [
      ...this.cachedSitrepActiveThreats.filter((t) => {
        if (!t.isTrackedTarget || liveIds.has(t.id)) return false;
        const isFast = t.trackType === "munition" || /реактив|jet/i.test(`${t.modelUk} ${t.rawText}`);
        return now - t.publishedAt <= (isFast ? 65 : 38) * 60_000;
      }),
      ...this.cachedSitrepAirForceMessages.filter((m) => {
        if (!m.isTrackedTarget || liveIds.has(m.id)) return false;
        const isFast = m.trackType === "munition" || /реактив|jet/i.test(`${m.modelUk} ${m.rawText}`);
        return now - m.publishedAt <= (isFast ? 65 : 38) * 60_000;
      })
    ];
    const allCorridorCandidates = [...upstreamHistory, ...liveSitrepTargets];
    const corridor = correlateCorridorSequence(
      allCorridorCandidates.map((t) => ({
        id: t.id,
        publishedAt: t.publishedAt,
        lat: t.place.lat,
        lon: t.place.lon,
        trackType: t.trackType,
        isJet: /реактив|jet|герань-?3|герань-?5|geran-?3|geran-?5|shahed-?238/i.test(t.modelUk) || /реактив|jet|герань-?3|герань-?5|geran-?3|geran-?5|shahed-?238/i.test(t.rawText),
        heading: t.heading
      }))
    );

    // Purge any stale district-siren track sitting on an upstream city that a tracked target has already passed!
    for (const up of allCorridorCandidates) {
      if (!corridor.supersededIds.has(up.id)) continue;
      for (const [key, existingU] of bestByKey) {
        if (
          key.startsWith("osint-dsns-") &&
          typeof existingU.lat === "number" &&
          typeof existingU.lon === "number" &&
          haversineMeters(up.place.lat, up.place.lon, existingU.lat, existingU.lon) < 28_000
        ) {
          bestByKey.delete(key);
        }
      }
    }

    for (const st of liveSitrepTargets) {
      if (corridor.supersededIds.has(st.id)) {
        continue;
      }

      const auth = validatePublicWarningAuthenticity({
        channel: "gov:Повітряні сили ЗСУ / alerts.in.ua",
        text: st.rawText,
        publishedAt: st.publishedAt,
        now,
        maxAgeMs: 38 * 60 * 1000,
        lat: st.place.lat,
        lon: st.place.lon,
        targetType: st.trackType,
        hasExplicitClass: st.trackType !== "unknown",
        hasExplicitDirection: typeof st.heading === "number"
      });
      if (!auth.valid) {
        continue;
      }

      for (const [key, existingU] of bestByKey) {
        if (
          key.startsWith("osint-dsns-") &&
          typeof existingU.lat === "number" &&
          typeof existingU.lon === "number" &&
          haversineMeters(st.place.lat, st.place.lon, existingU.lat, existingU.lon) < 28_000
        ) {
          bestByKey.delete(key);
        }
      }
      // Heading priority:
      // 1) Explicit Air Force bearing (cardinal or named A -> B)
      // 2) Multi-sighting empirical corridor bearing P1(t1) -> P2(t2)
      // 3) Locked frontline/border inward approach axis ONLY for confirmed moving/inbound targets (NEVER recon/loiter fixes!),
      //    locked per dispatch so live DeepState frontline refreshes NEVER rotate and teleport targets mid-flight!
      // Walk parentIdById chain to inherit canonical objectId across maneuvering sightings without splitting tracks
      const slug = st.place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const defaultObjId = `osint-sitrep-${slug}${st.trackType === "uav" ? "" : `-${st.trackType}`}`;
      let objId = defaultObjId;
      let walkId: string | undefined = st.id;
      const visitedChain = new Set<string>();
      while (walkId && !visitedChain.has(walkId)) {
        visitedChain.add(walkId);
        const parentId = corridor.parentIdById.get(walkId);
        if (!parentId) break;
        const parentEntry = this.sitrepCanonicalIds.get(parentId);
        if (parentEntry && !bestByKey.has(parentEntry.objectId)) {
          objId = parentEntry.objectId;
          break;
        }
        walkId = parentId;
      }
      this.sitrepCanonicalIds.set(st.id, { objectId: objId, updatedAt: now });
      if (this.sitrepCanonicalIds.size > 300) {
        for (const [k, v] of this.sitrepCanonicalIds.entries()) {
          if (now - v.updatedAt > 60 * 60_000) this.sitrepCanonicalIds.delete(k);
        }
      }
      const corridorHeading = corridor.derivedHeadingById.get(st.id);
      const liveFront = this.getNearestLiveFrontline(st.place.lat, st.place.lon);
      const rawSectorInwardHeading =
        liveFront.distKm < 145
          ? computeInwardThreatHeading(
              st.place.lat,
              st.place.lon,
              calculateBearing(liveFront.lat, liveFront.lon, st.place.lat, st.place.lon)
            )
          : computeInwardThreatHeading(st.place.lat, st.place.lon);

      const noteTail = st.rawText.split("—").pop() || st.rawText;
      const isReconLoiter =
        st.modelUk === "Розвідувальний БпЛА" ||
        /\bactivity\s+of\s+reconnaissance|\breconnaissance\s+uav|активність\s+розвід|розвідувальн/iu.test(st.rawText);
      // Position-fix-only dispatches ("over the city", "at <Place>", circling without target, recon loiter)
      // have NO stated flight course: stay truthfully anchored at that place with heading = undefined and speed = 0!
      const isPositionFixOnly =
        Boolean(st.isCircling && typeof st.heading !== "number") ||
        (typeof st.heading !== "number" &&
          typeof corridorHeading !== "number" &&
          !st.isInboundApproach &&
          (isReconLoiter ||
            /\bover\s+the\s+city\b|\b(?:at|over|near)\s+[A-Z][A-Za-z'’-]+\s*\.?\s*$|над\s+містом|у\s+районі\s+[А-ЯІЇЄҐ]|біля\s+[А-ЯІЇЄҐ]|над\s+[А-ЯІЇЄҐ]/iu.test(
              noteTail
            )));

      const isJet = /реактив|jet|герань-?3|герань-?5|geran-?3|geran-?5|shahed-?238/i.test(st.modelUk) || /реактив|jet|герань-?3|герань-?5|geran-?3|geran-?5|shahed-?238/i.test(st.rawText);
      const isBallistic =
        st.trackType === "munition" &&
        /баліст|іскандер|кинджал|циркон|ballistic|iskander|kinzhal|zircon|kn-23/iu.test(
          `${st.modelUk} ${st.rawText}`
        );
      const sitrepWave =
        !isPositionFixOnly &&
        typeof st.heading !== "number" &&
        typeof corridorHeading !== "number" &&
        liveAlarmWaveNodes.length > 0
          ? computeEmpiricalWaveVector(
              {
                place: st.place,
                freshestTs: st.publishedAt,
                alertType: st.trackType === "bomb" ? "ARTILLERY" : "AIR"
              },
              liveAlarmWaveNodes,
              isBallistic ? 480 : st.trackType === "munition" ? 230 : isJet ? 122 : 50
            )
          : undefined;
      const waveHeading =
        sitrepWave &&
        typeof sitrepWave.headingDeg === "number" &&
        (Boolean(sitrepWave.upstreamCity) || typeof sitrepWave.impliedSpeedMs === "number")
          ? sitrepWave.headingDeg
          : undefined;

      let lockedInwardHeading: number | undefined;
      if (
        !isPositionFixOnly &&
        typeof st.heading !== "number" &&
        typeof corridorHeading !== "number" &&
        typeof waveHeading !== "number"
      ) {
        const lockKey = `${objId}:${Math.floor(st.publishedAt / 60_000)}`;
        const existingLock = this.lockedApproachHeadings.get(lockKey);
        if (existingLock) {
          lockedInwardHeading = existingLock.heading;
        } else {
          lockedInwardHeading = rawSectorInwardHeading;
          this.lockedApproachHeadings.set(lockKey, { heading: rawSectorInwardHeading, lockedAt: now });
          if (this.lockedApproachHeadings.size > 200) {
            for (const [k, v] of this.lockedApproachHeadings.entries()) {
              if (now - v.lockedAt > 60 * 60_000) this.lockedApproachHeadings.delete(k);
            }
          }
        }
      }

      const orientHeading = isPositionFixOnly
        ? undefined
        : typeof st.heading === "number"
          ? st.heading
          : typeof corridorHeading === "number"
          ? corridorHeading
          : typeof waveHeading === "number"
          ? waveHeading
          : lockedInwardHeading;
      const windAtTarget = this.getWindAt(st.place.lat, st.place.lon);
      const hasCorridorSpeed = typeof corridor.derivedSpeedMsById.get(st.id) === "number";
      const derivedTurnRateDegPerSec = corridor.derivedTurnRateDegPerSecById.get(st.id);
      const kinematics = computeCorridorKinematics({
        anchorLat: st.place.lat,
        anchorLon: st.place.lon,
        publishedAt: st.publishedAt,
        now,
        headingDeg: orientHeading,
        trackType: st.trackType,
        isJet,
        isBallistic,
        isInboundApproach: Boolean(st.isInboundApproach),
        empiricalSpeedMs: corridor.derivedSpeedMsById.get(st.id),
        windVector: windAtTarget,
        isSubregionFallback: Boolean(st.isSubregionFallback),
        hasCorridorVerification: hasCorridorSpeed || typeof corridorHeading === "number",
        isManeuvering: Boolean(st.isManeuvering),
        turnRateDegPerSec: derivedTurnRateDegPerSec,
        destLat: st.destinationPlace?.lat,
        destLon: st.destinationPlace?.lon
      });
      const kinInsideUa = isInsideUkraineGeo(kinematics.lat, kinematics.lon);
      const liveLat = kinInsideUa ? kinematics.lat : st.place.lat;
      const liveLon = kinInsideUa ? kinematics.lon : st.place.lon;
      const liveSpeedMs = kinInsideUa
        ? kinematics.liveSpeedMs
        : typeof orientHeading === "number" && kinematics.liveSpeedMs > 0
        ? Math.round(kinematics.liveSpeedMs * 0.6 * 10) / 10
        : 0;

      const routeLabel =
        st.destinationPlace && st.destinationPlace.nameUk !== st.place.nameUk
          ? `${st.place.nameUk} → ${st.destinationPlace.nameUk}`
          : st.place.nameUk;
      const rawTrail = corridor.trailById.get(st.id);
      const trailHistory =
        rawTrail && rawTrail.length >= 2 && st.isInboundApproach
          ? ([...rawTrail.slice(0, -1), [liveLat, liveLon, now]] as Array<[number, number, number]>)
          : rawTrail;
      const rssMatches = this.recentCorroboratingBulletins.filter(
        (b) =>
          b.channel.startsWith("web:") &&
          now - b.publishedAt <= 25 * 60_000 &&
          (b.targetType === st.trackType || b.targetType === "unknown") &&
          haversineMeters(st.place.lat, st.place.lon, b.lat, b.lon) <= 65_000
      ).length;
      const headingEvidenceTokens: string[] = [];
      if (typeof st.heading === "number") {
        headingEvidenceTokens.push("explicit_air_force_heading");
      } else if (typeof corridorHeading === "number") {
        headingEvidenceTokens.push("corridor_sequence_verified");
      } else if (typeof waveHeading === "number") {
        headingEvidenceTokens.push("ukrainealarm_wave_corroborated");
      } else if (typeof orientHeading === "number") {
        headingEvidenceTokens.push("inferred_frontline_approach");
      }
      if (rssMatches > 0) {
        headingEvidenceTokens.push("multi_source_rss_corroborated");
      }
      if (st.isManeuvering) {
        headingEvidenceTokens.push("maneuvering_uav");
      }
      const existingBest = bestByKey.get(objId);
      if (existingBest && (existingBest.published_at ?? existingBest.observed_at ?? 0) > st.publishedAt) {
        continue;
      }
      const isUnofficial = Boolean(st.isUnofficialMonitor);
      const baseConfidence = isUnofficial
        ? Math.min(0.72, st.isSubregionFallback ? 0.65 : 0.72)
        : st.isSubregionFallback
        ? 0.78
        : trailHistory && trailHistory.length >= 2
        ? 0.92
        : 0.88;
      const sitrepSourceId = isUnofficial
        ? "osint:Неофіційний моніторинг"
        : "gov:Повітряні сили ЗСУ / alerts.in.ua";
      const sitrepCallsign = isUnofficial
        ? `Неофіційний моніторинг · ${st.sourceLabel}`
        : st.sourceLabel;
      const sitrepProvenance = isUnofficial
        ? `Неофіційний моніторинг (${st.sourceLabel}): «${st.rawText}»`
        : `Повітряні сили ЗСУ / alerts.in.ua: «${st.rawText}»`;
      const sitrepEvidence = [
        ...(isUnofficial ? ["unofficial_monitor_signal"] : ["official_air_force_bulletin", "alerts_in_ua_sitrep_verified"]),
        "air_defense_osint",
        ...headingEvidenceTokens,
        ...(trailHistory && trailHistory.length >= 2 && !headingEvidenceTokens.includes("corridor_sequence_verified")
          ? ["corridor_sequence_verified"]
          : [])
      ];
      bestByKey.set(
        objId,
        createUnifiedObservation({
          source_id: sitrepSourceId,
          source_family: "osint",
          event_id: st.id,
          object_id: objId,
          observed_at: now,
          published_at: st.publishedAt,
          received_at: now,
          lat: liveLat,
          lon: liveLon,
          heading: orientHeading,
          speed: liveSpeedMs,
          altitude: undefined,
          object_type: st.trackType,
          model: `${st.modelUk} · ${routeLabel}`,
          callsign: sitrepCallsign,
          measurement_accuracy: kinematics.uncertaintyMeters,
          source_quality: isUnofficial
            ? 0.72
            : rssMatches > 0
            ? (st.isSubregionFallback ? 0.87 : 0.96)
            : (st.isSubregionFallback ? 0.84 : 0.94),
          confidence: isUnofficial ? Math.min(0.78, baseConfidence + (rssMatches > 0 ? 0.04 : 0)) : Math.min(0.97, baseConfidence + (rssMatches > 0 ? 0.04 : 0)),
          isSynthetic: false,
          trailHistory,
          turnRateDegPerSec: derivedTurnRateDegPerSec,
          evidence: sitrepEvidence,
          threatEvidence: isUnofficial ? ["unofficial_monitor_signal", "air_defense_osint"] : ["official_air_force_bulletin", "air_defense_osint"],
          provenance: sitrepProvenance
        })
      );
    }

    // 2. Official & Independent Public Web RSS Feeds (35 web feeds + 2 official APIs = 37 feeds)
    //    Decoupled non-blocking background sweep every 20s so UkraineAlarm v3 district ingestion ALWAYS completes in <600ms
    //    and TrackManager NEVER hits premature 45s pruning due to slow RSS HTTP responses!
    if (!this.rssSweepInFlight && now - this.lastRssPollAt >= 20_000) {
      this.lastRssPollAt = now;
      this.rssSweepInFlight = true;
      void this.runBackgroundRssSweep(now).finally(() => {
        this.rssSweepInFlight = false;
      });
    }

    // 2.2 Multi-Source Consensus Cluster Promotion:
    //     STRICT GATE: Only promote when >= 2 distinct independent agencies report a GENUINELY ACTIVE
    //     in-flight threat (`isActiveAirThreatBulletin`) within 20 min inside a currently alarmed oblast,
    //     AND no UkraineAlarm district already covers within 20 km.
    const freshBulletins = this.recentCorroboratingBulletins.filter(
      (b) => now - b.publishedAt <= 20 * 60 * 1000 && isActiveAirThreatBulletin(b.text)
    );
    const clustersByCity = new Map<
      string,
      { place: GeoPoint; items: CorroboratingBulletin[]; channels: Set<string>; lineageGroups: Set<string> }
    >();
    for (const b of freshBulletins) {
      const matchedCity = findCityInText(b.text);
      if (!matchedCity || !isControlledUkraineLocation(matchedCity.lat, matchedCity.lon)) continue;
      if (!this.isPlaceInActiveOblast(matchedCity, now)) continue;
      let cluster = clustersByCity.get(matchedCity.nameUk);
      if (!cluster) {
        cluster = {
          place: matchedCity,
          items: [],
          channels: new Set<string>(),
          lineageGroups: new Set<string>()
        };
        clustersByCity.set(matchedCity.nameUk, cluster);
      }
      const lineage = getSourceLineageGroup(b.channel, extractCitedPrimaryOrigin(b.text));
      cluster.lineageGroups.add(lineage);
      if (!cluster.channels.has(b.channel)) {
        cluster.channels.add(b.channel);
        cluster.items.push(b);
      }
    }

    for (const cluster of clustersByCity.values()) {
      // Strictly require >= 2 genuinely INDEPENDENT origin lineages — never promote 2 media copies of 1 primary post!
      if (cluster.lineageGroups.size < 2) continue;
      const alreadyCovered = Array.from(bestByKey.values()).some(
        (existingU) =>
          typeof existingU.lat === "number" &&
          typeof existingU.lon === "number" &&
          haversineMeters(cluster.place.lat, cluster.place.lon, existingU.lat, existingU.lon) < 20_000
      );
      if (alreadyCovered) continue;

      const newestTs = Math.max(...cluster.items.map((i) => i.publishedAt));
      const citySlug = cluster.place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const objectId = `osint-consensus-${citySlug}`;
      const liveFront = this.getNearestLiveFrontline(cluster.place.lat, cluster.place.lon);
      const inwardHeading =
        liveFront.distKm < 145
          ? computeInwardThreatHeading(
              cluster.place.lat,
              cluster.place.lon,
              calculateBearing(liveFront.lat, liveFront.lon, cluster.place.lat, cluster.place.lon)
            )
          : computeInwardThreatHeading(cluster.place.lat, cluster.place.lon);

      const classified = classifyAirThreatSector({
        sectorKey: objectId,
        sourceOrigin: "multi_source_rss_consensus",
        place: cluster.place,
        regionName: cluster.place.nameUk,
        regionType: "State",
        alertType: "AIR",
        freshestTs: newestTs,
        now,
        frontlineDistKm: liveFront.distKm,
        inwardHeadingDeg: inwardHeading,
        waveHeadingDeg: inwardHeading,
        isBlanketNationwideSiren: false,
        recentBulletins: cluster.items,
        thermalHotspots: this.thermalHotspots,
        windVector: this.getWindAt(cluster.place.lat, cluster.place.lon)
      });

      const postRef = `osint-consensus-${citySlug}-${Math.floor(newestTs / 60000)}`;
      bestByKey.set(
        objectId,
        createUnifiedObservation({
          source_id: "gov:Консенсус джерел ППО",
          source_family: "osint",
          event_id: postRef,
          object_id: objectId,
          observed_at: now,
          published_at: newestTs,
          received_at: now,
          lat: cluster.place.lat,
          lon: cluster.place.lon,
          heading: classified.hasExplicitHeading ? classified.headingDeg : undefined,
          speed: 0,
          altitude: undefined,
          object_type: classified.trackType,
          model: classified.modelName,
          callsign: `Консенсус (${cluster.lineageGroups.size} дж.)`,
          measurement_accuracy: 4200,
          source_quality: Math.min(0.96, classified.sourceQuality),
          confidence: Math.min(0.94, classified.confidence),
          isSynthetic: false,
          evidence: [...classified.evidence, "multi_source_consensus_cluster"],
          threatEvidence: classified.evidence,
          provenance: classified.provenanceSummary
        })
      );
    }

    // 2.2b Single-Source Unverified Independent OSINT Promotion:
    //      Surface fresh (<= 12 min) independent/regional air-threat signals inside currently alarmed oblasts
    //      BEFORE official consensus catches up, explicitly labeled as unverified (speed: 0, uncertaintyRadius: 5500 m).
    for (const cluster of clustersByCity.values()) {
      if (cluster.lineageGroups.size !== 1 || cluster.items.length === 0) continue;
      const newestItem = cluster.items.reduce((a, b) => (b.publishedAt > a.publishedAt ? b : a));
      if (!newestItem.channel.startsWith("web:")) continue;
      if (now - newestItem.publishedAt > 12 * 60 * 1000) continue;
      if (newestItem.targetType === "unknown") continue;
      if (isProtectedDefenseInfrastructureText(newestItem.text)) continue;

      const unverifiedAuth = validatePublicWarningAuthenticity({
        channel: newestItem.channel,
        text: newestItem.text,
        publishedAt: newestItem.publishedAt,
        now,
        maxAgeMs: 12 * 60 * 1000,
        lat: cluster.place.lat,
        lon: cluster.place.lon,
        targetType: newestItem.targetType,
        hasExplicitClass: true,
        hasExplicitDirection: typeof newestItem.heading === "number"
      });
      if (!unverifiedAuth.valid) continue;

      const alreadyCovered = Array.from(bestByKey.values()).some(
        (existingU) =>
          typeof existingU.lat === "number" &&
          typeof existingU.lon === "number" &&
          haversineMeters(cluster.place.lat, cluster.place.lon, existingU.lat, existingU.lon) < 22_000
      );
      if (alreadyCovered) continue;

      const citySlug = cluster.place.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const objectId = `osint-unverified-${citySlug}`;
      const explicitHeading =
        typeof newestItem.heading === "number" && Number.isFinite(newestItem.heading)
          ? Math.round(newestItem.heading)
          : undefined;
      const cleanSourceName = newestItem.channel.replace(/^(?:web|gov):/, "");
      const explicitTypeBase = newestItem.model && !/не уточнено|повітряна ціль/i.test(newestItem.model)
        ? newestItem.model
        : newestItem.targetType === "munition"
        ? "Ракета"
        : newestItem.targetType === "bomb"
        ? "КАБ"
        : "БпЛА";
      const typeLabel = `${explicitTypeBase} (неперевірене) · ${cluster.place.nameUk}`;

      bestByKey.set(
        objectId,
        createUnifiedObservation({
          source_id: newestItem.channel || "osint:Незалежне джерело",
          source_family: "osint",
          event_id: `osint-unverified-${citySlug}-${Math.floor(newestItem.publishedAt / 60000)}`,
          object_id: objectId,
          observed_at: now,
          published_at: newestItem.publishedAt,
          received_at: now,
          lat: cluster.place.lat,
          lon: cluster.place.lon,
          heading: explicitHeading,
          speed: 0,
          altitude: undefined,
          object_type: newestItem.targetType,
          model: typeLabel,
          callsign: `Неперевірене · ${cleanSourceName}`,
          measurement_accuracy: 5500,
          source_quality: 0.62,
          confidence: 0.6,
          isSynthetic: false,
          evidence: [
            "unverified_independent_osint",
            "air_defense_osint",
            ...(typeof explicitHeading === "number" ? ["explicit_osint_heading"] : [])
          ],
          threatEvidence: ["unverified_independent_osint"],
          provenance: `Неперевірене джерело (${cleanSourceName}): «${newestItem.text.slice(0, 140)}»`
        })
      );
    }

    // 2.5 Emit active trajectory dispatches ONLY when genuinely fresh (<= 20 min), passing strict active-threat filter,
    // AND inside a currently alarmed oblast — anchored strictly at reported settlement (speed=0, zero fake drift).
    this.cachedChronologyDispatches = this.cachedChronologyDispatches.filter(
      (d) => now - d.publishedAt <= 20 * 60 * 1000 && isActiveAirThreatBulletin(d.text)
    );
    for (let dIdx = 0; dIdx < this.cachedChronologyDispatches.length; dIdx++) {
      const disp = this.cachedChronologyDispatches[dIdx];
      const parsedTargets = parseOsintBulletin(disp.text, disp.publishedAt, now);
      for (const pt of parsedTargets) {
        const obs = pt.observation;
        if (!isControlledUkraineLocation(obs.lat, obs.lon)) continue;
        const matchedPlace = findCityInText(disp.text);
        if (matchedPlace && !this.isPlaceInActiveOblast(matchedPlace, now)) continue;
        // Skip emitting a duplicate RSS marker if a real live UkraineAlarm v3 district already covers within 28 km
        const alreadyCoveredByDistrict = Array.from(bestByKey.values()).some(
          (existingU) =>
            typeof existingU.lat === "number" &&
            typeof existingU.lon === "number" &&
            haversineMeters(obs.lat, obs.lon, existingU.lat, existingU.lon) < 28_000
        );
        if (alreadyCoveredByDistrict) continue;
        const liveLat = obs.lat;
        const liveLon = obs.lon;
        const explicitHeading = typeof obs.heading === "number" && Number.isFinite(obs.heading) ? Math.round(obs.heading) : undefined;
        const modelStr =
          typeof obs.meta?.model === "string"
            ? `${obs.meta.model}${obs.meta?.cityName ? ` · ${obs.meta.cityName}` : ""}`
            : "Повітряна ціль (зведення)";
        const objId = `${obs.id}-chron-${dIdx}`;
        const postRef = `gov-ps-chron-${dIdx}-${Math.floor(disp.publishedAt / 60000)}`;

        toPersist.push({
          postRef,
          channel: "gov:Повітряні Сили ЗСУ",
          text: disp.text,
          publishedAt: disp.publishedAt,
          targetType: obs.type,
          oblast: pt.oblast,
          cityName: typeof obs.meta?.cityName === "string" ? obs.meta.cityName : undefined,
          lat: liveLat,
          lon: liveLon,
          model: modelStr
        });

        bestByKey.set(
          objId,
          createUnifiedObservation({
            source_id: "gov:Повітряні Сили ЗСУ",
            source_family: "osint",
            event_id: postRef,
            object_id: objId,
            observed_at: now,
            published_at: disp.publishedAt,
            received_at: now,
            lat: liveLat,
            lon: liveLon,
            heading: explicitHeading,
            speed: 0,
            altitude: undefined,
            object_type: obs.type,
            model: modelStr,
            callsign: "Зведення ППО",
            measurement_accuracy: 4200,
            source_quality: 0.90,
            confidence: 0.84,
            isSynthetic: false,
            evidence: ["official_air_force_bulletin", "air_defense_osint"],
            threatEvidence: ["official_air_force_bulletin", "air_defense_osint"],
            provenance: `Оперативне зведення ППО: «${disp.text.slice(0, 140)}»${explicitHeading !== undefined ? ` · Напрямок: ${explicitHeading}°` : ""}`
          })
        );
      }
    }

    // 3. Optional External Non-Telegram Departmental JSON Endpoint (PUBLIC_OSINT_URL)
    const osintUrl = (process.env.PUBLIC_OSINT_URL || "").trim();
    if (osintUrl && isSafeExternalUrl(osintUrl)) {
      try {
        const res = await fetch(osintUrl, {
          headers: { "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness; Non-Telegram)" },
          signal: AbortSignal.timeout(4500)
        });
        if (res.ok) {
          const parsedJson = (await res.json()) as unknown;
          const items = Array.isArray(parsedJson)
            ? (parsedJson as Array<{
                id: string;
                source: string;
                text: string;
                timestamp: number;
              }>)
            : [];
            for (const item of items) {
              if (!item?.text || /t\.me|telegram|@/i.test(item.source || "")) continue;
              if (isProtectedDefenseInfrastructureText(item.text)) continue;
              const ts = item.timestamp || now;
              if (now - ts > 12 * 60 * 1000) continue;

              const sourceKey = `gov:${(item.source || "official-web").slice(0, 48)}`;
              if (!this.seenImpactRefs.has(item.id)) {
                const impact = parseOsintImpact(item.text, ts);
                // OPSEC: record ONLY strike impacts (`type === "impact"`), NEVER air-defense interception coordinates
                if (impact && impact.type === "impact") {
                  if (this.seenImpactRefs.size > 2000) {
                    const first = this.seenImpactRefs.values().next().value;
                    if (first !== undefined) this.seenImpactRefs.delete(first);
                  }
                  this.seenImpactRefs.add(item.id);
                  this.pendingImpactEvents.push({
                    ...impact,
                    id: `gov-evt-${item.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
                    channel: item.source || "Офіційне повідомлення"
                  });
                }
              }

            const parsedList = parseOsintText(item.text, ts);
            for (const p of parsedList) {
              toPersist.push({
                postRef: `gov-${item.id}`,
                channel: sourceKey,
                text: item.text.slice(0, 500),
                publishedAt: ts,
                targetType: p.type,
                cityName: typeof p.meta?.cityName === "string" ? p.meta.cityName : undefined,
                lat: p.lat,
                lon: p.lon,
                model: typeof p.meta?.model === "string" ? p.meta.model : undefined
              });

              const unified = createUnifiedObservation({
                source_id: sourceKey,
                source_family: "osint",
                event_id: `gov-${item.id}`,
                object_id: p.id,
                observed_at: now,
                published_at: ts,
                received_at: now,
                lat: p.lat,
                lon: p.lon,
                heading: p.heading,
                speed: 0,
                altitude: undefined,
                object_type: p.type,
                model: typeof p.meta?.model === "string" ? p.meta.model : undefined,
                callsign: item.source || "Відомче зведення",
                measurement_accuracy: 4500,
                source_quality: 0.9,
                confidence: p.confidence,
                isSynthetic: false,
                evidence: ["public_osint_message", "air_defense_osint"],
                threatEvidence: ["air_defense_osint"],
                provenance: `${item.source || "Офіційне зведення"}: «${item.text.slice(0, 100)}»`
              });
              bestByKey.set(p.id, unified);
            }
          }
        }
      } catch {
        // Tolerated gracefully
      }
    }

    if (relaysOutcome.status === "fulfilled") {
      const okSet = new Set(relaysOutcome.value.okSources);
      for (const relayName of ["neptun.in.ua", "mapa.ua", "ua-alert.online"]) {
        const diagId = `relay:${relayName}`;
        const relayCount = relaysOutcome.value.candidates.filter((c) => c.source === relayName).length;
        this.recordFeedResult(diagId, `${relayName} (Відкрите реле загроз)`, {
          ok: okSet.has(relayName),
          httpStatus: okSet.has(relayName) ? 200 : null,
          recordsCount: relayCount,
          ...(okSet.has(relayName) ? {} : { error: "Реле недоступне або таймаут" }),
          now
        });
      }

      const fusedRelays = fuseConsensusThreats(relaysOutcome.value.candidates, now);
      for (const ft of fusedRelays) {
        if (!isControlledUkraineLocation(ft.lat, ft.lon)) continue;
        const alreadyCovered = Array.from(bestByKey.values()).some(
          (existingU) =>
            typeof existingU.lat === "number" &&
            typeof existingU.lon === "number" &&
            haversineMeters(ft.lat, ft.lon, existingU.lat, existingU.lon) < 18_000
        );
        if (alreadyCovered) continue;

        const modelLabel = ft.placeLabel ? `${ft.modelUk} · ${ft.placeLabel}` : ft.modelUk;
        const topQuote = ft.provenance.map((p) => p.quote).find((q) => q.length > 0) || "";
        bestByKey.set(
          ft.id,
          createUnifiedObservation({
            source_id: ft.sources.length > 1 ? `relay:consensus:${ft.sources.join("+")}` : `relay:${ft.sources[0]}`,
            source_family: "osint",
            event_id: `${ft.id}-${Math.floor(ft.timestamp / 60000)}`,
            object_id: ft.id,
            observed_at: now,
            published_at: ft.timestamp,
            received_at: now,
            lat: ft.lat,
            lon: ft.lon,
            heading: ft.hasExplicitHeading ? ft.heading : undefined,
            speed: 0,
            altitude: undefined,
            object_type: ft.trackType,
            model: modelLabel,
            callsign: ft.sources.length > 1 ? `Консенсус (${ft.sources.length}): ${ft.sources.join("+")}` : ft.sources[0],
            measurement_accuracy: ft.uncertaintyMeters,
            source_quality: Math.min(0.95, ft.confidence),
            confidence: Math.min(0.95, ft.confidence),
            isSynthetic: false,
            evidence: [
              "multi_source_probabilistic_consensus",
              `independent_sources:${ft.independentLineages.length}`,
              `heading_agreement:${ft.headingAgreement}`,
              ...(ft.conflictDetected ? ["heading_dominant_mode_conflict"] : []),
              ...ft.sources.map((s) => `relay:${s}`)
            ],
            threatEvidence: ["multi_source_probabilistic_consensus"],
            provenance: topQuote
              ? `${ft.sources.join(" + ")}: «${topQuote.slice(0, 160)}»`
              : `${ft.sources.join(" + ")}: ${modelLabel}`
          })
        );
      }
    }

    if (toPersist.length > 0) {
      void intelligenceStore.saveBulletins(toPersist);
    }

    const anyRecentRssSuccess = Array.from(this.feedDiagnostics.values()).some(
      (d) => d.id !== "gov:ukrainealarm_v3" && d.lastSuccessAt > 0 && now - d.lastSuccessAt < 180_000
    );
    if (!alarmApiOk && !anyRecentRssSuccess && bestByKey.size === 0) {
      throw new Error(`Державні зведення недоступні (UkraineAlarm v3: ${alarmApiErr || "немає відповіді"})`);
    }

    return Array.from(bestByKey.values());
  }

  /**
   * Non-blocking 18-feed Ukrainian state/defense/breaking RSS sweep.
   * Updates `recentCorroboratingBulletins`, `cachedChronologyDispatches`, `pendingImpactEvents`,
   * and Neon PostgreSQL archive without ever stalling the 10s UkraineAlarm v3 ingestion loop.
   */
  private async runBackgroundRssSweep(now: number): Promise<void> {
    const rssPersist: PersistedOsintBulletin[] = [];

    // Process RSS feeds in controlled waves of 6 concurrent sockets so Render's outbound pool
    // never chokes or starves DeepStateMap / NASA FIRMS / ADS-B on cold boot.
    const CHUNK_SIZE = 6;
    for (let i = 0; i < OFFICIAL_WEB_RSS_FEEDS.length; i += CHUNK_SIZE) {
      const batch = OFFICIAL_WEB_RSS_FEEDS.slice(i, i + CHUNK_SIZE);
      await Promise.allSettled(
        batch.map(async (feed) => {
          try {
            const r = await fetch(feed.url, {
              headers: {
                "User-Agent": "Mozilla/5.0 (compatible; EyeRadarRSS/2.0; +https://eye-radar.vercel.app)",
                "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8"
              },
              signal: AbortSignal.timeout(4500)
            });
          if (!r.ok) {
            this.recordFeedResult(feed.id, feed.label, {
              ok: false,
              httpStatus: r.status,
              recordsCount: 0,
              error: `HTTP ${r.status}`,
              now
            });
            return;
          }
          const xml = await readResponseTextCapped(r, 131_072);
          const itemMatches = [...xml.matchAll(/<(?:item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/(?:item|entry)>/gi)].slice(0, 18);
          let matchedFeedRecords = 0;

          for (const m of itemMatches) {
            const block = m[1];
            const rawTitle = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
            const rawDesc =
              block.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] ||
              block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ||
              block.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] ||
              "";
            const rawPubDate =
              block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] ||
              block.match(/<published[^>]*>([\s\S]*?)<\/published>/i)?.[1] ||
              block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i)?.[1] ||
              block.match(/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/i)?.[1] ||
              "";
            const rawGuid =
              block.match(/<guid[^>]*>([\s\S]*?)<\/guid>/i)?.[1] ||
              block.match(/<id[^>]*>([\s\S]*?)<\/id>/i)?.[1] ||
              block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] ||
              block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] ||
              rawTitle;

            const title = decodeXmlEntities(rawTitle);
            if (!title || title.length < 10) continue;
            const desc = decodeXmlEntities(rawDesc)
              .replace(/<[^>]+>/g, " ")
              .replace(/\s+/g, " ")
              .trim();
            const combinedText = desc && desc.length > 8 ? `${title} — ${desc.slice(0, 320)}` : title;

            const pubTs = Date.parse(decodeXmlEntities(rawPubDate));
            if (!Number.isFinite(pubTs)) continue;
            const effectiveTs = pubTs;
            if (now - effectiveTs > 12 * 3600 * 1000) continue;

            if (isProtectedDefenseInfrastructureText(combinedText)) continue;

            const cleanRef = `rss-${feed.id}-${decodeXmlEntities(rawGuid)
              .replace(/[^a-zA-Z0-9_-]/g, "")
              .slice(-36)}`;

            // OPSEC: extract ONLY verified strike impact events (`type === "impact"`), never air-defense interceptions
            if (!this.seenImpactRefs.has(cleanRef) && now - effectiveTs <= 90 * 60 * 1000) {
              const impact = parseOsintImpact(combinedText, effectiveTs);
              if (impact && impact.type === "impact") {
                if (this.seenImpactRefs.size > 2000) {
                  const first = this.seenImpactRefs.values().next().value;
                  if (first !== undefined) this.seenImpactRefs.delete(first);
                }
                this.seenImpactRefs.add(cleanRef);
                this.pendingImpactEvents.push({
                  ...impact,
                  id: `evt-${cleanRef}`,
                  channel: feed.label
                });
              }
            }

            // STRICT ACTIVE-THREAT PROVENANCE GATE:
            // Only genuinely active in-flight aerial threat / active air-defense headlines may enter
            // corroboration, trajectory dispatches, or the live air-defense feed.
            // Strictly excludes Red Cross aid, aftermath/casualty recaps, diplomatic reactions & interviews!
            if (!isActiveAirThreatBulletin(combinedText)) {
              continue;
            }

            const ageMs = now - effectiveTs;
            if (ageMs < -60_000 || ageMs > 25 * 60 * 1000) {
              continue;
            }

            // Extract ONLY genuinely fresh (<= 20 min) active trajectory & breaking local dispatches
            if (
              ageMs <= 20 * 60 * 1000 &&
              /курсом на|напрямку|летять|летить|прямує|прямують|швидкісн|над містом|фіксують|проліт|ударн[іи]й?\s+бпла|реактивн[іи]й?\s+бпла|ракета\s+на|каб\s+на/iu.test(
                combinedText
              )
            ) {
              const alreadyCached = this.cachedChronologyDispatches.some((d) => d.text === title);
              if (!alreadyCached) {
                this.cachedChronologyDispatches.unshift({
                  text: combinedText.slice(0, 260),
                  publishedAt: effectiveTs
                });
                this.cachedChronologyDispatches = this.cachedChronologyDispatches
                  .filter((d) => now - d.publishedAt <= 20 * 60 * 1000)
                  .slice(0, 14);
              }
            }

            const place = findCityInText(combinedText);
            if (place && isInsideUkraineGeo(place.lat, place.lon)) {
              const rssTargetType: TrackType = /ракет|баліст|іскандер|кинджал|калібр|міг-31|х-101|х-59|х-69/i.test(combinedText)
                ? "munition"
                : /каб|умпк|авіабомб|фаб/i.test(combinedText)
                ? "bomb"
                : /бпла|дрон|шахед|геран|гербер|пароді|італмас|реактив|zala|supercam|орлан|молнія/i.test(combinedText)
                ? "uav"
                : "unknown";
              if (rssTargetType === "unknown") continue;

              const rssAuth = validatePublicWarningAuthenticity({
                channel: feed.id,
                text: combinedText,
                publishedAt: effectiveTs,
                now,
                maxAgeMs: 25 * 60 * 1000,
                lat: place.lat,
                lon: place.lon,
                targetType: rssTargetType,
                hasExplicitClass: true
              });
              if (!rssAuth.valid) continue;

              matchedFeedRecords += 1;

              const rssModel =
                /геран[ьі]?\s*-?\s*5(?!\d)|geran\s*-?\s*5(?!\d)/i.test(combinedText)
                  ? "Герань-5 (реактивний БпЛА)"
                  : /геран[ьі]?\s*-?\s*4(?!\d)|geran\s*-?\s*4(?!\d)/i.test(combinedText)
                  ? "Герань-4 (ударний БпЛА)"
                  : /геран[ьі]?\s*-?\s*3(?!\d)|geran\s*-?\s*3(?!\d)|shahed\s*-?\s*238/i.test(combinedText)
                  ? "Герань-3 / Shahed-238 (реактивний БпЛА)"
                  : /геран[ьі]?\s*-?\s*2(?!\d)|geran\s*-?\s*2(?!\d)|shahed\s*-?\s*136|шахед-?\s*136/i.test(combinedText)
                  ? "Герань-2 / Shahed-136 (ударний БпЛА)"
                  : /шахед|shahed/i.test(combinedText)
                  ? "Ударний БпЛА (Герань / Shahed)"
                  : /гербер/i.test(combinedText)
                  ? "Гербера (БпЛА / імітатор)"
                  : /пароді/i.test(combinedText)
                  ? "Пародія (БпЛА-імітатор)"
                  : /італмас/i.test(combinedText)
                  ? "Італмас (ударний БпЛА)"
                  : /молні|молния/i.test(combinedText)
                  ? "Молнія (ударний БпЛА)"
                  : /ланцет/i.test(combinedText)
                  ? "Ланцет (баражуючий боєприпас)"
                  : rssTargetType === "munition"
                  ? "Ракетна загроза"
                  : rssTargetType === "bomb"
                  ? "КАБ / УМПК"
                  : /реактив/i.test(combinedText)
                  ? "Реактивний БпЛА"
                  : /гербер|пароді|імітат|розвід|zala|supercam|орлан/i.test(combinedText)
                  ? "БпЛА-імітатор / розвідник"
                  : "БпЛА (тип не уточнено)";

              const parsedRss = parseOsintBulletin(combinedText, effectiveTs, now)[0];
              const exists = this.recentCorroboratingBulletins.some(
                (b) => `${b.channel}:${b.text.slice(0, 48)}` === `${feed.id}:${title.slice(0, 48)}`
              );
              if (!exists) {
                this.recentCorroboratingBulletins.unshift({
                  text: combinedText.slice(0, 260),
                  publishedAt: effectiveTs,
                  lat: place.lat,
                  lon: place.lon,
                  targetType: parsedRss?.observation.type && parsedRss.observation.type !== "unknown" ? parsedRss.observation.type : rssTargetType,
                  model: (parsedRss?.observation.meta?.model as string) || rssModel,
                  heading: parsedRss?.observation.heading,
                  channel: feed.id
                });
                this.recentCorroboratingBulletins = this.recentCorroboratingBulletins
                  .filter((b) => now - b.publishedAt <= 25 * 60 * 1000)
                  .slice(0, 48);
              }

              rssPersist.push({
                postRef: cleanRef,
                channel: feed.id,
                text: combinedText.slice(0, 400),
                publishedAt: effectiveTs,
                targetType: rssTargetType,
                oblast: place.oblast,
                cityName: place.nameUk,
                lat: place.lat,
                lon: place.lon,
                model: rssModel
              });
            }
          }

          this.recordFeedResult(feed.id, feed.label, {
            ok: true,
            httpStatus: r.status,
            recordsCount: matchedFeedRecords,
            now
          });
        } catch (err) {
          this.recordFeedResult(feed.id, feed.label, {
            ok: false,
            httpStatus: null,
            recordsCount: 0,
            error: err instanceof Error ? err.message : "Помилка мережі",
            now
          });
        }
      })
      );
    }

    if (rssPersist.length > 0) {
      void intelligenceStore.saveBulletins(rssPersist);
    }
  }
}
