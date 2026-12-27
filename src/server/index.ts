import { createReadStream, existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { WebSocketServer } from "ws";
import { createTelegramBot } from "./bot/telegramBot.js";
import telegramWebhookHandler from "../../api/telegram/webhook.js";
import { sendBotMessage, messageDeletionService, cleanupOutboundPacing, SIX_HOURS_MS, THIRTY_MINUTES_MS, TEST_TTL_MS } from "./bot/messageDeletionService.js";
import { cleanupChatInboundRateLimits, isBlockedCooldownActive, verifyTelegramWebAppInitData } from "./bot/botAccessGuard.js";
import {
  createStarsInvoiceLink,
  getDonationsSummary,
  getTelegramBotStarTransactions,
  STARS_PRESET_AMOUNTS
} from "./bot/starsPaymentService.js";
export { sendBotMessage, messageDeletionService, SIX_HOURS_MS, THIRTY_MINUTES_MS, TEST_TTL_MS };
import { env } from "./config/env.js";
import { AiBriefingService } from "./core/aiBriefing.js";
import { TrackManager } from "./core/trackManager.js";
import { RadarHub } from "./ws/hub.js";
import type { Observation } from "./domain/types.js";
import { parseOsintText } from "./ingest/osintParser.js";
import { normalizeSdrPayload, type SdrPayload } from "./ingest/sdrGateway.js";
import { AirplanesLiveSource } from "./sources/airplanesLive.js";
import { OpenskyAdsbLolSource } from "./sources/openskyAdsbLol.js";
import { LocalReceiverSource } from "./sources/localReceiver.js";
import { PublicOsintFeedSource } from "./sources/publicOsintFeed.js";
import { toObservation } from "./domain/unifiedObservation.js";
import { AlertsInUaSource } from "./sources/alertsInUa.js";
import { FirmsThermalSource } from "./sources/firmsThermal.js";
import { DeepStateFrontlineSource } from "./sources/deepstateFrontline.js";
import { OpenMeteoWindSource } from "./sources/openMeteoWind.js";
import { getRustWasmInfo } from "../common/fastGeoKernel.js";
import { SourceHealthTracker } from "./sources/sourceHealth.js";
import { AdsbUnifiedSource } from "./sources/adsbUnifiedSource.js";
import { OpenSkyLiveSource } from "./sources/openskyLive.js";
import { SdrReceiverSource } from "./sources/sdrReceiver.js";
import { GroundSensorSource } from "./sources/groundSensor.js";
import { SatelliteCoordinateSource } from "./sources/satelliteCoordinateSource.js";
import { PrivateIntelConnector, verifyPrivateIntelSignature } from "./sources/privateIntelConnector.js";
import { resilientPollerManager } from "./core/resilientPoller.js";
import crypto from "node:crypto";
import { timeCalibrationService } from "./core/timeCalibration.js";
import { impactManager } from "./core/impactManager.js";
import {
  isCitizenAirDefenseOrMilitaryReport,
  isProtectedDefenseInfrastructureText
} from "./domain/opsecGuard.js";
import { sourceRegistry } from "./sources/SourceRegistry.js";
import { earthObservationService } from "./sources/earthObservation.js";
import { backendAiEngine } from "./core/backendAiEngine.js";
import { pingDb, getPool, query, getDbPoolDiagnostics } from "./db/pool.js";
import { initSchema } from "./db/schema.js";
import {
  isControlledUkraineLocation,
  setDynamicOccupiedPolygons,
  UKRAINE_CITIES
} from "./sources/ukraineGeo.js";
import { checkpointService } from "./db/checkpointService.js";
import { intelligenceStore } from "./db/intelligenceStore.js";
import { watchdogService } from "./db/watchdogService.js";
import { productionObservability } from "./core/observability.js";
import { uncertaintyEventManager } from "./core/uncertaintyEventManager.js";
import { createLogger } from "./observability/logger.js";
import { failureMonitor } from "./observability/failureMonitor.js";
import { lifecycleCleanupService, RETENTION_POLICY } from "./core/lifecyclePolicy.js";
import {
  AlertSubscribeSchema,
  CitizenReportSchema,
  ClientDiagnosticsSchema,
  LocationSaveSchema,
  OsintFeedQuerySchema,
  OsintIngestSchema,
  PrivateIntelIngestSchema,
  ReplayQuerySchema,
  SdrIngestSchema,
  StarsInvoiceRequestSchema,
  parseJsonWithSchema,
  parseWithSchema
} from "./validation/schemas.js";

const log = createLogger("server");

const DIST_CLIENT = resolve(process.cwd(), "dist/client");
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".geojson": "application/geo+json; charset=utf-8",
  ".pmtiles": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2"
};

const trackManager = new TrackManager(sourceRegistry);
const alertsSource = new AlertsInUaSource();
const firmsSource = new FirmsThermalSource();
const frontlineSource = new DeepStateFrontlineSource();
const windSource = new OpenMeteoWindSource();
const airplanesSource = new AirplanesLiveSource();
const openskyLolSource = new OpenskyAdsbLolSource();
const openskyLiveSource = new OpenSkyLiveSource();
const sdrReceiverSource = new SdrReceiverSource();
const groundSensorSource = new GroundSensorSource();
const satelliteCoordSource = new SatelliteCoordinateSource();
const localReceiverSource = new LocalReceiverSource();
const publicOsintSource = new PublicOsintFeedSource();
const privateIntelSource = new PrivateIntelConnector();
const healthTracker = new SourceHealthTracker();
sourceRegistry.setHealthTracker(healthTracker);

// Declare explicit configuration status & realistic freshness windows for every source
healthTracker.setSourceConfig("adsb.lol", true, undefined, 135_000, 9_000);
healthTracker.setSourceConfig("airplanes.live", true, undefined, 90_000, 8_000);
healthTracker.setSourceConfig(
  "opensky.live",
  openskyLiveSource.isConfigured(),
  "Опціональний канал: для хмарного IP потрібна авторизація OPENSKY_USERNAME/PASSWORD (активні adsb.lol та adsb.fi)",
  150_000
);
healthTracker.setSourceConfig("alerts.in.ua", true, undefined, 90_000, 8_000);
healthTracker.setSourceConfig("public.osint", true, undefined, 90_000, 10_000);
healthTracker.setSourceConfig("nasa-firms", true, undefined, 180_000, 15_000);
healthTracker.setSourceConfig("deepstate.frontline", true, undefined, 1_500_000, 15_000);
healthTracker.setSourceConfig("open-meteo", true, undefined, 180_000, 8_000);
healthTracker.setSourceConfig("sdr.receiver", sdrReceiverSource.isConfigured(), "Локальний SDR-приймач не підключено (не задано SDR_FEED_URL)", 60_000);
healthTracker.setSourceConfig("ground.sensor", groundSensorSource.isConfigured(), "Наземний сенсор не підключено (не задано GROUND_SENSOR_URL)", 60_000);
healthTracker.setSourceConfig("satellite.eo_coords", satelliteCoordSource.isConfigured(), "Оптичний супутниковий канал не підключено (не задано SATELLITE_EO_URL)", 120_000);
healthTracker.setSourceConfig("earth-observation", false, "Провайдер супутникової оптики не налаштовано", 180_000);
healthTracker.setSourceConfig("local.sdr", false, "Локальний dump1090 вимкнено в хмарному середовищі", 60_000);
healthTracker.setSourceConfig("simulator", false, "Синтетична симуляція суворо вимкнена у production", 60_000);
healthTracker.setSourceConfig("manual", true, "Активується при отриманні рапортів очевидців", 300_000);
healthTracker.setSourceConfig("ukraine-alarm", false, "Вбудовано в public.osint (UkraineAlarm v3)", 90_000);
healthTracker.setSourceConfig("kyiv-digital", false, "Не підключено (немає офіційного публічного API)", 90_000);
healthTracker.setSourceConfig(
  "private.intel",
  privateIntelSource.isConfigured(),
  "Авторизований канал закритих джерел готовий (очікує PRIVATE_INTEL_FEEDS або POST /api/ingest/private-intel)",
  90_000,
  8_000
);
sourceRegistry.register(
  "airplanes.live",
  "adsb_mlat",
  airplanesSource,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION"],
    canCreateTrack: true,
    canClassify: false,
    canProvidePosition: true,
    canProvideAltitude: true,
    canProvideSpeed: true,
    evidenceFamily: "adsb_mlat",
    evidenceTypes: ["adsb", "mlat", "hex", "squawk", "sensor", "direct_adsb"],
  }
);

sourceRegistry.register(
  "adsb.lol",
  "adsb_mlat",
  openskyLolSource,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION"],
    canCreateTrack: true,
    canClassify: false,
    canProvidePosition: true,
    canProvideAltitude: true,
    canProvideSpeed: true,
    evidenceFamily: "adsb_mlat",
    evidenceTypes: ["adsb", "mlat", "hex", "squawk", "sensor", "direct_adsb"],
  }
);

sourceRegistry.register(
  "opensky.live",
  "adsb_mlat",
  openskyLiveSource,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION"],
    canCreateTrack: true,
    canClassify: false,
    canProvidePosition: true,
    canProvideAltitude: true,
    canProvideSpeed: true,
    evidenceFamily: "adsb_mlat",
    evidenceTypes: ["adsb", "mlat", "hex", "squawk", "sensor", "direct_adsb"],
  }
);

sourceRegistry.register(
  "sdr.receiver",
  "sdr_local",
  sdrReceiverSource,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION"],
    canCreateTrack: true,
    canClassify: false,
    canProvidePosition: true,
    canProvideAltitude: true,
    canProvideSpeed: true,
    evidenceFamily: "sdr_local",
    evidenceTypes: ["sdr", "adsb"],
  }
);

sourceRegistry.register(
  "ground.sensor",
  "radar_ground",
  groundSensorSource,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION"],
    canCreateTrack: true,
    canClassify: true,
    canProvidePosition: true,
    canProvideAltitude: true,
    canProvideSpeed: true,
    evidenceFamily: "radar_ground",
    evidenceTypes: ["radar", "acoustic", "optical"],
  }
);

sourceRegistry.register(
  "satellite.eo_coords",
  "satellite_coords",
  satelliteCoordSource,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION"],
    canCreateTrack: true,
    canClassify: false,
    canProvidePosition: true,
    canProvideAltitude: false,
    canProvideSpeed: true,
    evidenceFamily: "satellite_coords",
    evidenceTypes: ["sar", "optical", "thermal"],
  }
);

sourceRegistry.register(
  "alerts.in.ua",
  "threat_alert",
  alertsSource,
  {
    primaryCapability: "THREAT_ALERT",
    capabilities: ["THREAT_ALERT"],
    canCreateTrack: false,
    canClassify: false,
    canProvidePosition: false,
    canProvideAltitude: false,
    canProvideSpeed: false,
    evidenceFamily: "threat_alert",
    evidenceTypes: ["alert"],
  }
);

sourceRegistry.register(
  "open-meteo",
  "weather",
  windSource,
  {
    primaryCapability: "WEATHER",
    capabilities: ["WEATHER"],
    canCreateTrack: false,
    canClassify: false,
    canProvidePosition: false,
    canProvideAltitude: false,
    canProvideSpeed: false,
    evidenceFamily: "weather",
    evidenceTypes: ["weather", "wind"],
  }
);

sourceRegistry.register(
  "nasa-firms",
  "earth_observation",
  firmsSource,
  {
    primaryCapability: "EARTH_OBSERVATION",
    capabilities: ["EARTH_OBSERVATION"],
    canCreateTrack: false,
    canClassify: false,
    canProvidePosition: true,
    canProvideAltitude: false,
    canProvideSpeed: false,
    evidenceFamily: "earth_observation",
    evidenceTypes: ["thermal", "satellite_viirs_modis"],
  }
);

sourceRegistry.register(
  "earth-observation",
  "earth_observation",
  earthObservationService as any,
  {
    primaryCapability: "EARTH_OBSERVATION",
    capabilities: ["EARTH_OBSERVATION"],
    canCreateTrack: false,
    canClassify: false,
    canProvidePosition: false,
    canProvideAltitude: false,
    canProvideSpeed: false,
    evidenceFamily: "earth_observation",
    evidenceTypes: ["sar", "optical", "multispectral"],
  }
);

sourceRegistry.register(
  "local.sdr",
  "sdr_local",
  localReceiverSource,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION"],
    canCreateTrack: false,
    canClassify: false,
    canProvidePosition: false,
    canProvideAltitude: false,
    canProvideSpeed: false,
    evidenceFamily: "sdr_local",
    evidenceTypes: ["sdr"],
  },
  { disabled: true }
);

sourceRegistry.register(
  "public.osint",
  "osint",
  publicOsintSource as any,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION", "THREAT_ALERT"],
    canCreateTrack: true,
    canClassify: true,
    canProvidePosition: true,
    canProvideAltitude: true,
    canProvideSpeed: true,
    evidenceFamily: "osint",
    evidenceTypes: [
      "osint",
      "threat_alert",
      "official_air_force_bulletin",
      "air_defense_osint",
      "osint_threat_report",
      "public_osint_message",
      "channel_",
      "shahed_acoustic_signature",
      "reactive_uav",
      "cruise_missile_profile"
    ],
  }
);

sourceRegistry.register(
  "private.intel",
  "radar",
  privateIntelSource,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION", "THREAT_ALERT"],
    canCreateTrack: true,
    canClassify: true,
    canProvidePosition: true,
    canProvideAltitude: true,
    canProvideSpeed: true,
    evidenceFamily: "radar_ground",
    evidenceTypes: ["private_authenticated_intel", "direct_sensor_telemetry", "verified_intel_report"]
  },
  { disabled: !privateIntelSource.isConfigured() }
);

sourceRegistry.register(
  "manual",
  "manual",
  {} as any,
  {
    primaryCapability: "TRACK_POSITION",
    capabilities: ["TRACK_POSITION", "THREAT_ALERT"],
    canCreateTrack: true,
    canClassify: true,
    canProvidePosition: true,
    canProvideAltitude: true,
    canProvideSpeed: true,
    evidenceFamily: "manual",
    evidenceTypes: [
      "manual",
      "citizen_report",
      "acoustic_report",
      "visual_spotter",
      "threat_visual",
      "air_defense_intercept"
    ],
  }
);

sourceRegistry.register(
  "ukraine-alarm",
  "threat_alert",
  {} as any,
  {
    primaryCapability: "THREAT_ALERT",
    capabilities: ["THREAT_ALERT"],
    canCreateTrack: false,
    canClassify: false,
    canProvidePosition: false,
    canProvideAltitude: false,
    canProvideSpeed: false,
    evidenceFamily: "threat_alert",
    evidenceTypes: ["alert"],
  },
  { disabled: true }
);

sourceRegistry.register(
  "kyiv-digital",
  "threat_alert",
  {} as any,
  {
    primaryCapability: "THREAT_ALERT",
    capabilities: ["THREAT_ALERT"],
    canCreateTrack: false,
    canClassify: false,
    canProvidePosition: false,
    canProvideAltitude: false,
    canProvideSpeed: false,
    evidenceFamily: "threat_alert",
    evidenceTypes: ["alert"],
  },
  { disabled: true }
);

const MAX_BODY_BYTES = 64 * 1024; // 64 KB strict payload ceiling against DoS
const REPORT_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const REPORT_RATE_LIMIT_MAX = 3;
const reportRateLimits = new Map<string, number[]>();
const STARS_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const STARS_RATE_LIMIT_MAX = 15;
const starsRateLimits = new Map<string, number[]>();
const LOCATION_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const LOCATION_RATE_LIMIT_MAX = 20;
const locationRateLimits = new Map<string, number[]>();

const timingSafeEqualStr = (a: string, b: string): boolean => {
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
};

const extractHeaderToken = (req: IncomingMessage): string =>
  (typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"].trim() : "") ||
  (typeof req.headers.authorization === "string"
    ? req.headers.authorization.replace(/^Bearer\s+/i, "").trim()
    : "");

const isAuthorizedAdmin = (req: IncomingMessage): boolean => {
  const adminKey = (process.env.ADMIN_API_KEY || "").trim();
  if (!adminKey) return false;
  const headerKey = extractHeaderToken(req);
  return headerKey.length > 0 && timingSafeEqualStr(headerKey, adminKey);
};

const isAuthorizedAdminOrIngest = (req: IncomingMessage): boolean => {
  const candidates = [process.env.ADMIN_API_KEY, process.env.INGEST_API_KEY]
    .map((s) => (s || "").trim())
    .filter(Boolean);
  if (candidates.length === 0) return false;
  const headerKey = extractHeaderToken(req);
  return headerKey.length > 0 && candidates.some((secret) => timingSafeEqualStr(headerKey, secret));
};

const isAuthorizedCron = (req: IncomingMessage): boolean => {
  const configured = [process.env.CRON_SECRET, process.env.ADMIN_API_KEY]
    .map((s) => (s || "").trim())
    .filter(Boolean);
  if (configured.length === 0) {
    return process.env.NODE_ENV !== "production";
  }
  const headerKey = extractHeaderToken(req);
  return headerKey.length > 0 && configured.some((secret) => timingSafeEqualStr(headerKey, secret));
};

let cachedSourcesTest: { at: number; results: Record<string, any> } | null = null;

const isAuthorizedPrivateIntel = (req: IncomingMessage): boolean => {
  const candidates = [
    process.env.PRIVATE_INTEL_TOKEN,
    process.env.INGEST_API_KEY,
    process.env.ADMIN_API_KEY
  ]
    .map((s) => (s || "").trim())
    .filter(Boolean);
  if (candidates.length === 0) return false;
  const headerKey = extractHeaderToken(req);
  if (!headerKey) return false;
  return candidates.some((secret) => timingSafeEqualStr(headerKey, secret));
};

// Cached DB health snapshot so /health NEVER blocks >2.5s when Neon Postgres wakes from serverless sleep
let cachedHealthDb: {
  at: number;
  dbHealth: { ok: boolean; latencyMs?: number; error?: string };
  intelDbStats: { connected: boolean; bulletinsStored: number; snapshotsStored: number; inMemoryBulletins: number; lastPersistAt: number };
} | null = null;

const getFastDbHealthSnapshot = async () => {
  const now = Date.now();
  if (cachedHealthDb && now - cachedHealthDb.at < 8_000) {
    return cachedHealthDb;
  }
  const withTimeout = <T>(p: Promise<T>, fallback: T, ms = 2_500): Promise<T> =>
    Promise.race([
      p,
      new Promise<T>((resolve) => {
        const t = setTimeout(() => resolve(fallback), ms);
        t.unref();
      })
    ]);

  const [dbHealth, intelDbStats] = await Promise.all([
    withTimeout(pingDb(), cachedHealthDb?.dbHealth ?? { ok: false, error: "DB ping timeout (2.5s)" }, 2_500),
    withTimeout(
      intelligenceStore.getStats(),
      cachedHealthDb?.intelDbStats ?? {
        connected: false,
        bulletinsStored: 0,
        snapshotsStored: 0,
        inMemoryBulletins: 0,
        lastPersistAt: 0
      },
      2_500
    )
  ]);

  cachedHealthDb = { at: now, dbHealth, intelDbStats };
  return cachedHealthDb;
};

const buildCanonicalSyncState = (dbOk: boolean) => {
  const alertMeta = alertsSource.getMetadata();
  const feeds = publicOsintSource.getFeedDiagnostics();
  const feedsOnline = feeds.filter((f) => f.status === "live" || f.status === "empty").length;
  return {
    seq: trackManager.getSequence(),
    updatedAt: Date.now(),
    releaseSha: RELEASE_SHA,
    dbOk,
    activeTargets: trackManager.snapshot(false).length,
    activeAlerts: trackManager.getActiveAlertOblasts().length,
    alertSource: alertMeta.source,
    alertStatus: alertMeta.status,
    alertConfirmedAt: alertMeta.lastConfirmedAt,
    feedsOnline,
    feedsTotal: feeds.length,
    privateIntelConfigured: privateIntelSource.isConfigured(),
    circuitsOpen: resilientPollerManager.getOpenCircuitNames()
  };
};

const pruneRateLimitMap = (map: Map<string, number[]>, windowMs: number, now: number, maxSize = 2000): void => {
  if (map.size <= maxSize) return;
  for (const [k, list] of map.entries()) {
    const alive = list.filter((ts) => now - ts < windowMs);
    if (alive.length === 0) map.delete(k);
    else map.set(k, alive);
  }
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
};

const checkReportRateLimit = (ip: string, now = Date.now()): boolean => {
  const key = ip || "unknown";
  const recent = (reportRateLimits.get(key) ?? []).filter((ts) => now - ts < REPORT_RATE_LIMIT_WINDOW_MS);
  if (recent.length >= REPORT_RATE_LIMIT_MAX) {
    reportRateLimits.set(key, recent);
    return false;
  }
  recent.push(now);
  reportRateLimits.set(key, recent);
  pruneRateLimitMap(reportRateLimits, REPORT_RATE_LIMIT_WINDOW_MS, now);
  return true;
};

const checkStarsRateLimit = (ip: string, now = Date.now()): boolean => {
  const key = ip || "unknown";
  const recent = (starsRateLimits.get(key) ?? []).filter((ts) => now - ts < STARS_RATE_LIMIT_WINDOW_MS);
  if (recent.length >= STARS_RATE_LIMIT_MAX) {
    starsRateLimits.set(key, recent);
    return false;
  }
  recent.push(now);
  starsRateLimits.set(key, recent);
  pruneRateLimitMap(starsRateLimits, STARS_RATE_LIMIT_WINDOW_MS, now);
  return true;
};

const checkLocationRateLimit = (ip: string, now = Date.now()): boolean => {
  const key = ip || "unknown";
  const recent = (locationRateLimits.get(key) ?? []).filter((ts) => now - ts < LOCATION_RATE_LIMIT_WINDOW_MS);
  if (recent.length >= LOCATION_RATE_LIMIT_MAX) {
    locationRateLimits.set(key, recent);
    return false;
  }
  recent.push(now);
  locationRateLimits.set(key, recent);
  pruneRateLimitMap(locationRateLimits, LOCATION_RATE_LIMIT_WINDOW_MS, now);
  return true;
};

const verifyRequestTelegramSession = (
  req: IncomingMessage,
  claimedUserId?: number
): { ok: true } | { ok: false; error: string } => {
  const rawHeader = req.headers["x-telegram-init-data"];
  const initData = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || "").trim();
  const hasBotToken = Boolean(env.botToken && env.botToken !== "YOUR_TELEGRAM_BOT_TOKEN");
  if (!initData) {
    // Strictly fail closed in production when Telegram userId is claimed and BOT_TOKEN is active
    if (
      process.env.NODE_ENV === "production" &&
      hasBotToken &&
      typeof claimedUserId === "number" &&
      Number.isFinite(claimedUserId) &&
      claimedUserId > 0
    ) {
      return { ok: false, error: "Потрібен дійсний підпис сесії Telegram WebApp." };
    }
    return { ok: true };
  }
  if (!hasBotToken) {
    return { ok: true };
  }
  const verified = verifyTelegramWebAppInitData(initData, env.botToken);
  if (!verified.ok) {
    return { ok: false, error: "Недійсний або прострочений підпис сесії Telegram WebApp." };
  }
  if (typeof claimedUserId === "number" && Number.isFinite(claimedUserId)) {
    if (verified.userId === undefined || verified.userId !== claimedUserId) {
      return { ok: false, error: "Підпис сесії Telegram не відповідає вказаному користувачу." };
    }
  }
  return { ok: true };
};

const isChatBlockedInCooldown = async (chatId: number): Promise<boolean> => {
  if (!Number.isFinite(chatId) || chatId <= 0) return false;
  const memPref = botManager.getUserLocation(chatId);
  if (isBlockedCooldownActive(memPref)) return true;
  const pool = getPool();
  if (!pool) return false;
  try {
    const resDb = await query(
      `SELECT enabled, city_name as "cityName", updated_at as "updatedAt"
       FROM user_preferences WHERE chat_id = $1 LIMIT 1`,
      [chatId]
    );
    if (resDb.rows.length > 0) {
      return isBlockedCooldownActive({
        enabled: resDb.rows[0].enabled,
        cityName: resDb.rows[0].cityName,
        updatedAt: Number(resDb.rows[0].updatedAt || 0)
      });
    }
  } catch {
    // Fallback cleanly if DB is temporarily unreachable
  }
  return false;
};

const readBody = async (req: IncomingMessage): Promise<string> =>
  new Promise((resolveBody, rejectBody) => {
    let raw = "";
    let bytes = 0;
    let rejected = false;
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      if (rejected) return;
      bytes += Buffer.byteLength(String(chunk), "utf8");
      if (bytes > MAX_BODY_BYTES) {
        rejected = true;
        if (typeof (req as any).destroy === "function") {
          (req as any).destroy();
        }
        rejectBody(new Error("Body too large"));
        return;
      }
      raw += chunk;
    });
    req.on("end", () => {
      if (!rejected) resolveBody(raw);
    });
    req.on("error", (err) => {
      if (!rejected) rejectBody(err);
    });
  });

const RELEASE_SHA =
  process.env.RENDER_GIT_COMMIT ||
  process.env.GITHUB_SHA ||
  process.env.VERCEL_GIT_COMMIT_SHA ||
  "dev";
const SERVER_STARTED_AT = new Date().toISOString();

const json = (res: ServerResponse, statusCode: number, payload: unknown): void => {
  const raw = JSON.stringify(payload);
  const acceptEncoding = String(res.req?.headers?.["accept-encoding"] || "");
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "Permissions-Policy": "camera=(), microphone=(), payment=()",
    "X-Permitted-Cross-Domain-Policies": "none",
    "X-Release-Sha": RELEASE_SHA.slice(0, 12),
    "Access-Control-Allow-Origin": "*",
    "Vary": "Accept-Encoding"
  };
  if (raw.length >= 1024 && /\bgzip\b/i.test(acceptEncoding)) {
    const gz = gzipSync(raw, { level: 6 });
    res.writeHead(statusCode, { ...baseHeaders, "Content-Encoding": "gzip" });
    res.end(gz);
    return;
  }
  res.writeHead(statusCode, baseHeaders);
  res.end(raw);
};

const notFound = (res: ServerResponse): void => {
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found");
};

const ingestBatch = (observations: Observation[], hub: RadarHub): void => {
  for (const observation of observations) {
    trackManager.ingest(observation);
  }
  trackManager.prune();
  hub.broadcastTracks(trackManager.toPackets());
};

const getIpAddress = (req: IncomingMessage): string => {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "";
};

const resolveIpLocation = async (ip: string): Promise<Record<string, unknown> | null> => {
  if (!ip || ip.includes("127.0.0.1") || ip === "::1") {
    return null;
  }

  try {
    const response = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, {
      signal: AbortSignal.timeout(3000)
    });
    if (!response.ok) {
      return null;
    }
    const data = (await response.json()) as Record<string, unknown>;
    return data.success === false ? null : data;
  } catch {
    return null;
  }
};

const serveClient = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const url = new URL(req.url ?? "/", env.publicBaseUrl);
  let pathname = url.pathname;

  if (pathname === "/" || pathname === env.webAppPath || pathname.startsWith(`${env.webAppPath}/`)) {
    pathname = pathname.replace(env.webAppPath, "");
    if (!pathname || pathname === "/") {
      pathname = "index.html";
    }
  }

  const cleanPath = pathname.replace(/^\//, "");
  const filePath = resolve(DIST_CLIENT, cleanPath);
  const fallback = resolve(DIST_CLIENT, "index.html");
  const isContained = filePath === DIST_CLIENT || filePath.startsWith(`${DIST_CLIENT}${process.platform === "win32" ? "\\" : "/"}`);
  const candidateExists = isContained && existsSync(filePath) && statSync(filePath).isFile();

  const finalPath = candidateExists ? filePath : fallback;
  if (!existsSync(finalPath) || !statSync(finalPath).isFile()) {
    notFound(res);
    return;
  }

  const contentType = MIME_TYPES[extname(finalPath)] ?? "application/octet-stream";
  const isHashedAsset = cleanPath.startsWith("assets/");
  const cacheControl = finalPath.endsWith("index.html")
    ? "no-cache, no-store, must-revalidate, max-age=0"
    : isHashedAsset
    ? "public, max-age=31536000, immutable"
    : "public, max-age=86400, stale-while-revalidate=604800";
  const stat = statSync(finalPath);
  const rangeHeader = req.headers.range;

  if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
    const [, startStr, endStr] = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i) || [];
    const start = startStr ? Number.parseInt(startStr, 10) : 0;
    const end = endStr ? Math.min(stat.size - 1, Number.parseInt(endStr, 10)) : stat.size - 1;
    if (start >= 0 && start <= end && end < stat.size) {
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range, Content-Length"
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = createReadStream(finalPath, { start, end });
      stream.on("error", () => { if (!res.headersSent) notFound(res); else res.destroy(); });
      stream.pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range, Content-Length",
    ...(finalPath.endsWith("index.html") ? { Pragma: "no-cache", Expires: "0", "X-Frame-Options": "SAMEORIGIN" } : {})
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(finalPath);
  stream.on("error", () => { if (!res.headersSent) notFound(res); else res.destroy(); });
  stream.pipe(res);
};

const server = createServer(async (req, res) => {
  let url: URL;
  try {
    url = new URL(req.url ?? "/", env.publicBaseUrl);
  } catch {
    json(res, 400, { ok: false, error: "Malformed request URL" });
    return;
  }

  // Strict Anti-RF/RB Geo-IP Gate: block requests originating from Russia (RU) or Belarus (BY)
  const ipCountry = String(req.headers["x-vercel-ip-country"] || req.headers["cf-ipcountry"] || "")
    .trim()
    .toUpperCase();
  if (ipCountry === "RU" || ipCountry === "BY") {
    json(res, 403, {
      ok: false,
      error: "Доступ заблоковано: EYE RADAR працює виключно для резидентів підконтрольної території України."
    });
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Api-Key, Authorization, X-Telegram-Init-Data",
      "Access-Control-Max-Age": "600"
    });
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname === "/health") {
    const audit = healthTracker.getAuditReport(trackManager.snapshot(false));
    const livePositional = sourceRegistry.getLivePositionalSources().map(s => s.name);
    const liveContextual = sourceRegistry.getLiveContextualSources().map(s => s.name);
    const testSources = sourceRegistry.getTestSources().map(s => s.name);
    const offlineSources = sourceRegistry.getOfflineSources().map(s => s.name);
    const { dbHealth, intelDbStats } = await getFastDbHealthSnapshot();
    const watchdogHealth = watchdogService.getHealthStatus();
    const osintSummary = publicOsintSource.getChannelSummary();
    const alertMeta = alertsSource.getMetadata();
    const syncState = buildCanonicalSyncState(dbHealth.ok);
    const monitoringSnapshot = failureMonitor.getSnapshot();

    json(res, 200, {
      ok: true,
      releaseSha: RELEASE_SHA,
      startedAt: SERVER_STARTED_AT,
      syncState,
      database: dbHealth,
      dbPool: getDbPoolDiagnostics(),
      intelligenceDb: intelDbStats,
      osintChannels: osintSummary,
      watchdog: watchdogHealth,
      monitoring: monitoringSnapshot,
      lifecycle: lifecycleCleanupService.getStats(),
      deletionQueue: messageDeletionService.getQueueDiagnostics(),
      telegramWebhook: botManager.getWebhookDiagnostics(),
      sequenceId: trackManager.getSequence(),
      uptime: process.uptime(),
      tracks: trackManager.snapshot(false).length,
      realDataOnly: true,
      wasmGeoKernel: getRustWasmInfo(),
      wsClients: hub.getClientCount(),
      summary: {
        ...audit.summary,
        livePositionalSources: livePositional,
        liveContextualSources: liveContextual,
        testSources,
        offlineSources
      },
      sources: audit.sources,
      publicFeeds: publicOsintSource.getFeedDiagnostics(),
      privateFeeds: privateIntelSource.getFeedStatuses(),
      circuits: resilientPollerManager.getDiagnostics(),
      timeCalibration: timeCalibrationService.getAllMetrics()
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/audit") {
    const audit = healthTracker.getAuditReport(trackManager.snapshot(false));
    json(res, 200, {
      ...audit,
      timeCalibration: timeCalibrationService.getAllMetrics()
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/diagnostics/pipeline") {
    const pipeline = productionObservability.getPipelineDiagnostics(
      trackManager.snapshot(false).length,
      uncertaintyEventManager.getCount()
    );
    const audit = healthTracker.getAuditReport(trackManager.snapshot(false));
    json(res, 200, {
      ...pipeline,
      sourcesSummary: audit.summary,
      timeCalibration: timeCalibrationService.getAllMetrics()
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/uncertainty-events") {
    const events = uncertaintyEventManager.getActiveEvents();
    json(res, 200, { count: events.length, events });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/monitoring/incidents") {
    if (!isAuthorizedAdmin(req)) {
      json(res, 401, { error: "Unauthorized: admin API key required" });
      return;
    }
    json(res, 200, {
      snapshot: failureMonitor.getSnapshot(),
      history: failureMonitor.getRecentHistory(30)
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/diagnostics/client") {
    try {
      const raw = await readBody(req);
      const parsed = parseJsonWithSchema(raw, ClientDiagnosticsSchema);
      if (!parsed.ok) {
        json(res, 400, { error: "Invalid client telemetry payload", issues: parsed.issues });
        return;
      }
      productionObservability.recordClientTelemetry(parsed.data as any);
      json(res, 200, { ok: true });
    } catch {
      json(res, 400, { error: "Invalid client telemetry payload" });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/diagnostics/sources-test") {
    if (!isAuthorizedAdmin(req)) {
      json(res, 401, { error: "Unauthorized: admin API key required" });
      return;
    }
    if (cachedSourcesTest && Date.now() - cachedSourcesTest.at < 30_000) {
      json(res, 200, cachedSourcesTest.results);
      return;
    }
    const results: Record<string, any> = {};
    const testEndpoints = [
      { name: "adsb_lol_point", url: "https://api.adsb.lol/v2/point/48.8/31.2/250" },
      { name: "adsb_lol_mil", url: "https://api.adsb.lol/v2/mil" },
      { name: "adsb_fi_mil", url: "https://opendata.adsb.fi/api/v2/mil" },
      { name: "opensky_ua", url: "https://opensky-network.org/api/states/all?lamin=44.0&lomin=22.0&lamax=54.0&lomax=42.0" },
      { name: "ubilling_alerts", url: "https://ubilling.net.ua/aerialalerts/" },
      { name: "alerts_com_ua", url: "https://alerts.com.ua/api/states" },
      { name: "ukrainealarm_v3", url: "https://siren.pp.ua/api/v3/alerts" },
      { name: "deepstate_frontline", url: "https://deepstatemap.live/api/history/last" },
      { name: "nasa_firms_noaa20", url: "https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Europe_24h.csv" },
      { name: "open_meteo_ua", url: "https://api.open-meteo.com/v1/forecast?latitude=49.44&longitude=32.06&current=wind_speed_10m,wind_direction_10m" }
    ];
    await Promise.allSettled(
      testEndpoints.map(async (ep) => {
        const t0 = Date.now();
        try {
          const r = await fetch(ep.url, {
            headers: {
              "User-Agent": "EyeRadar/2.0 (Civil Airspace Awareness)",
              "Accept": "application/json,text/csv,text/plain"
            },
            signal: AbortSignal.timeout(6000)
          });
          const text = await r.text();
          let parsedLen = 0;
          try {
            const j = JSON.parse(text);
            if (Array.isArray(j)) {
              parsedLen = j.length;
            } else if (Array.isArray(j.map?.features)) {
              parsedLen = j.map.features.length;
            } else if (j.states && typeof j.states === "object" && !Array.isArray(j.states)) {
              parsedLen = Object.values(j.states).filter((s: any) => s?.alertnow).length;
            } else if (j.current) {
              parsedLen = 1;
            } else {
              parsedLen = j.total || (j.ac || j.aircraft || j.states || []).length;
            }
          } catch {
            if (text.trim().startsWith("latitude,")) {
              parsedLen = Math.max(0, text.trim().split("\n").length - 1);
            }
          }
          results[ep.name] = {
            status: r.status,
            ok: r.ok,
            latencyMs: Date.now() - t0,
            parsedCount: parsedLen,
            bodySnippet: text.slice(0, 150)
          };
        } catch (e: any) {
          results[ep.name] = { ok: false, error: e.message, latencyMs: Date.now() - t0 };
        }
      })
    );
    cachedSourcesTest = { at: Date.now(), results };
    json(res, 200, results);
    return;
  }

  if (url.pathname === "/api/telegram/webhook") {
    await telegramWebhookHandler(req, res);
    return;
  }

  if ((req.method === "GET" || req.method === "POST") && url.pathname === "/api/cron/cleanup-messages") {
    if (!isAuthorizedCron(req)) {
      json(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }
    const [result, lifecycle] = await Promise.all([
      messageDeletionService.processPendingDeletions(),
      lifecycleCleanupService.runCleanupSweep()
    ]);
    json(res, 200, {
      ok: true,
      deleted: result.deleted,
      errors: result.errors,
      queueSize: messageDeletionService.getQueueSize(),
      lifecycle,
      timestamp: Date.now()
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/bot/diagnostic-lifecycle") {
    if (!isAuthorizedAdmin(req)) {
      json(res, 401, { ok: false, error: "Unauthorized: admin API key required" });
      return;
    }
    if (!env.botToken || env.botToken === "YOUR_TELEGRAM_BOT_TOKEN") {
      json(res, 503, { ok: false, error: "BOT_TOKEN not configured" });
      return;
    }
    const rawChatId = url.searchParams.get("chatId") || env.adminId;
    const chatId = parseInt(rawChatId, 10);
    if (!Number.isFinite(chatId) || chatId <= 0) {
      json(res, 400, { ok: false, error: "Invalid chatId" });
      return;
    }
    const ttlSeconds = Math.min(30, Math.max(1, parseInt(url.searchParams.get("ttl") || "5", 10) || 5));
    const ttlMs = ttlSeconds * 1000;
    const sentAt = Date.now();

    try {
      const sendRes = await sendBotMessage(
        chatId,
        `🧪 [Eye Radar Lifecycle Audit] Diagnostic auto-delete verification: ${new Date(sentAt).toISOString()}`,
        { ttlMs }
      );

      if (!sendRes.ok || !sendRes.messageId) {
        json(res, 500, { ok: false, error: "Failed to send message: " + sendRes.error });
        return;
      }

      const messageId = sendRes.messageId;
      const deleteAt = sentAt + ttlMs;

      // Wait for TTL expiry
      await new Promise((resolve) => setTimeout(resolve, ttlMs + 2000));

      // Process pending deletions
      const procRes = await messageDeletionService.processPendingDeletions();

      // Query Neon for completion record
      let deletedAt = Date.now();
      let rowStatus = "completed";
      const pool = getPool();
      if (pool) {
        const checkRes = await query(
          "SELECT delete_at, deleted_at, status FROM bot_message_deletion_queue WHERE chat_id = $1 AND message_id = $2",
          [chatId, messageId]
        );
        if (checkRes.rows.length > 0) {
          deletedAt = Number(checkRes.rows[0].deleted_at || Date.now());
          rowStatus = checkRes.rows[0].status;
        }
      }

      // Verify deletion directly with Telegram API
      let telegramAbsent = true;
      try {
        const tgCheck = await fetch(`https://api.telegram.org/bot${env.botToken}/deleteMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, message_id: messageId })
        }).then((r) => r.json());
        telegramAbsent = !tgCheck.ok && tgCheck.description?.includes("message to delete not found");
      } catch {}

      json(res, 200, {
        ok: true,
        message_id: messageId,
        sent_at: sentAt,
        delete_at: deleteAt,
        deleted_at: deletedAt,
        status: "DONE",
        telegramAbsent,
        procRes
      });
      return;
    } catch {
      json(res, 500, { ok: false, error: "Internal diagnostic error" });
      return;
    }
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/tracks/") && url.pathname.endsWith("/diagnostic")) {
    const rawId = url.pathname.replace("/api/tracks/", "").replace("/diagnostic", "");
    let id = rawId;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      json(res, 400, { ok: false, error: "Malformed track id encoding" });
      return;
    }
    const diag = trackManager.getTrackDiagnostic(id);
    if (diag) {
      json(res, 200, diag);
    } else {
      notFound(res);
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/status") {
    const audit = healthTracker.getAuditReport(trackManager.snapshot(false));
    const livePositional = sourceRegistry.getLivePositionalSources().map(s => s.name);
    const liveContextual = sourceRegistry.getLiveContextualSources().map(s => s.name);
    const testSources = sourceRegistry.getTestSources().map(s => s.name);
    const offlineSources = sourceRegistry.getOfflineSources().map(s => s.name);
    json(res, 200, {
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      tracksCount: trackManager.snapshot(false).length,
      wsClients: hub.getClientCount(),
      sources: audit.sources,
      publicFeeds: publicOsintSource.getFeedDiagnostics(),
      summary: {
        ...audit.summary,
        livePositionalSources: livePositional,
        liveContextualSources: liveContextual,
        testSources,
        offlineSources
      },
      realDataOnly: true
    });
    return;
  }

  if (req.method === "GET" && (url.pathname === "/api/tracks" || url.pathname === "/api/targets")) {
    const list = trackManager.snapshot(false);
    if (url.pathname === "/api/targets") {
      const osintMessages = list.filter((t) => t.dataCategory === "osint_message" || t.evidenceFamilies?.includes("osint") || t.evidenceFamilies?.includes("manual")).length;
      const sensorObservations = list.length - osintMessages;
      const alertMeta = alertsSource.getMetadata();
      const compactTracks = list.map((t) => {
        const isTextual =
          t.dataCategory === "osint_message" ||
          t.evidenceFamilies?.includes("osint") ||
          t.evidenceFamilies?.includes("manual");
        return {
          ...t,
          heading: isTextual
            ? (typeof t.measuredHeading === "number" && Number.isFinite(t.measuredHeading) ? t.measuredHeading : -1)
            : t.heading,
          provenanceChain: Array.isArray(t.provenanceChain) ? t.provenanceChain.slice(0, 2) : [],
          measuredHistory: Array.isArray(t.measuredHistory) ? t.measuredHistory.slice(-5) : []
        };
      });
      json(res, 200, {
        count: list.length,
        syncState: buildCanonicalSyncState(cachedHealthDb?.dbHealth.ok ?? true),
        categories: {
          sensorObservations,
          osintMessages,
          officialAlertsActive: trackManager.getActiveAlertOblasts().length,
          officialAlertsStatus: alertMeta.status,
          officialAlertsUpdatedAt: alertMeta.lastConfirmedAt
        },
        tracks: compactTracks
      });
    } else {
      json(res, 200, list);
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/config") {
    json(res, 200, {
      wsUrl: `${env.publicBaseUrl.replace(/^http/, "ws")}${env.wsPath}`,
      mapStyleUrl: env.mapStyleUrl,
      pmtilesUrl: env.pmtilesUrl || undefined
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/alerts") {
    const alerts = await alertsSource.fetchAlerts();
    const meta = alertsSource.getMetadata();
    const history = await lifecycleCleanupService.getOfficialAlertHistory(20);
    const missileThreatOblasts = alertsSource.getMissileThreatOblasts();
    json(res, 200, {
      dataCategory: "official_alert",
      status: meta.status,
      source: meta.source,
      sourceAvailable: meta.sourceAvailable,
      stale: meta.stale,
      lastConfirmedAt: meta.lastConfirmedAt,
      updatedAt: meta.updatedAt,
      lastAttemptAt: meta.lastAttemptAt,
      consecutiveFailures: meta.consecutiveFailures,
      lastError: meta.lastError,
      alerts,
      missileThreatOblasts,
      count: alerts.length,
      history
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/alerts/history") {
    const history = await lifecycleCleanupService.getOfficialAlertHistory(40);
    json(res, 200, {
      dataCategory: "official_alert",
      retentionDays: 30,
      count: history.length,
      history
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/osint/feed") {
    const q = parseWithSchema({ limit: url.searchParams.get("limit") ?? 25 }, OsintFeedQuerySchema);
    const limit = q.ok ? q.data.limit : 25;
    const items = publicOsintSource.getLiveFeed(limit);
    json(res, 200, {
      count: items.length,
      channels: publicOsintSource.getChannelSummary(),
      items
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/replay") {
    const q = parseWithSchema({ offsetSec: url.searchParams.get("offsetSec") ?? 0 }, ReplayQuerySchema);
    const offsetSec = q.ok ? q.data.offsetSec : 0;
    const targetTs = Date.now() - offsetSec * 1000;
    if (offsetSec >= 30) {
      const historical = await intelligenceStore.getHistoricalSnapshotNear(targetTs);
      json(res, 200, {
        timestamp: targetTs,
        offsetSec,
        available: Boolean(historical),
        source: historical ? "neon_postgres" : "no_snapshot",
        tracks: historical ?? []
      });
      return;
    }
    json(res, 200, {
      timestamp: targetTs,
      offsetSec: 0,
      available: true,
      source: "live_state",
      tracks: trackManager.snapshot(false)
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/wind") {
    try {
      const wind = await windSource.fetchWind();
      json(res, 200, { ok: true, wind, count: wind.length });
    } catch {
      json(res, 503, {
        ok: false,
        wind: [],
        count: 0,
        error: "Wind data source temporarily unavailable"
      });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/thermal") {
    try {
      const thermals = await firmsSource.fetchThermalObservations();
      json(res, 200, { ok: true, thermals, count: thermals.length });
    } catch {
      json(res, 503, {
        ok: false,
        thermals: [],
        count: 0,
        error: "Thermal data source temporarily unavailable"
      });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/frontline") {
    try {
      const snap = await frontlineSource.fetchFrontline();
      json(res, 200, { ok: true, ...snap });
    } catch {
      const cached = frontlineSource.getCached();
      if (cached) {
        json(res, 200, { ok: true, stale: true, ...cached });
      } else {
        json(res, 503, {
          ok: false,
          error: "Frontline data source temporarily unavailable"
        });
      }
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/eo/layers") {
    const layers = await earthObservationService.getLayers();
    json(res, 200, layers);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/eo/change-detection") {
    json(res, 200, {
      available: false,
      reason: "External satellite optical imagery provider not configured; synthetic change-detection grids disabled."
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/telemetry") {
    const report = productionObservability.getProductionMetrics(trackManager.snapshot(false).length);
    json(res, 200, report);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/ai/anomalies") {
    const list = trackManager.snapshot(false);
    const anomalies = list.map(t => backendAiEngine.scoreKinematicsAnomaly(t)).filter(a => a.isKinematicAnomaly);
    json(res, 200, { count: anomalies.length, anomalies });
    return;
  }

  if (req.method === "GET" && (url.pathname === "/api/briefing" || url.pathname === "/api/ai/briefing")) {
    const ai = new AiBriefingService();
    const rawCity = url.searchParams.get("city");
    const city = rawCity
      ? rawCity.replace(/[\u0000-\u001F\u007F`*_[\]<>]/g, "").trim().slice(0, 80) || undefined
      : undefined;
    const latParam = Number(url.searchParams.get("lat"));
    const lonParam = Number(url.searchParams.get("lon"));
    const userCoords =
      url.searchParams.has("lat") &&
      url.searchParams.has("lon") &&
      Number.isFinite(latParam) &&
      Number.isFinite(lonParam)
        ? { lat: latParam, lon: lonParam }
        : undefined;
    const briefing = await ai.generateBriefing({
      tracks: trackManager.snapshot(false),
      userCity: city,
      userCoords,
      activeAlerts: alertsSource.getActiveAlertOblastNames(),
      alertsStatus: alertsSource.getStatus(),
      firmsHotspotsCount: uncertaintyEventManager.getActiveEvents().filter((e) => e.sourceFamily === "thermal").length
    });
    json(res, 200, { briefing });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/location/ip") {
    const ip = getIpAddress(req);
    const resolved = await resolveIpLocation(ip);
    const isBlockedCountry =
      resolved &&
      (["RU", "BY", "RUS", "BLR", "RUSSIA", "BELARUS"].includes(String(resolved.country || "").toUpperCase()) ||
        !isControlledUkraineLocation(Number(resolved.latitude), Number(resolved.longitude)));
    json(res, 200, {
      ip,
      blocked: Boolean(isBlockedCountry),
      fallback:
        resolved && !isBlockedCountry
          ? {
              lat: resolved.latitude,
              lon: resolved.longitude,
              city: resolved.city,
              country: resolved.country
            }
          : null
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/location") {
    const rawUserId = url.searchParams.get("userId") || url.searchParams.get("chatId");
    const chatId = rawUserId ? parseInt(rawUserId, 10) : NaN;
    const sessionCheck = verifyRequestTelegramSession(req, isNaN(chatId) ? undefined : chatId);
    if (!sessionCheck.ok) {
      json(res, 403, { ok: false, error: sessionCheck.error });
      return;
    }
    try {
      const pool = getPool();
      let row: any = null;
      if (pool && !isNaN(chatId) && chatId > 0) {
        const resDb = await query(
          `SELECT chat_id as "chatId", lat, lon, city_name as "cityName", radius_km as "radiusKm",
                  enabled, sound_enabled as "soundEnabled", last_alert_state as "lastAlertState",
                  last_notified as "lastNotified", updated_at as "updatedAt"
           FROM user_preferences WHERE chat_id = $1`,
          [chatId]
        );
        if (resDb.rows.length > 0) {
          row = resDb.rows[0];
        }
      }

      if (
        row &&
        row.enabled !== false &&
        row.cityName !== "BLOCKED_OUTSIDE_UA" &&
        isControlledUkraineLocation(Number(row.lat), Number(row.lon))
      ) {
        json(res, 200, {
          ok: true,
          location: {
            lat: Number(row.lat),
            lon: Number(row.lon),
            name: row.cityName || "Збережена локація",
            radiusKm: Number(row.radiusKm || 30),
            accuracy: 15,
            source: "neon_database",
            trusted: true,
            updatedAt: Number(row.updatedAt || row.lastNotified || Date.now())
          }
        });
        return;
      }
    } catch (err) {
      console.warn("Neon userLocation direct lookup error:", err);
    }

    if (!isNaN(chatId)) {
      const pref = botManager.getUserLocation(chatId);
      if (
        pref &&
        pref.enabled !== false &&
        pref.cityName !== "BLOCKED_OUTSIDE_UA" &&
        isControlledUkraineLocation(pref.lat, pref.lon)
      ) {
        json(res, 200, {
          ok: true,
          location: {
            lat: pref.lat,
            lon: pref.lon,
            name: pref.cityName || "Збережена локація",
            radiusKm: pref.radiusKm || 30,
            accuracy: 15,
            source: "neon_database",
            trusted: true,
            updatedAt: pref.lastNotified || Date.now()
          }
        });
        return;
      }
    }
    json(res, 200, { ok: false, message: "No saved location in database" });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/location") {
    const ip = getIpAddress(req);
    if (!checkLocationRateLimit(ip)) {
      json(res, 429, { ok: false, error: "Занадто багато запитів оновлення локації. Спробуйте за хвилину." });
      return;
    }
    try {
      const raw = await readBody(req);
      const result = parseJsonWithSchema(raw, LocationSaveSchema);
      if (!result.ok) {
        json(res, 400, { error: result.error, issues: result.issues });
        return;
      }
      const parsed = result.data;
      const sessionCheck = verifyRequestTelegramSession(req, parsed.userId);
      if (!sessionCheck.ok) {
        json(res, 403, { ok: false, error: sessionCheck.error });
        return;
      }
      if (await isChatBlockedInCooldown(parsed.userId)) {
        json(res, 403, {
          ok: false,
          error: "Доступ тимчасово заблоковано на 24 години через попередню спробу входу поза підконтрольною територією України."
        });
        return;
      }
      const city = parsed.cityName || parsed.name || "Власна геопозиція";
      // Privacy minimization: store user sector coordinates at 3-decimal precision (~110m)
      const minLat = Number(parsed.lat.toFixed(3));
      const minLon = Number(parsed.lon.toFixed(3));
      if (!isControlledUkraineLocation(minLat, minLon)) {
        json(res, 403, {
          ok: false,
          error: "Доступ заблоковано: координати знаходяться поза підконтрольною територією України (РФ, РБ або за лінією фронту)."
        });
        return;
      }
      const subscribed = await botManager.subscribeUserLocation(parsed.userId, minLat, minLon, city, parsed.radiusKm ?? 35);
      if (!subscribed) {
        json(res, 403, {
          ok: false,
          error: "Доступ заблоковано: реєстрація неможлива."
        });
        return;
      }
      void botManager.broadcastThreatAlerts(trackManager.snapshot(false));
      json(res, 200, {
        ok: true,
        saved: true,
        location: {
          lat: minLat,
          lon: minLon,
          name: city,
          accuracy: 110,
          source: "verified_server",
          trusted: true,
          updatedAt: Date.now()
        }
      });
    } catch (err: any) {
      if (err?.message === "Body too large") {
        json(res, 413, { ok: false, error: "Payload too large" });
        return;
      }
      json(res, 400, { error: "Invalid payload" });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/payments/stars/info") {
    const summary = await getDonationsSummary();
    json(res, 200, {
      ok: true,
      enabled: Boolean(env.botToken && env.botToken !== "YOUR_TELEGRAM_BOT_TOKEN"),
      currency: "XTR",
      presets: [],
      botUsername: "AppEye_bot",
      directToBotOwner: true,
      totalTransactions: summary.totalTransactions,
      totalStars: summary.totalStars
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/admin/stars/summary") {
    if (!isAuthorizedAdmin(req)) {
      json(res, 401, { ok: false, error: "Unauthorized: admin API key required" });
      return;
    }
    const [dbSummary, botTransactions] = await Promise.all([
      getDonationsSummary(),
      getTelegramBotStarTransactions(20)
    ]);
    json(res, 200, {
      ok: true,
      currency: "XTR",
      botUsername: "AppEye_bot",
      directToBotOwner: true,
      ledger: dbSummary,
      telegramBotTransactions: botTransactions
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/payments/stars/invoice") {
    const ip = getIpAddress(req);
    if (!checkStarsRateLimit(ip)) {
      json(res, 429, { ok: false, error: "Занадто багато платіжних запитів. Спробуйте за кілька хвилин." });
      return;
    }
    try {
      const raw = await readBody(req);
      const parsed = parseJsonWithSchema(raw, StarsInvoiceRequestSchema);
      if (!parsed.ok) {
        json(res, 400, { ok: false, error: "Вкажіть коректну кількість Telegram Stars (від 1 до 2500)." });
        return;
      }
      if (parsed.data.userId !== undefined) {
        const sessionCheck = verifyRequestTelegramSession(req, parsed.data.userId);
        if (!sessionCheck.ok) {
          json(res, 403, { ok: false, error: sessionCheck.error });
          return;
        }
        if (await isChatBlockedInCooldown(parsed.data.userId)) {
          json(res, 403, { ok: false, error: "Доступ тимчасово обмежено." });
          return;
        }
      }
      const result = await createStarsInvoiceLink({
        amountStars: parsed.data.amountStars,
        chatId: parsed.data.userId
      });
      if (!result.ok) {
        json(res, 503, result);
        return;
      }
      json(res, 200, result);
    } catch (err: any) {
      if (err?.message === "Body too large") {
        json(res, 413, { ok: false, error: "Payload too large" });
        return;
      }
      json(res, 400, { ok: false, error: "Некоректний запит формування рахунку." });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/alerts/subscribe") {
    const ip = getIpAddress(req);
    if (!checkLocationRateLimit(ip)) {
      json(res, 429, { ok: false, error: "Занадто багато запитів підписки. Спробуйте за хвилину." });
      return;
    }
    try {
      const raw = await readBody(req);
      const result = parseJsonWithSchema(raw, AlertSubscribeSchema);
      if (!result.ok) {
        json(res, 400, { error: result.error, issues: result.issues });
        return;
      }
      const { userId: chatId, lat, lon, cityName, radiusKm } = result.data;
      const sessionCheck = verifyRequestTelegramSession(req, chatId);
      if (!sessionCheck.ok) {
        json(res, 403, { ok: false, error: sessionCheck.error });
        return;
      }
      if (await isChatBlockedInCooldown(chatId)) {
        json(res, 403, {
          ok: false,
          error: "Доступ тимчасово заблоковано на 24 години через попередню спробу входу поза підконтрольною територією України."
        });
        return;
      }
      const minLat = Number(lat.toFixed(3));
      const minLon = Number(lon.toFixed(3));
      if (!isControlledUkraineLocation(minLat, minLon)) {
        json(res, 403, {
          ok: false,
          error: "Доступ заблоковано: координати знаходяться поза підконтрольною територією України (РФ, РБ або за лінією фронту)."
        });
        return;
      }
      const subscribed = await botManager.subscribeUserLocation(chatId, minLat, minLon, cityName, radiusKm);
      if (!subscribed) {
        json(res, 403, { ok: false, error: "Доступ заблоковано: підписка неможлива." });
        return;
      }
      void botManager.broadcastThreatAlerts(trackManager.snapshot(false));
      json(res, 200, { ok: true, subscribed: true, chatId, lat: minLat, lon: minLon, radiusKm });
    } catch (err: any) {
      if (err?.message === "Body too large") {
        json(res, 413, { ok: false, error: "Payload too large" });
        return;
      }
      json(res, 400, { error: "Invalid payload" });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/ingest/osint") {
    if (!isAuthorizedAdminOrIngest(req)) {
      json(res, 401, { error: "Unauthorized: ingest API key required" });
      return;
    }
    try {
      const raw = await readBody(req);
      const result = parseJsonWithSchema(raw, OsintIngestSchema);
      if (!result.ok) {
        json(res, 400, { error: result.error, issues: result.issues });
        return;
      }
      const observations = result.data.text
        ? parseOsintText(result.data.text)
        : ((result.data.observations ?? []) as Observation[]);
      ingestBatch(observations, hub);
      json(res, 200, { accepted: observations.length });
    } catch (err: any) {
      if (err?.message === "Body too large") {
        json(res, 413, { ok: false, error: "Payload too large" });
        return;
      }
      json(res, 400, { error: "Invalid JSON or payload" });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/ingest/private-intel") {
    if (!isAuthorizedPrivateIntel(req)) {
      json(res, 401, { error: "Unauthorized: valid PRIVATE_INTEL_TOKEN or INGEST_API_KEY required" });
      return;
    }
    try {
      const raw = await readBody(req);
      const sigHeader = typeof req.headers["x-eye-signature"] === "string" ? req.headers["x-eye-signature"] : undefined;
      if (!verifyPrivateIntelSignature(raw, sigHeader, process.env.PRIVATE_INTEL_HMAC_SECRET)) {
        json(res, 401, { error: "Unauthorized: invalid HMAC-SHA256 X-Eye-Signature" });
        return;
      }
      const result = parseJsonWithSchema(raw, PrivateIntelIngestSchema);
      if (!result.ok) {
        json(res, 400, { error: result.error, issues: result.issues });
        return;
      }
      const t0 = Date.now();
      const normalized = privateIntelSource.ingestPushBatch(result.data.records, result.data.sourceLabel, t0);
      const observations = normalized.map((u) => toObservation(u));
      if (observations.length > 0) {
        healthTracker.setSourceConfig("private.intel", true, undefined, 120_000, 8_000);
        ingestBatch(observations, hub);
        sourceRegistry.validateAndActivate("private.intel", normalized, Date.now() - t0);
      }
      json(res, 200, {
        ok: true,
        accepted: observations.length,
        rejected: result.data.records.length - observations.length
      });
    } catch (err: any) {
      if (err?.message === "Body too large") {
        json(res, 413, { ok: false, error: "Payload too large" });
        return;
      }
      json(res, 400, { error: "Invalid private intelligence JSON payload" });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/ingest/sdr") {
    if (!isAuthorizedAdminOrIngest(req)) {
      json(res, 401, { error: "Unauthorized: ingest API key required" });
      return;
    }
    try {
      const raw = await readBody(req);
      const result = parseJsonWithSchema(raw, SdrIngestSchema);
      if (!result.ok) {
        json(res, 400, { error: result.error, issues: result.issues });
        return;
      }
      const observations = result.data.observations.map((item) => normalizeSdrPayload(item as SdrPayload));
      ingestBatch(observations, hub);
      json(res, 200, { accepted: observations.length });
    } catch (err: any) {
      if (err?.message === "Body too large") {
        json(res, 413, { ok: false, error: "Payload too large" });
        return;
      }
      json(res, 400, { error: "Invalid SDR payload" });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/report") {
    const ip = getIpAddress(req);
    if (!checkReportRateLimit(ip)) {
      json(res, 429, { error: "Занадто багато рапортів. Спробуйте через кілька хвилин." });
      return;
    }
    try {
      const raw = await readBody(req);
      const result = parseJsonWithSchema(raw, CitizenReportSchema);
      if (!result.ok) {
        json(res, 400, { error: "Потрібні коректні координати в межах України.", issues: result.issues });
        return;
      }
      const { lat, lon, type: reportType, direction, comment: safeComment } = result.data;

      if (!isControlledUkraineLocation(lat, lon)) {
        json(res, 403, {
          ok: false,
          error: "Рапорти приймаються виключно з підконтрольної території України."
        });
        return;
      }

      // OPSEC guard: strictly reject reports of Ukrainian air-defense (ППО), mobile fire groups, military radars, or military infrastructure
      if (
        isCitizenAirDefenseOrMilitaryReport(reportType, safeComment) ||
        isProtectedDefenseInfrastructureText(safeComment)
      ) {
        json(res, 403, {
          ok: false,
          error: "Публікація координат роботи ППО, радарів та військових об'єктів суворо заборонена."
        });
        return;
      }

      let headingDeg: number | undefined;
      switch (direction) {
        case "N": headingDeg = 0; break;
        case "NE": headingDeg = 45; break;
        case "E": headingDeg = 90; break;
        case "SE": headingDeg = 135; break;
        case "S": headingDeg = 180; break;
        case "SW": headingDeg = 225; break;
        case "W": headingDeg = 270; break;
        case "NW": headingDeg = 315; break;
      }

      const isMunition = reportType === "munition_visual";
      // Strictly truthful unverified eyewitness observation: NO fabricated speed, altitude, default heading, or "Shahed" label
      const observation: Observation = {
        id: `citizen-${Date.now().toString(36)}`,
        type: isMunition ? "munition" : "uav",
        lat: Number(lat.toFixed(3)),
        lon: Number(lon.toFixed(3)),
        heading: headingDeg,
        speed: 0,
        timestamp: Date.now(),
        source: "manual",
        confidence: 0.45,
        altitude: undefined,
        uncertaintyRadius: 5000,
        isSynthetic: false,
        threatEvidence: ["citizen_report"],
        meta: {
          source_id: "manual",
          source_family: "manual",
          reportType,
          unverifiedEyewitness: true,
          speedIsMeasured: false,
          evidence: "citizen_report",
          provenance: safeComment
            ? `Неперевірене повідомлення очевидця: «${safeComment}»`
            : "Неперевірене повідомлення очевидця (без підтвердження ППО)",
          model: isMunition
            ? "Неперевірене повідомлення: ракета (очевидець)"
            : "Неперевірене повідомлення: БпЛА (очевидець)",
          isSynthetic: false,
          comment: safeComment
        }
      };

      const lowerComment = safeComment.toLowerCase();
      const isImpact =
        reportType.includes("explosion") ||
        reportType.includes("impact") ||
        lowerComment.includes("вибух") ||
        lowerComment.includes("приліт") ||
        lowerComment.includes("влучання") ||
        lowerComment.includes("детонація") ||
        lowerComment.includes("пожежа");

      if (isImpact) {
        impactManager.createAndRecord(
          "impact",
          Number(lat.toFixed(3)),
          Number(lon.toFixed(3)),
          isMunition ? "Повітряна ціль (непідтверджено)" : "БпЛА (непідтверджено)",
          isMunition ? "munition" : "uav",
          "За повідомленням очевидця",
          safeComment || "Повідомлення очевидця про вибух на місцевості (потребує підтвердження)"
        );
        hub.broadcastImpacts(impactManager.getPublicEvents());
      }

      ingestBatch([observation], hub);

      json(res, 200, {
        ok: true,
        message: "Рапорт успішно прийнято та внесено в ситуаційну сітку.",
        trackId: observation.id
      });
    } catch (err: any) {
      if (err?.message === "Body too large") {
        json(res, 413, { ok: false, error: "Payload too large" });
        return;
      }
      json(res, 400, { error: "Invalid report payload" });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/impacts") {
    const events = impactManager.getPublicEvents();
    json(res, 200, {
      count: events.length,
      events
    });
    return;
  }

  if (
    (req.method === "GET" || req.method === "HEAD") &&
    (url.pathname === "/" || url.pathname.startsWith(env.webAppPath) || url.pathname.startsWith("/assets") || url.pathname === "/avatar.jpg" || url.pathname === "/favicon.ico" || url.pathname.endsWith(".geojson") || url.pathname.endsWith(".json"))
  ) {
    await serveClient(req, res);
    return;
  }

  notFound(res);
});

// Disable perMessageDeflate (binary packets are already compact) to save ~300 KB RAM per client at 10k+ WS.
// Bound incoming frame size to 16 KB to prevent OOM DoS on massive public traffic.
const wss = new WebSocketServer({
  noServer: true,
  perMessageDeflate: false,
  maxPayload: 16 * 1024
});
const MAX_WS_CLIENTS = Number(process.env.MAX_WS_CLIENTS || 12_000);
const hub = new RadarHub(wss);
hub.setInitialSnapshotProvider(() => trackManager.toPackets(false));
hub.setBinarySnapshotProvider(() => trackManager.getBinarySnapshot(false));
hub.setInitialUncertaintyProvider(() => uncertaintyEventManager.getActiveEvents());
const botManager = createTelegramBot();
botManager.setHealthTracker(
  healthTracker,
  () => trackManager.snapshot().length,
  () => trackManager.snapshot()
);
botManager.setAlertsSource(alertsSource);
botManager.setOnReportHandler((obs) => ingestBatch([obs], hub));

server.on("upgrade", (req, socket, head) => {
  let url: URL;
  try {
    url = new URL(req.url ?? "/", env.publicBaseUrl);
  } catch {
    socket.destroy();
    return;
  }
  if (url.pathname !== env.wsPath) {
    socket.destroy();
    return;
  }
  if (hub.getClientCount() >= MAX_WS_CLIENTS) {
    socket.write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

/**
 * Runs each scanner on its own completely isolated, non-overlapping schedule.
 * A slow timeout or failure in one scanner NEVER blocks, delays, or stacks requests on any other scanner
 * or on the 1 Hz real-time fusion & WebSocket broadcast loop.
 */
const startIsolatedPoller = (
  name: string,
  intervalMs: number,
  initialDelayMs: number,
  task: () => Promise<void>,
  hardTimeoutMs = 20_000,
  opts?: { maxRetries?: number; fastRecoveryDelayMs?: number }
): void => {
  resilientPollerManager.start({
    name,
    intervalMs,
    initialDelayMs,
    hardTimeoutMs,
    maxRetries: opts?.maxRetries ?? 2,
    fastRecoveryDelayMs: opts?.fastRecoveryDelayMs ?? Math.min(15_000, intervalMs),
    task,
    onFailure: (err, attempt, circuitState) => {
      failureMonitor.recordRuntimeError(`poller:${name}[${circuitState}#${attempt}]`, err);
    }
  });
};

// 1. Primary Military ADS-B Scanner (opendata.adsb.fi — isolated 22s loop with bounded retries & circuit breaker)
startIsolatedPoller("adsb.fi", 22_000, 100, async () => {
  const t0 = Date.now();
  try {
    const flights = await airplanesSource.fetchBorderFlights();
    const latency = Date.now() - t0;
    for (const f of flights) {
      trackManager.ingest(f);
    }
    if (flights.length > 0) {
      sourceRegistry.validateAndActivate("airplanes.live", flights, latency);
    } else {
      healthTracker.recordSuccess("airplanes.live", latency, 0);
    }
  } catch (err) {
    healthTracker.recordError("airplanes.live", err instanceof Error ? err : String(err));
    throw err;
  }
}, 20_000, { maxRetries: 1 });

// 2. Redundant Military ADS-B Scanner (api.adsb.lol — isolated 55s loop with regional bucket fallback & 429 guard)
startIsolatedPoller("adsb.lol", 55_000, 800, async () => {
  const tAdsb = Date.now();
  try {
    const flightObs = await openskyLolSource.fetchFlightObservations();
    const latency = Date.now() - tAdsb;
    for (const fo of flightObs) {
      trackManager.ingest(toObservation(fo));
    }
    if (flightObs.length > 0) {
      sourceRegistry.validateAndActivate("adsb.lol", flightObs, latency);
    } else {
      healthTracker.recordSuccess("adsb.lol", latency, 0);
    }
  } catch (err) {
    healthTracker.recordError("adsb.lol", err instanceof Error ? err : String(err));
    throw err;
  }
}, 20_000, { maxRetries: 0 });

// 3. Optional Authenticated OpenSky Network Scanner (isolated 60s loop when configured)
if (openskyLiveSource.isConfigured()) {
  startIsolatedPoller("opensky.live", 60_000, 2_000, async () => {
    const tOpenSky = Date.now();
    try {
      const openSkyObs = await openskyLiveSource.fetchTracks();
      const latency = Date.now() - tOpenSky;
      for (const oso of openSkyObs) {
        trackManager.ingest(toObservation(oso));
      }
      if (openSkyObs.length > 0) {
        sourceRegistry.validateAndActivate("opensky.live", openSkyObs, latency);
      } else {
        healthTracker.recordSuccess("opensky.live", latency, 0);
      }
    } catch (err) {
      healthTracker.recordError("opensky.live", err instanceof Error ? err : String(err));
      throw err;
    }
  });
}

// 4. Official Air-Raid Sirens 4-Mirror Parallel Consensus Scanner (ubilling + siren.pp.ua + vadimklimenko + alerts.in.ua, isolated 10s loop)
startIsolatedPoller("alerts.in.ua", 10_000, 20, async () => {
  const t0 = Date.now();
  try {
    const activeAlerts = await alertsSource.fetchAlerts();
    const latency = Date.now() - t0;
    const alertMeta = alertsSource.getMetadata();
    const oblastNames = alertsSource.getActiveAlertOblastNames();
    trackManager.setActiveAlertOblasts(oblastNames);
    publicOsintSource.setActiveAlertOblasts(oblastNames);
    if (alertMeta.sourceAvailable) {
      healthTracker.recordSuccess("alerts.in.ua", latency, activeAlerts.length, alertMeta.lastConfirmedAt ?? undefined);
    } else {
      const msg = alertMeta.lastError || "Official alert source unreachable";
      healthTracker.recordError("alerts.in.ua", msg);
      throw new Error(msg);
    }
  } catch (err) {
    healthTracker.recordError("alerts.in.ua", err instanceof Error ? err : String(err));
    throw err;
  }
}, 15_000, { maxRetries: 1 });

// 5. Public State Air-Defense & Civil-Defense Bulletins Scanner (UkraineAlarm v3 + alerts.in.ua SITREP + 35 verified RSS feeds, isolated 6s loop)
// Starts at 300ms for immediate cold-start threat population while alerts.in.ua / frontline fetch in parallel.
startIsolatedPoller("public.osint", 6_000, 300, async () => {
  const tOsint = Date.now();
  try {
    const osintObs = await publicOsintSource.fetchPublicOsintObservations();
    const ingestNow = Date.now();
    const latency = ingestNow - tOsint;
    const activeOsintIds = new Set<string>();
    for (const uo of osintObs) {
      const uid = uo.object_id || uo.objectId;
      if (uid) activeOsintIds.add(uid);
      trackManager.ingest(toObservation(uo), ingestNow);
    }
    // Immediate state reconciliation: when official SITREP feed is live and healthy, prune any previously
    // cached/checkpointed osint-sitrep-* / osint-dsns-* / osint-unverified-* track that has been cleared or superseded!
    if (publicOsintSource.hasFreshSitrep(ingestNow)) {
      for (const t of trackManager.snapshot(false)) {
        if (
          (t.id.startsWith("osint-sitrep-") ||
            t.id.startsWith("osint-dsns-") ||
            t.id.startsWith("osint-unverified-")) &&
          !activeOsintIds.has(t.id)
        ) {
          trackManager.removeTrack(t.id);
        }
      }
    }
    for (const evt of publicOsintSource.drainImpactEvents()) {
      if (evt.type !== "impact") continue;
      impactManager.recordEvent({
        id: evt.id,
        type: "impact",
        lat: Number(evt.lat.toFixed(5)),
        lon: Number(evt.lon.toFixed(5)),
        timestamp: evt.timestamp,
        targetModel: evt.targetModel,
        targetType: evt.targetType,
        region: evt.region,
        details: `${evt.channel}: ${evt.details}`
      });
    }
    if (osintObs.length > 0) {
      sourceRegistry.validateAndActivate("public.osint", osintObs, latency);
    } else {
      healthTracker.recordSuccess("public.osint", latency, 0);
    }
  } catch (err) {
    healthTracker.recordError("public.osint", err instanceof Error ? err : String(err));
    throw err;
  }
}, 18_000, { maxRetries: 1 });

// 6. NASA FIRMS Satellite VIIRS Thermal Scanner (NOAA-20 + NOAA-21 + Suomi-NPP, isolated 60s loop)
startIsolatedPoller("nasa-firms", 60_000, 1_200, async () => {
  const t0 = Date.now();
  const now = Date.now();
  try {
    const thermals = await firmsSource.fetchThermalObservations();
    const latency = Date.now() - t0;
    if (thermals.length > 0) {
      sourceRegistry.validateAndActivate("nasa-firms", thermals, latency);
      publicOsintSource.setThermalHotspots(
        thermals
          .filter((t) => typeof t.lat === "number" && typeof t.lon === "number")
          .map((t) => ({
            lat: t.lat as number,
            lon: t.lon as number,
            timestamp: t.timestamp || now,
            confidence: t.confidence ?? 0.8
          }))
      );
      for (const t of thermals) {
        uncertaintyEventManager.ingestObservation(t, now);
      }
    } else {
      publicOsintSource.setThermalHotspots([]);
      healthTracker.recordSuccess("nasa-firms", latency, 0);
    }
  } catch (err) {
    healthTracker.recordError("nasa-firms", err instanceof Error ? err : String(err));
    throw err;
  }
}, 22_000, { maxRetries: 2, fastRecoveryDelayMs: 15_000 });

// 7. Live DeepStateMap Frontline & Occupied Zones Scanner (10m normal loop, immediate 20ms cold-boot fetch so OSINT has live frontline immediately!)
startIsolatedPoller("deepstate.frontline", 10 * 60_000, 20, async () => {
  const tFront = Date.now();
  try {
    const snap = await frontlineSource.fetchFrontline();
    publicOsintSource.setLiveFrontlinePoints(frontlineSource.extractBoundaryPoints(snap));
    setDynamicOccupiedPolygons(frontlineSource.extractOccupiedRings(snap));
    healthTracker.recordSuccess("deepstate.frontline", Date.now() - tFront, snap.featureCount, snap.updatedAt);
  } catch (err) {
    healthTracker.recordError("deepstate.frontline", err instanceof Error ? err : String(err));
    throw err;
  }
}, 18_000, { maxRetries: 2, fastRecoveryDelayMs: 15_000 });

// 8. Open-Meteo Atmospheric Wind Scanner (5-region Ukraine grid, isolated 60s loop)
startIsolatedPoller("open-meteo", 60_000, 900, async () => {
  const t0 = Date.now();
  try {
    const windSamples = await windSource.fetchWind();
    publicOsintSource.setLiveWindSamples(windSamples);
    healthTracker.recordSuccess("open-meteo", Date.now() - t0, windSamples.length);
  } catch (err) {
    healthTracker.recordError("open-meteo", err instanceof Error ? err : String(err));
    throw err;
  }
}, 15_000, { maxRetries: 2, fastRecoveryDelayMs: 15_000 });

// 8.5 Parallel Closed / Restricted Private Intelligence Feeds Connector (only active when PRIVATE_INTEL_FEEDS is configured)
if (privateIntelSource.hasPullFeeds()) {
  startIsolatedPoller("private.intel", 10_000, 300, async () => {
    const tPriv = Date.now();
    try {
      const privObs = await privateIntelSource.fetchTracks();
      const ingestNow = Date.now();
      const latency = ingestNow - tPriv;
      for (const po of privObs) {
        trackManager.ingest(toObservation(po), ingestNow);
      }
      if (privObs.length > 0) {
        sourceRegistry.validateAndActivate("private.intel", privObs, latency);
      } else {
        healthTracker.recordSuccess("private.intel", latency, 0);
      }
    } catch (err) {
      healthTracker.recordError("private.intel", err instanceof Error ? err : String(err));
      throw err;
    }
  }, 15_000, { maxRetries: 1 });
}

// 9. Optional Hardware / Direct Sensor Scanners (each completely isolated when configured)
if (sdrReceiverSource.isConfigured()) {
  startIsolatedPoller("sdr.receiver", 5_000, 200, async () => {
    const tSdr = Date.now();
    try {
      const sdrObs = await sdrReceiverSource.fetchTracks();
      const latency = Date.now() - tSdr;
      for (const so of sdrObs) {
        trackManager.ingest(toObservation(so));
      }
      if (sdrObs.length > 0) {
        sourceRegistry.validateAndActivate("sdr.receiver", sdrObs, latency);
      } else {
        healthTracker.recordSuccess("sdr.receiver", latency, 0);
      }
    } catch (err) {
      healthTracker.recordError("sdr.receiver", err instanceof Error ? err : String(err));
      throw err;
    }
  });
}

if (groundSensorSource.isConfigured()) {
  startIsolatedPoller("ground.sensor", 5_000, 250, async () => {
    const tGnd = Date.now();
    const now = Date.now();
    try {
      const gndObs = await groundSensorSource.fetchTracks();
      const latency = Date.now() - tGnd;
      for (const go of gndObs) {
        trackManager.ingest(toObservation(go));
        uncertaintyEventManager.ingestObservation(go, now);
      }
      if (gndObs.length > 0) {
        sourceRegistry.validateAndActivate("ground.sensor", gndObs, latency);
      } else {
        healthTracker.recordSuccess("ground.sensor", latency, 0);
      }
    } catch (err) {
      healthTracker.recordError("ground.sensor", err instanceof Error ? err : String(err));
      throw err;
    }
  });
}

if (satelliteCoordSource.isConfigured()) {
  startIsolatedPoller("satellite.eo_coords", 30_000, 500, async () => {
    const tSat = Date.now();
    const now = Date.now();
    try {
      const satObs = await satelliteCoordSource.fetchTracks();
      const latency = Date.now() - tSat;
      for (const so of satObs) {
        trackManager.ingest(toObservation(so));
        uncertaintyEventManager.ingestObservation(so, now);
      }
      healthTracker.recordSuccess("satellite.eo_coords", latency, satObs.length);
    } catch (err) {
      healthTracker.recordError("satellite.eo_coords", err instanceof Error ? err : String(err));
      throw err;
    }
  });
}

let cycleCounter = 0;

// Pure in-memory 1 Hz fusion, kinematic tick & WebSocket broadcast loop (< 2ms, NEVER blocked by external HTTP calls)
setInterval(() => {
  const currentCycle = ++cycleCounter;
  const cycleStart = performance.now();
  const now = Date.now();

  trackManager.tick(now);
  trackManager.prune(now);
  uncertaintyEventManager.pruneExpired(now);

  const activeSnapshot = trackManager.snapshot(false);

  // Stage 5: Backend AI Engine - Auxiliary aerodynamic & kinematic envelope validation
  if (currentCycle % 3 === 0) {
    for (const track of activeSnapshot) {
      const anomaly = backendAiEngine.scoreKinematicsAnomaly(track);
      if (anomaly.isKinematicAnomaly) {
        track.confidence = Math.min(track.confidence, anomaly.confidence);
      }
    }
  }

  const delta = trackManager.getDeltaPacket(false, currentCycle);
  const livePositional = sourceRegistry.hasLivePositionalSource();
  const availablePositional = sourceRegistry.hasAvailablePositionalSource();
  const tracksToBroadcast = (delta.tracks.length > 0 || livePositional || availablePositional) ? delta.tracks : [];
  hub.broadcastTracks(tracksToBroadcast, delta.seq, delta.binaryBuffer, delta.removedIds);
  productionObservability.recordTracksSerialized(delta.tracks.length);
  productionObservability.recordTracksSent(tracksToBroadcast.length);

  if (currentCycle % 3 === 0) {
    hub.broadcastImpacts(impactManager.getPublicEvents());
    hub.broadcastUncertaintyEvents(uncertaintyEventManager.getActiveEvents(now));
  }

  // Persist empirical track snapshot to Neon Postgres every 30s for historical replay
  if (currentCycle % 30 === 0) {
    void intelligenceStore.recordTrackSnapshot(activeSnapshot, now);
  }

  // Broadcast personal threat alerts to bot subscribers
  void botManager.broadcastThreatAlerts(activeSnapshot);

  const cycleDuration = performance.now() - cycleStart;
  productionObservability.recordFusionCycle(cycleDuration, true);
}, 1_000).unref();

const main = async (): Promise<void> => {
  // 1. Initialize Postgres schema migrations with bounded timeout so HTTP/WS listen never hangs on DB hiccups
  await Promise.race([
    initSchema().catch((err) => {
      failureMonitor.recordRuntimeError("init_schema", err);
    }),
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 6_000);
      t.unref();
    })
  ]);

  // 2. Restore latest track checkpoint from Neon Postgres / local backup so server listens with hot state
  try {
    const checkpoint = await checkpointService.loadLatestCheckpoint();
    if (checkpoint && checkpoint.tracks && checkpoint.tracks.length > 0) {
      trackManager.restoreFromCheckpoint(checkpoint);
    }
  } catch (err) {
    failureMonitor.recordRuntimeError("checkpoint_restore", err);
  }

  // 3. Start distributed watchdog service
  watchdogService.start(() => ({
    activeTracks: trackManager.snapshot(false).length,
    sequenceId: trackManager.getSequence()
  }));

  // 4. Periodic checkpoint commit loop every 5 seconds
  setInterval(() => {
    void checkpointService.saveCheckpoint(
      trackManager.getSequence(),
      trackManager.snapshot(false)
    );
  }, 5_000).unref();

  // 5. Unified background lifecycle processor: Telegram message auto-deletion (5s) + DB/filesystem self-cleaning sweep (5m)
  setInterval(() => {
    void messageDeletionService.processPendingDeletions(botManager.getBotInstance()?.telegram);
  }, 5_000).unref();

  // Register in-memory cache cleaners into centralized self-cleaning sweep
  lifecycleCleanupService.registerMemoryCleaner("reportRateLimits", (nowTs) => {
    let removed = 0;
    for (const [ip, hits] of reportRateLimits.entries()) {
      const fresh = hits.filter((ts) => nowTs - ts < REPORT_RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) {
        reportRateLimits.delete(ip);
        removed += 1;
      } else {
        reportRateLimits.set(ip, fresh);
      }
    }
    for (const [ip, hits] of starsRateLimits.entries()) {
      const fresh = hits.filter((ts) => nowTs - ts < STARS_RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) {
        starsRateLimits.delete(ip);
        removed += 1;
      } else {
        starsRateLimits.set(ip, fresh);
      }
    }
    for (const [ip, hits] of locationRateLimits.entries()) {
      const fresh = hits.filter((ts) => nowTs - ts < LOCATION_RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) {
        locationRateLimits.delete(ip);
        removed += 1;
      } else {
        locationRateLimits.set(ip, fresh);
      }
    }
    removed += cleanupChatInboundRateLimits(nowTs);
    removed += cleanupOutboundPacing(nowTs);
    return removed;
  });

  setTimeout(() => {
    void lifecycleCleanupService.runCleanupSweep();
  }, 3_500).unref();

  setInterval(() => {
    void lifecycleCleanupService.runCleanupSweep();
  }, RETENTION_POLICY.CLEANUP_SWEEP_INTERVAL_MS).unref();

  // 6. Autonomous technical failure monitoring sweep every 30 seconds
  setInterval(async () => {
    try {
      const dbHealth = await pingDb();
      const osintSummary = publicOsintSource.getChannelSummary();
      const alertMeta = alertsSource.getMetadata();
      const snap = failureMonitor.evaluate({
        uptimeSeconds: process.uptime(),
        memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        dbOk: dbHealth.ok,
        dbLatencyMs: dbHealth.latencyMs,
        dbError: dbHealth.error,
        alertStatus: alertMeta.status,
        alertConsecutiveFailures: alertMeta.consecutiveFailures,
        alertError: alertMeta.lastError,
        osintTotalChannels: osintSummary.totalChannels,
        osintRespondingChannels: osintSummary.respondingChannels
      });
      if (snap.status === "CRITICAL") {
        void lifecycleCleanupService.recordDiagnosticLog(
          "CRITICAL",
          "failure-monitor",
          `Active critical incidents: ${snap.activeIncidents.map((i) => i.key).join(",")}`,
          { activeIncidents: snap.activeIncidents }
        );
      }
    } catch (err) {
      failureMonitor.recordRuntimeError("monitoring_sweep", err);
    }
  }, 30_000).unref();

  // Keep-alive timeouts aligned above load-balancer idle timeout to prevent 502 races at high concurrency
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  server.listen(env.port, env.host, async () => {
    log.info({ host: env.host, port: env.port, releaseSha: RELEASE_SHA }, "Eye Radar HTTP/WS server listening");
  });

  // Hydrate recent empirical OSINT air-defense bulletins non-blocking so /health & /api/targets serve immediately on wake
  void publicOsintSource
    .hydrateFromDb()
    .then((hydratedCount) => {
      if (hydratedCount > 0) {
        log.info({ hydratedCount }, "Hydrated live OSINT bulletins from Neon Postgres");
      }
    })
    .catch((err) => {
      failureMonitor.recordRuntimeError("osint_hydrate", err);
    });

  if (existsSync(join(DIST_CLIENT, "index.html"))) {
    await readFile(join(DIST_CLIENT, "index.html"), "utf8");
  }

  await botManager.launch();

  // Keep user preferences synchronized with direct webhook DB writes (every 60s)
  setInterval(() => {
    void botManager.refreshPreferencesFromDb();
  }, 60_000).unref();

  // Autonomous Telegram webhook health monitor & self-repair (every 10 min in production)
  if (process.env.NODE_ENV === "production") {
    setInterval(() => {
      void botManager.ensureWebhookHealthy().catch(() => {});
    }, 10 * 60_000).unref();
  }
};

const handleGracefulShutdown = async (signal: string) => {
  log.info({ signal }, "Received shutdown signal, saving final checkpoint");
  try {
    await checkpointService.saveCheckpoint(
      trackManager.getSequence(),
      trackManager.snapshot(false)
    );
    log.info("Final checkpoint saved to Neon Postgres");
  } catch (err) {
    failureMonitor.recordRuntimeError("shutdown_checkpoint", err);
  }
  watchdogService.stop();
  server.close(() => {
    log.info("Server stopped cleanly");
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 4000).unref();
};

process.on("unhandledRejection", (reason) => {
  failureMonitor.recordRuntimeError("unhandledRejection", reason);
});
process.on("uncaughtExceptionMonitor", (err) => {
  failureMonitor.recordRuntimeError("uncaughtException", err);
});
process.on("SIGTERM", () => void handleGracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void handleGracefulShutdown("SIGINT"));

main().catch((error) => {
  log.fatal({ error: error instanceof Error ? error.message : String(error) }, "Fatal startup error");
  process.exit(1);
});
