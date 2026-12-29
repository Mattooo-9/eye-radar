// api/telegram/webhook.ts
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  EPHEMERAL_TTL_MS,
  messageDeletionService,
  sendBotMessage,
  SIX_HOURS_MS,
  THIRTY_MINUTES_MS,
  TEST_TTL_MS
} from "../../src/server/bot/messageDeletionService.js";
import {
  formatStarsTreasuryMessageUk,
  getStarsTreasuryReport,
  handlePreCheckoutQuery,
  handleSuccessfulPayment,
  sendStarsInvoiceToChat
} from "../../src/server/bot/starsPaymentService.js";
import { getPool, query } from "../../src/server/db/pool.js";
import {
  findCityInText,
  isControlledUkraineLocation,
  UKRAINE_CITIES
} from "../../src/server/sources/ukraineGeo.js";
import {
  BLOCK_COOLDOWN_MS,
  checkChatInboundRateLimit,
  setChatMenuButtonAccess,
  validateTelegramLocationMessage,
  verifyTelegramWebhookSecretHeader
} from "../../src/server/bot/botAccessGuard.js";

const processedUpdates = new Set<number>();
const inFlightUpdates = new Set<number>();
const verifiedUkraineChats = new Set<number>();
const blockedOutsideUkraineChats = new Map<number, number>();
const MAX_PROCESSED_CACHE = 5000;
const MAX_ACCESS_CACHE = 10_000;
const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

function rememberVerifiedChat(chatId: number): void {
  if (verifiedUkraineChats.size >= MAX_ACCESS_CACHE && !verifiedUkraineChats.has(chatId)) {
    const oldest = verifiedUkraineChats.values().next().value;
    if (oldest !== undefined) verifiedUkraineChats.delete(oldest);
  }
  verifiedUkraineChats.add(chatId);
}

function rememberBlockedChat(chatId: number, ts = Date.now()): void {
  if (blockedOutsideUkraineChats.size >= MAX_ACCESS_CACHE && !blockedOutsideUkraineChats.has(chatId)) {
    const oldest = blockedOutsideUkraineChats.keys().next().value;
    if (oldest !== undefined) blockedOutsideUkraineChats.delete(oldest);
  }
  blockedOutsideUkraineChats.set(chatId, ts);
}

function findNearestOblast(lat: number, lon: number): { nameUk: string; oblast: string } {
  let closest = UKRAINE_CITIES.kyiv;
  let minD = Infinity;
  for (const city of Object.values(UKRAINE_CITIES)) {
    const d = (city.lat - lat) ** 2 + (city.lon - lon) ** 2;
    if (d < minD) {
      minD = d;
      closest = city;
    }
  }
  return { nameUk: closest.nameUk, oblast: closest.oblast || closest.nameUk };
}

export const config = { api: { bodyParser: false } };

const matchesBotCommand = (text: string, cmd: string): boolean =>
  new RegExp(`^\\/${cmd}(?:@\\S+)?(?:\\s|$)`, "i").test(text);

async function isChatInBlockCooldown(chatId: number): Promise<boolean> {
  const cachedBlockedAt = blockedOutsideUkraineChats.get(chatId);
  if (typeof cachedBlockedAt === "number" && Date.now() - cachedBlockedAt < BLOCK_COOLDOWN_MS) {
    return true;
  }
  try {
    const pool = getPool();
    if (!pool) return false;
    const res = await query(
      `SELECT enabled, city_name, updated_at FROM user_preferences WHERE chat_id = $1 LIMIT 1`,
      [chatId]
    );
    if (res.rows.length > 0) {
      const row = res.rows[0];
      const updatedAt = Number(row.updated_at || 0);
      if (
        row.enabled === false &&
        row.city_name === "BLOCKED_OUTSIDE_UA" &&
        updatedAt > 0 &&
        Date.now() - updatedAt < BLOCK_COOLDOWN_MS
      ) {
        blockedOutsideUkraineChats.set(chatId, updatedAt);
        return true;
      }
    }
    return false;
  } catch {
    return true; // Fail closed when DB cooldown check errors
  }
}

async function isChatVerifiedInUkraine(chatId: number): Promise<boolean> {
  if (blockedOutsideUkraineChats.has(chatId)) return false;
  if (verifiedUkraineChats.has(chatId)) return true;
  try {
    const pool = getPool();
    if (!pool) return false; // Strictly fail-closed when DB verification is unavailable
    const res = await query(
      `SELECT lat, lon, enabled, city_name FROM user_preferences WHERE chat_id = $1 LIMIT 1`,
      [chatId]
    );
    if (res.rows.length > 0) {
      const row = res.rows[0];
      const lat = Number(row.lat);
      const lon = Number(row.lon);
      if (row.city_name === "BLOCKED_OUTSIDE_UA" || !isControlledUkraineLocation(lat, lon)) {
        rememberBlockedChat(chatId, Date.now());
        return false;
      }
      if (row.enabled === false) {
        // User previously blocked/paused the bot (NOT an occupied-territory attempt) — require fresh GPS, do NOT 24h-ban.
        return false;
      }
      rememberVerifiedChat(chatId);
      return true;
    }
    return false; // Unregistered chat must verify real GPS location first
  } catch (err) {
    console.warn("[Telegram Webhook] DB verification lookup failed:", err);
    return false;
  }
}

async function markChatBlockedOutsideUkraine(
  chatId: number,
  lat: number,
  lon: number
): Promise<void> {
  const now = Date.now();
  verifiedUkraineChats.delete(chatId);
  rememberBlockedChat(chatId, now);
  try {
    const pool = getPool();
    if (!pool) return;
    await query(
      `INSERT INTO user_preferences (chat_id, lat, lon, city_name, radius_km, enabled, updated_at)
       VALUES ($1, $2, $3, 'BLOCKED_OUTSIDE_UA', 30, FALSE, $4)
       ON CONFLICT (chat_id) DO UPDATE SET
         lat = EXCLUDED.lat,
         lon = EXCLUDED.lon,
         city_name = 'BLOCKED_OUTSIDE_UA',
         enabled = FALSE,
         updated_at = EXCLUDED.updated_at`,
      [chatId, Number(lat.toFixed(3)), Number(lon.toFixed(3)), now]
    );
  } catch (err) {
    console.warn("[Telegram Webhook] Failed to save blocked location:", err);
  }
}

async function saveVerifiedUkraineLocation(
  chatId: number,
  lat: number,
  lon: number,
  cityName: string
): Promise<void> {
  blockedOutsideUkraineChats.delete(chatId);
  rememberVerifiedChat(chatId);
  try {
    const pool = getPool();
    if (!pool) return;
    await query(
      `INSERT INTO user_preferences (chat_id, lat, lon, city_name, radius_km, enabled, updated_at)
       VALUES ($1, $2, $3, $4, 30, TRUE, $5)
       ON CONFLICT (chat_id) DO UPDATE SET
         lat = EXCLUDED.lat,
         lon = EXCLUDED.lon,
         city_name = EXCLUDED.city_name,
         enabled = TRUE,
         updated_at = EXCLUDED.updated_at`,
      [chatId, Number(lat.toFixed(3)), Number(lon.toFixed(3)), cityName, Date.now()]
    );
  } catch (err) {
    console.warn("[Telegram Webhook] Failed to save verified location:", err);
  }
}

async function sendUkraineVerificationPrompt(chatId: number): Promise<void> {
  if (await isChatInBlockCooldown(chatId)) {
    await sendBotMessage(
      chatId,
      "⛔ *ДОСТУП ТИМЧАСОВО ЗАБЛОКОВАНО НА 24 ГОДИНИ*\n\n" +
        "Виявлено спробу входу з тимчасово окупованої або іноземної території. Повторна перевірка можлива через 24 години.",
      { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS, category: "ephemeral" }
    );
    return;
  }
  const promptText =
    `🛡️ *EYE RADAR // ПЕРЕВІРКА ДОСТУПУ (УКРАЇНА)*\n\n` +
    `Доступ до бота та Mini App надається **виключно користувачам на підконтрольній території України** (тимчасово окуповані території, РФ та РБ суворо заблоковано).\n\n` +
    `Реєстрація текстом або ручною точкою на карті вимкнена. Натисніть кнопку нижче для підтвердження реальної *GPS-геопозиції* пристрою:`;

  await sendBotMessage(chatId, promptText, {
    parse_mode: "Markdown",
    reply_markup: {
      keyboard: [[{ text: "📍 Підтвердити реальну локацію в Україні (GPS)", request_location: true }]],
      resize_keyboard: true,
      one_time_keyboard: true
    },
    ttlMs: SIX_HOURS_MS
  });
}

async function sendFullAccessLaunchMessage(chatId: number, token: string, webAppUrl: string): Promise<void> {
  const launchText =
    `🛰️ *EYE RADAR*\n` +
    `Тривоги, зведення ПС ЗСУ та карта України наживо.\n\n` +
    `_Меню закріплено — нове /start автоматично видаляє попереднє._`;

  const primaryBtn = {
    text: "🛰️ ВІДКРИТИ EYE RADAR",
    web_app: { url: `${webAppUrl}?v=4.4.0&ts=${Date.now()}` }
  };

  await sendBotMessage(chatId, launchText, {
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [
        [primaryBtn],
        [
          { text: "📍 Поруч", callback_data: "cmd_nearby" },
          { text: "🔔 Тривоги", callback_data: "cmd_alerts" }
        ],
        [
          { text: "⚙️ Статус", callback_data: "cmd_status" },
          { text: "🧹 Очистити чат", callback_data: "cmd_clean" }
        ]
      ]
    },
    category: "main_menu",
    dedupKey: "main_menu",
    ttlMs: 365 * 24 * 60 * 60 * 1000,
    forceNewMessage: true,
    pin: true
  });

  await setChatMenuButtonAccess(token, chatId, `${webAppUrl}?v=4.2.0`);
}

function claimUpdate(id: number): boolean {
  if (processedUpdates.has(id) || inFlightUpdates.has(id)) return false;
  inFlightUpdates.add(id);
  return true;
}

function finalizeUpdate(id: number): void {
  inFlightUpdates.delete(id);
  if (processedUpdates.size > MAX_PROCESSED_CACHE) {
    const first = processedUpdates.values().next().value;
    if (first !== undefined) processedUpdates.delete(first);
  }
  processedUpdates.add(id);
}

function releaseFailedUpdate(id: number): void {
  inFlightUpdates.delete(id);
}

const escapeMd = (value: unknown): string =>
  String(value ?? "").replace(/([_*`\[\]])/g, "\\$1");

function formatLiveAlertsMessage(data: any): string {
  const alerts: Array<{
    name: string;
    active?: boolean;
    alertLevel?: string;
    threatKind?: string;
    activeDistricts?: string[];
  }> = Array.isArray(data?.alerts)
    ? data.alerts.filter((a: any) => a?.active && typeof a?.name === "string")
    : [];
  const missileSet = new Set<string>(Array.isArray(data?.missileThreatOblasts) ? data.missileThreatOblasts : []);
  if (alerts.length === 0 && data?.status === "fresh") {
    return `🟢 *Офіційні повітряні тривоги відсутні*\n_Джерело: ${escapeMd(data?.source || "alerts.in.ua")}_`;
  }
  if (alerts.length === 0) {
    return "⚠️ *Стан офіційних тривог тимчасово недоступний* (це НЕ відбій — перевіряйте офіційні канали ДСНС).";
  }
  const formatDistrictSuffix = (a: { activeDistricts?: string[] }) =>
    Array.isArray(a.activeDistricts) && a.activeDistricts.length > 0
      ? ` _[${a.activeDistricts.slice(0, 2).map(escapeMd).join(", ")}${a.activeDistricts.length > 2 ? ` +${a.activeDistricts.length - 2}` : ""}]_`
      : "";
  const missileOblasts = alerts.filter((a) => missileSet.has(a.name) || a.alertLevel === "red" || a.threatKind === "missile");
  const standardAlerts = alerts.filter((a) => !missileOblasts.some((m) => m.name === a.name));
  const blocks: string[] = [];
  if (missileOblasts.length > 0) {
    blocks.push(
      `🔴 *Ракетна небезпека (${missileOblasts.length})* _(регіон / непідтверджені координати)_:\n` +
        missileOblasts.slice(0, 12).map((a) => `• ${escapeMd(a.name)}${formatDistrictSuffix(a)}`).join("\n")
    );
  }
  if (standardAlerts.length > 0) {
    blocks.push(
      `🟡 *Повітряна тривога / загроза БпЛА (${standardAlerts.length}):*\n` +
        standardAlerts
          .slice(0, 18)
          .map((a) =>
            a.threatKind === "drone" || a.alertLevel === "yellow"
              ? `• ${escapeMd(a.name)}${formatDistrictSuffix(a)} _(БпЛА)_`
              : a.threatKind === "artillery"
                ? `• ${escapeMd(a.name)}${formatDistrictSuffix(a)} _(артилерія)_`
                : `• ${escapeMd(a.name)}${formatDistrictSuffix(a)}`
          )
          .join("\n")
    );
  }
  return `${blocks.join("\n\n")}\n\n_Джерело: ${escapeMd(data?.source || "alerts.in.ua")} · статус: ${escapeMd(data?.status || "fresh")}_`;
}

async function buildLiveStatusText(compact = false): Promise<string> {
  const ttlNote = `автовидалення ${Math.round(SIX_HOURS_MS / 3_600_000)} год · службові ${Math.round(EPHEMERAL_TTL_MS / 60_000)} хв · тривоги: ${Math.round(THIRTY_MINUTES_MS / 60_000)} хв після відбою`;
  try {
    const resH = await fetch("https://eye-radar.onrender.com/health", {
      signal: AbortSignal.timeout(2_500)
    });
    if (resH.ok) {
      const h = (await resH.json()) as any;
      if (compact) {
        return (
          `⚙️ *Статус Eye Radar*\n` +
          `📡 Цілей/секторів: *${h.tracks ?? 0}*\n` +
          `🟢 Живих сканерів: *${h.summary?.liveSources ?? 0}* (${escapeMd(h.summary?.overallHealth ?? "OK")})\n` +
          `🗑️ ${ttlNote}`
        );
      }
      const configured = Array.isArray(h.sources) ? h.sources.filter((s: any) => s.configured) : [];
      const lines = configured.map((s: any) => {
        const icon = s.state === "LIVE" ? "🟢" : s.state === "AVAILABLE" ? "🔵" : s.state === "DEGRADED" ? "🟡" : "🔴";
        return `• \`${s.name}\`: ${icon} ${s.state} (${s.lastRecordsCount ?? 0} зап. · ${s.lastLatencyMs ?? 0} мс)`;
      });
      return (
        `⚙️ *Фактичний статус ядра Eye Radar*\n\n` +
        `📡 Активних записів на карті: *${h.tracks ?? 0}*\n` +
        `🟢 Живих сканерів: *${h.summary?.liveSources ?? 0}* · Стан: *${escapeMd(h.summary?.overallHealth ?? "UNKNOWN")}*\n` +
        `🐘 Neon PostgreSQL: *${h.database?.ok ? `OK (${h.database.latencyMs} мс)` : "OFFLINE"}*\n` +
        `💾 Пам'ять ядра: *${h.watchdog?.memoryMb ?? "?"} MB*\n` +
        `🗑️ ${ttlNote}\n\n` +
        `*Підключені сканери:*\n` +
        (lines.join("\n") || "• немає даних")
      );
    }
  } catch {}

  // Failover status directly from Vercel live consensus endpoints (zero fake green)
  try {
    const [tRes, aRes] = await Promise.all([
      fetch("https://eye-radar.vercel.app/api/targets", { signal: AbortSignal.timeout(3_500) }).catch(() => null),
      fetch("https://eye-radar.vercel.app/api/alerts", { signal: AbortSignal.timeout(3_500) }).catch(() => null)
    ]);
    if (tRes?.ok || aRes?.ok) {
      const t = tRes?.ok ? ((await tRes.json().catch(() => null)) as any) : null;
      const a = aRes?.ok ? ((await aRes.json().catch(() => null)) as any) : null;
      return (
        `⚙️ *Статус Eye Radar (резервний HTTP-контур)*\n\n` +
        `📡 Активних записів: *${t?.count ?? "невідомо"}*\n` +
        `🟢 Джерел консенсусу: *${t ? `${t.activeSourcesCount ?? 0}/${t.totalConfiguredSources ?? 0}` : "невідомо"}*\n` +
        `🚨 Активних тривог: *${a?.status === "fresh" ? `${a.count ?? 0} обл.` : "невідомо"}*\n` +
        `⚠️ Основний WS-воркер тимчасово недоступний — дані йдуть через резервний консенсус.\n` +
        `🗑️ ${ttlNote}`
      );
    }
  } catch {}

  return "⚠️ *Не вдалося отримати актуальну телеметрію* — спробуйте за кілька секунд.";
}

function haversineKmShort(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function buildNearbySummaryText(chatId: number): Promise<string> {
  let lat = 0;
  let lon = 0;
  let cityName = "";
  const pool = getPool();
  if (pool) {
    try {
      const pr = await query(`SELECT lat, lon, city_name FROM user_preferences WHERE chat_id = $1 LIMIT 1`, [chatId]);
      const row = pr?.rows?.[0];
      if (row && Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lon))) {
        lat = Number(row.lat);
        lon = Number(row.lon);
        cityName = String(row.city_name || "").trim();
      }
    } catch {}
  }
  if (!lat || !lon || cityName === "BLOCKED_OUTSIDE_UA") {
    return "📍 Сектор не збережено. Натисніть `/start` або `/setlocation <Місто>`.";
  }

  try {
    const [tRes, aRes] = await Promise.all([
      fetch("https://eye-radar.vercel.app/api/targets", { signal: AbortSignal.timeout(4_500) }).catch(() => null),
      fetch("https://eye-radar.vercel.app/api/alerts", { signal: AbortSignal.timeout(4_500) }).catch(() => null)
    ]);
    const t = tRes?.ok ? ((await tRes.json().catch(() => null)) as any) : null;
    const a = aRes?.ok ? ((await aRes.json().catch(() => null)) as any) : null;
    const tracks: any[] = Array.isArray(t?.tracks) ? t.tracks : [];

    // Group & deduplicate nearby threats within 150 km by (type, ~15 km cell) — zero repeated spam
    const groups = new Map<string, { model: string; count: number; minDist: number; sigmaKm: number; heading: number | null; srcCount: number }>();
    for (const tr of tracks) {
      if (typeof tr?.lat !== "number" || typeof tr?.lon !== "number") continue;
      const dist = haversineKmShort(lat, lon, tr.lat, tr.lon);
      if (dist > 150) continue;
      const cellKey = `${tr.type || "unknown"}:${Math.round(tr.lat * 5)}:${Math.round(tr.lon * 5)}`;
      const model = String(tr.model || (tr.type === "munition" ? "Ракета" : tr.type === "bomb" ? "КАБ" : "БпЛА"));
      const sigmaKm = Math.max(1, Math.round(Number(tr.uncertaintyRadius || 5000) / 1000));
      const h = typeof tr.measuredHeading === "number" && tr.measuredHeading >= 0 ? Math.round(tr.measuredHeading) : null;
      const srcN = Array.isArray(tr.sources) ? tr.sources.length : 1;
      const prev = groups.get(cellKey);
      if (!prev) {
        groups.set(cellKey, { model, count: 1, minDist: Math.round(dist), sigmaKm, heading: h, srcCount: srcN });
      } else {
        prev.count += 1;
        prev.minDist = Math.min(prev.minDist, Math.round(dist));
        prev.srcCount = Math.max(prev.srcCount, srcN);
      }
    }

    const top = [...groups.values()].sort((x, y) => x.minDist - y.minDist).slice(0, 4);
    const alertsCount = a?.status === "fresh" && Array.isArray(a?.alerts) ? a.alerts.length : null;
    const header = `📍 *Поруч · ${escapeMd(cityName || "ваш сектор")}* (до 150 км)`;
    if (top.length === 0) {
      const aLine = alertsCount === null ? "Тривоги: невідомо" : `Офіційні тривоги в Україні: *${alertsCount} обл.*`;
      return `${header}\nУ радіусі 150 км активних записів не зафіксовано.\n_${aLine}_`;
    }
    const lines = top.map((g) => {
      const mult = g.count > 1 ? ` ×${g.count}` : "";
      const hdg = g.heading !== null ? `, курс ${g.heading}°` : "";
      return `• *${escapeMd(g.model)}${mult}* — ~${g.minDist} км (±${g.sigmaKm} км${hdg}, дж.: ${g.srcCount})`;
    });
    const footer = a?.status === "fresh" ? `_Тривоги: ${alertsCount} обл. · усереднено з ${t?.activeSourcesCount ?? 0}/${t?.totalConfiguredSources ?? 0} дж._` : `_Офіційні тривоги тимчасово недоступні (не відбій)._`;
    return `${header}\n${lines.join("\n")}\n\n${footer}`;
  } catch {
    return "⚠️ Не вдалося отримати актуальні дані поруч — спробуйте за кілька секунд.";
  }
}

async function buildLiveBriefingText(chatId: number): Promise<string> {
  try {
    let bUrl = "https://eye-radar.onrender.com/api/briefing";
    const pool = getPool();
    if (pool) {
      const pr = await query(`SELECT lat, lon, city_name FROM user_preferences WHERE chat_id = $1 LIMIT 1`, [chatId]).catch(() => null);
      const row = pr?.rows?.[0];
      if (row && Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lon))) {
        bUrl += `?lat=${encodeURIComponent(String(row.lat))}&lon=${encodeURIComponent(String(row.lon))}&city=${encodeURIComponent(String(row.city_name || ""))}`;
      }
    }
    const resB = await fetch(bUrl, { signal: AbortSignal.timeout(3_000) });
    if (resB.ok) {
      const data = (await resB.json()) as any;
      if (typeof data.briefing === "string" && data.briefing.trim().length > 20) {
        return data.briefing.slice(0, 3500);
      }
    }
  } catch {}

  try {
    const [aRes, tRes] = await Promise.all([
      fetch("https://eye-radar.vercel.app/api/alerts", { signal: AbortSignal.timeout(3_500) }).catch(() => null),
      fetch("https://eye-radar.vercel.app/api/targets", { signal: AbortSignal.timeout(3_500) }).catch(() => null)
    ]);
    const a = aRes?.ok ? ((await aRes.json().catch(() => null)) as any) : null;
    const t = tRes?.ok ? ((await tRes.json().catch(() => null)) as any) : null;
    if (a || t) {
      const alertsCount = Array.isArray(a?.alerts) ? a.alerts.length : 0;
      const missileCount = Array.isArray(a?.missileThreatOblasts) ? a.missileThreatOblasts.length : 0;
      const tracks = Array.isArray(t?.tracks) ? t.tracks : [];
      const uavCount = tracks.filter((x: any) => x?.type === "uav").length;
      const mslCount = tracks.filter((x: any) => x?.type === "munition").length;
      const bombCount = tracks.filter((x: any) => x?.type === "bomb").length;
      return (
        `📊 *Оперативне зведення (резервний консенсус)*\n\n` +
        `🚨 Тривоги: *${a?.status === "fresh" ? `${alertsCount} обл.` : "невідомо"}*${missileCount > 0 ? ` _(ракетна небезпека: ${missileCount})_` : ""}\n` +
        `📡 Активних записів у зведеннях: *${tracks.length}* (БпЛА: ${uavCount}, ракети: ${mslCount}, КАБ: ${bombCount})\n` +
        `🔗 Джерел у роботі: *${t ? `${t.activeSourcesCount ?? 0}/${t.totalConfiguredSources ?? 0}` : "невідомо"}*\n\n` +
        `_Відкрийте Eye Radar для карти та деталей по кожній цілі._`
      );
    }
  } catch {}

  return "⚠️ *Оперативне зведення тимчасово недоступне.* Відкрийте радар або офіційні канали ДСНС.";
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const token = (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const webAppUrl = "https://eye-radar.vercel.app/app";

  if (req.method !== "POST") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, message: "Eye Radar Telegram Webhook ready", status: "online" }));
    return;
  }

  let body = "";
  let bodyBytes = 0;
  let tooLarge = false;
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    if (tooLarge) return;
    bodyBytes += Buffer.byteLength(String(chunk), "utf8");
    if (bodyBytes > MAX_WEBHOOK_BODY_BYTES) {
      tooLarge = true;
      if (!res.headersSent) {
        res.writeHead(413, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
        res.end(JSON.stringify({ ok: false, error: "Payload too large" }));
      }
      if (typeof (req as any).destroy === "function") {
        (req as any).destroy();
      }
      return;
    }
    body += chunk;
  });

  req.on("error", () => {
    if (!res.writableEnded && !res.headersSent) {
      res.writeHead(400, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
      res.end(JSON.stringify({ ok: false, error: "Request stream error" }));
    }
  });

  req.on("end", async () => {
    if (tooLarge || res.writableEnded) return;
    const t0 = performance.now();
    try {
      // If BOT_TOKEN is not in local serverless env (e.g. Vercel Edge without BOT_TOKEN), proxy to Render backend where BOT_TOKEN is always active
      if (!token) {
        const secretHeader = req.headers["x-telegram-bot-api-secret-token"];
        const forwardSecret = Array.isArray(secretHeader) ? secretHeader[0] : secretHeader;
        const proxyRes = await fetch("https://eye-radar.onrender.com/api/telegram/webhook", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(forwardSecret ? { "x-telegram-bot-api-secret-token": forwardSecret } : {})
          },
          body,
          signal: AbortSignal.timeout(8500)
        });
        const proxyText = await proxyRes.text();
        res.writeHead(proxyRes.status || 200, {
          "Content-Type": "application/json",
          "X-Content-Type-Options": "nosniff"
        });
        res.end(proxyText || JSON.stringify({ ok: true, proxiedToRender: true }));
        return;
      }

      const allowUnsignedTest =
        process.env.NODE_ENV === "test" && process.env.ALLOW_UNSIGNED_WEBHOOK_FOR_TEST === "1";
      if (
        !allowUnsignedTest &&
        !verifyTelegramWebhookSecretHeader(req.headers["x-telegram-bot-api-secret-token"], token)
      ) {
        res.writeHead(403, {
          "Content-Type": "application/json",
          "X-Content-Type-Options": "nosniff"
        });
        res.end(JSON.stringify({ ok: false, error: "Forbidden: invalid webhook secret token" }));
        return;
      }

      let update: any;
      try {
        update = JSON.parse(body);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
        res.end(JSON.stringify({ ok: false, error: "Malformed JSON body" }));
        return;
      }
      if (!update || typeof update !== "object") {
        res.writeHead(400, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
        res.end(JSON.stringify({ ok: false, error: "Invalid update payload" }));
        return;
      }
      const updateId = update.update_id;
      let claimedUpdateId: number | null = null;

      if (typeof updateId === "number") {
        if (!claimUpdate(updateId)) {
          console.log(`[Telegram Webhook] Duplicate update ${updateId} ignored.`);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, duplicate: true }));
          return;
        }
        claimedUpdateId = updateId;
      }

      try {

      // Per-chat inbound anti-flood guard (exempt payment lifecycle events so Telegram <10s checkout SLA never fails)
      const isPaymentLifecycle = Boolean(update.pre_checkout_query || update.message?.successful_payment);
      const actorChatId =
        typeof update.message?.chat?.id === "number"
          ? update.message.chat.id
          : typeof update.callback_query?.message?.chat?.id === "number"
          ? update.callback_query.message.chat.id
          : null;
      if (!isPaymentLifecycle && actorChatId !== null) {
        const rateCheck = checkChatInboundRateLimit(actorChatId);
        if (!rateCheck.allowed) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, rateLimited: true }));
          return;
        }
      }

      console.log(`[Telegram Webhook] Processing update ${updateId}`);

      // 0. Handle Telegram Stars pre_checkout_query immediately (< 10s requirement)
      if (update.pre_checkout_query) {
        await handlePreCheckoutQuery(update.pre_checkout_query);
      }

      // 1. Handle incoming Messages
      if (update.message) {
        const msg = update.message;
        const chatId = msg.chat?.id;
        const text = (msg.text || "").trim();

        if (chatId && msg.successful_payment) {
          await handleSuccessfulPayment(chatId, msg.successful_payment);
        } else if (chatId) {
          // 1a. Location verification via real GPS telemetry ONLY (rejects manual pins, forwarded locations, occupied/foreign territory)
          if (msg.location) {
            if (await isChatInBlockCooldown(chatId)) {
              await setChatMenuButtonAccess(token, chatId, null);
              await sendBotMessage(
                chatId,
                "⛔ *ДОСТУП ТИМЧАСОВО ЗАБЛОКОВАНО НА 24 ГОДИНИ*\n\n" +
                  "Виявлено спробу входу з окупованої або іноземної території.",
                { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS, category: "ephemeral" }
              );
            } else {
              const check = validateTelegramLocationMessage(msg);
              if (!check.ok) {
                if (check.reason === "outside_controlled_ukraine" && typeof check.lat === "number" && typeof check.lon === "number") {
                  await markChatBlockedOutsideUkraine(chatId, check.lat, check.lon);
                  await setChatMenuButtonAccess(token, chatId, null);
                }
                await sendBotMessage(chatId, check.messageUk, {
                  parse_mode: "Markdown",
                  ttlMs: SIX_HOURS_MS,
                  category: "ephemeral"
                });
              } else {
                const nearest = findNearestOblast(check.lat, check.lon);
                await saveVerifiedUkraineLocation(chatId, check.lat, check.lon, nearest.nameUk);
                const locText =
                  `✅ *Реальну локацію в Україні підтверджено!*\n` +
                  `📍 Сектор: *${nearest.nameUk}* (\`${check.lat.toFixed(4)}, ${check.lon.toFixed(4)}\`)\n\n` +
                  `🔓 Повний доступ до всіх даних EYE RADAR, висот, швидкостей та сповіщень відкрито.`;
                await sendBotMessage(chatId, locText, {
                  parse_mode: "Markdown",
                  ttlMs: SIX_HOURS_MS,
                  category: "ephemeral"
                });
                await sendFullAccessLaunchMessage(chatId, token, webAppUrl);
              }
            }
          }

          // 1b. Command: /setlocation <Місто> — ONLY allowed for ALREADY GPS-verified controlled-Ukraine users
          else if (text.startsWith("/setlocation")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendBotMessage(
                chatId,
                "⛔ Реєстрація текстом заблокована. Для отримання доступу підтвердіть реальну GPS-геопозицію кнопкою нижче.",
                { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS, category: "ephemeral" }
              );
              await sendUkraineVerificationPrompt(chatId);
            } else {
              const parts = text.split(" ").slice(1).join(" ").trim();
              if (!parts) {
                await sendBotMessage(
                  chatId,
                  "Вкажіть назву міста на підконтрольній території України (наприклад: `/setlocation Київ`).",
                  { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS, category: "ephemeral" }
                );
              } else {
                const city = findCityInText(parts);
                if (!city) {
                  await sendBotMessage(
                    chatId,
                    `Не вдалося знайти місто "${parts}". Спробуйте іншу назву (Київ, Харків, Одеса, Дніпро, Запоріжжя, Львів тощо).`,
                    { ttlMs: SIX_HOURS_MS, category: "ephemeral" }
                  );
                } else if (!isControlledUkraineLocation(city.lat, city.lon)) {
                  await sendBotMessage(
                    chatId,
                    `⛔ *ЗАБЛОКОВАНО:* Локація *${city.nameUk}* знаходиться за лінією фронту на тимчасово окупованій території або поза Україною.`,
                    { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS, category: "ephemeral" }
                  );
                } else {
                  await saveVerifiedUkraineLocation(chatId, city.lat, city.lon, city.nameUk);
                  await sendBotMessage(
                    chatId,
                    `✅ Сектор сповіщень оновлено: *${city.nameUk}* (\`${city.lat.toFixed(3)}, ${city.lon.toFixed(3)}\`).`,
                    { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS, category: "ephemeral" }
                  );
                  await sendFullAccessLaunchMessage(chatId, token, webAppUrl);
                }
              }
            }
          }

          // Command: /clean or /clear — immediately delete all bot messages in this chat
          else if (text.startsWith("/clean") || text.startsWith("/clear")) {
            const purged = await messageDeletionService.purgeChatMessages(chatId);
            await sendBotMessage(
              chatId,
              `🧹 Очищено *${purged}* повідомлень бота. Це сповіщення зникне автоматично через 5 сек.`,
              { parse_mode: "Markdown", ttlMs: 5_000, category: "ephemeral" }
            );
          }

          // Command: /testdelete, /test_autodelete, /test_ttl
          else if (text.startsWith("/testdelete") || text.startsWith("/test_autodelete") || text.startsWith("/test_ttl")) {
            const isFast = text.startsWith("/testdelete");
            const ttl = isFast ? 5_000 : TEST_TTL_MS;
            const testText =
              `⏱️ *ТЕСТ АВТОВИДАЛЕННЯ (TTL = ${Math.round(ttl / 1000)} СЕК)*\n\n` +
              `Повідомлення поставлено в чергу Neon PostgreSQL і буде видалено автоматично.`;

            await sendBotMessage(chatId, testText, {
              parse_mode: "Markdown",
              ttlMs: ttl,
              category: "ephemeral"
            });
          }

          // Command: /start or /radar (always sends a fresh visible message at the bottom of the chat immediately!)
          else if (/^\/(start|radar)(?:@\S+)?(?:\s|$)/i.test(text) || /^старт$/i.test(text)) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              await sendFullAccessLaunchMessage(chatId, token, webAppUrl);
              if (msg.chat?.type === "private" && typeof msg.message_id === "number") {
                await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ chat_id: chatId, message_id: msg.message_id }),
                  signal: AbortSignal.timeout(3000)
                }).catch(() => {});
              }
              // Asynchronously clean old non-menu bot clutter in the background without blocking /start latency
              void messageDeletionService.purgeChatMessages(chatId, undefined, false).catch(() => {});
            }
          }

          // Command: /status (real live /health telemetry with Vercel failover fallback — zero fake green)
          else if (text.startsWith("/status")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              const statusText = await buildLiveStatusText(false);
              await sendBotMessage(chatId, statusText, {
                parse_mode: "Markdown",
                reply_markup: {
                  inline_keyboard: [[{ text: "🗺️ Відкрити радар", web_app: { url: `${webAppUrl}?v=4.3.0` } }]]
                },
                ttlMs: EPHEMERAL_TTL_MS,
                category: "ephemeral",
                dedupKey: "cmd:status"
              });
            }
          }

          // Command: /alerts (real live active oblasts from Vercel/Render /api/alerts with missile vs drone separation)
          else if (matchesBotCommand(text, "alerts")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              let alertsText = "⚠️ *Стан офіційних тривог тимчасово недоступний* (це НЕ відбій — перевіряйте офіційні канали ДСНС).";
              try {
                const resA = await fetch("https://eye-radar.vercel.app/api/alerts", {
                  signal: AbortSignal.timeout(4500)
                });
                if (resA.ok) {
                  alertsText = formatLiveAlertsMessage(await resA.json());
                }
              } catch {}

              await sendBotMessage(chatId, alertsText, {
                parse_mode: "Markdown",
                reply_markup: {
                  inline_keyboard: [[{ text: "🗺️ Переглянути карту тривог", web_app: { url: `${webAppUrl}?v=4.4.0` } }]]
                },
                ttlMs: EPHEMERAL_TTL_MS,
                category: "ephemeral",
                dedupKey: "cmd:alerts"
              });
            }
          }

          // Command: /support (voluntary Telegram Stars support — zero preset templates; requires verified Ukraine access)
          else if (matchesBotCommand(text, "support")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              const argRaw = text.replace(/^\/support(?:@\S+)?\s*/i, "").trim();
              const customStars = /^\d+$/.test(argRaw) ? Number.parseInt(argRaw, 10) : NaN;
              if (Number.isFinite(customStars) && customStars >= 1 && customStars <= 2500) {
                const sent = await sendStarsInvoiceToChat(chatId, customStars);
                if (!sent.ok) {
                  await sendBotMessage(chatId, `⚠️ ${sent.error || "Не вдалося сформувати рахунок Telegram Stars."}`, {
                    ttlMs: SIX_HOURS_MS,
                    category: "ephemeral"
                  });
                }
              } else if (argRaw.length > 0) {
                await sendBotMessage(chatId, "ℹ️ Вкажіть цілу кількість Telegram Stars від *1* до *2500* (наприклад, `/support 10`).", {
                  parse_mode: "Markdown",
                  ttlMs: SIX_HOURS_MS,
                  category: "ephemeral",
                  dedupKey: "cmd:support"
                });
              } else {
                await sendBotMessage(
                  chatId,
                  "⭐ *Підтримати розробників EYE RADAR*\n\n" +
                    "100% добровільного внеску через *Telegram Stars* надходить напряму на баланс @AppEye_bot для оплати серверів моніторингу та карт. Усі функції сервісу завжди безкоштовні.\n\n" +
                    "Без жодних шаблонів і нав'язування — введіть будь-яку бажану суму командою `/support 10` або через кнопку підтримки в EYE RADAR _(повідомлення видалиться через 6 год)_.",
                  {
                    parse_mode: "Markdown",
                    ttlMs: SIX_HOURS_MS,
                    category: "ephemeral",
                    dedupKey: "cmd:support",
                    reply_markup: {
                      inline_keyboard: [[{ text: "⭐ Підтримати у додатку", web_app: { url: `${webAppUrl}?v=4.4.0` } }]]
                    }
                  }
                );
              }
            }
          }

          // Command: /nearby (short deduplicated multi-source threats within 150 km of saved sector)
          else if (matchesBotCommand(text, "nearby")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              const nearbyText = await buildNearbySummaryText(chatId);
              await sendBotMessage(chatId, nearbyText, {
                parse_mode: "Markdown",
                reply_markup: {
                  inline_keyboard: [[{ text: "🗺️ Відкрити радар", web_app: { url: `${webAppUrl}?v=4.4.0` } }]]
                },
                ttlMs: EPHEMERAL_TTL_MS,
                category: "ephemeral",
                dedupKey: "cmd:nearby"
              });
            }
          }

          // Command: /treasury (admin-only read-only Stars balance & 21-day Fragment withdrawal monitor)
          else if (matchesBotCommand(text, "treasury")) {
            const adminId = Number.parseInt((process.env.ADMIN_ID || "").trim(), 10);
            const fromId = typeof msg.from?.id === "number" ? msg.from.id : 0;
            if (!Number.isFinite(adminId) || adminId <= 0 || fromId !== adminId || chatId !== adminId) {
              await sendBotMessage(chatId, "⛔ Команда доступна лише власнику бота.", {
                ttlMs: 30_000,
                category: "ephemeral"
              });
            } else {
              const report = await getStarsTreasuryReport();
              await sendBotMessage(chatId, formatStarsTreasuryMessageUk(report), {
                parse_mode: "Markdown",
                ttlMs: EPHEMERAL_TTL_MS,
                category: "ephemeral",
                dedupKey: "cmd:treasury"
              });
            }
          }

          // Command: /briefing (live situational briefing with Vercel failover fallback)
          else if (matchesBotCommand(text, "briefing")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              const briefingText = await buildLiveBriefingText(chatId);
              await sendBotMessage(chatId, briefingText, {
                parse_mode: "Markdown",
                reply_markup: {
                  inline_keyboard: [[{ text: "🛰️ Відкрити Eye Radar", web_app: { url: `${webAppUrl}?v=4.4.0` } }]]
                },
                ttlMs: EPHEMERAL_TTL_MS,
                category: "ephemeral",
                dedupKey: "cmd:briefing"
              });
            }
          }
        }
      }

      // 2. Handle Callback Queries (inline buttons: alerts, status, clean)
      if (update.callback_query) {
        const cb = update.callback_query;
        const cbId = cb.id;
        const chatId = cb.message?.chat?.id;
        const data = cb.data;

        void fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callback_query_id: cbId })
        }).catch(() => {});

        if (chatId && data === "cmd_clean") {
          const purged = await messageDeletionService.purgeChatMessages(chatId);
          await sendBotMessage(
            chatId,
            `🧹 Очищено *${purged}* повідомлень бота. Це сповіщення зникне через 5 сек.`,
            { parse_mode: "Markdown", ttlMs: 5_000, category: "ephemeral" }
          );
        } else if (chatId && data === "cmd_nearby") {
          const verified = await isChatVerifiedInUkraine(chatId);
          if (!verified) {
            await sendUkraineVerificationPrompt(chatId);
          } else {
            const nearbyText = await buildNearbySummaryText(chatId);
            await sendBotMessage(chatId, nearbyText, {
              parse_mode: "Markdown",
              reply_markup: {
                inline_keyboard: [[{ text: "🗺️ Відкрити радар", web_app: { url: `${webAppUrl}?v=4.4.0` } }]]
              },
              ttlMs: EPHEMERAL_TTL_MS,
              category: "ephemeral",
              dedupKey: "cmd:nearby"
            });
          }
        } else if (chatId && data === "cmd_alerts") {
          const verified = await isChatVerifiedInUkraine(chatId);
          if (!verified) {
            await sendUkraineVerificationPrompt(chatId);
          } else {
            let alertsText = "⚠️ *Стан офіційних тривог тимчасово недоступний* (це НЕ відбій).";
            try {
              const resA = await fetch("https://eye-radar.vercel.app/api/alerts", { signal: AbortSignal.timeout(4500) });
              if (resA.ok) {
                alertsText = formatLiveAlertsMessage(await resA.json());
              }
            } catch {}
            await sendBotMessage(chatId, alertsText, {
              parse_mode: "Markdown",
              ttlMs: EPHEMERAL_TTL_MS,
              category: "ephemeral",
              dedupKey: "cmd:alerts"
            });
          }
        } else if (chatId && typeof data === "string" && /^stars_pay:\d+$/.test(data)) {
          const verified = await isChatVerifiedInUkraine(chatId);
          if (!verified) {
            await sendUkraineVerificationPrompt(chatId);
          } else {
            const amt = Number.parseInt(data.split(":")[1] || "0", 10);
            const sent = await sendStarsInvoiceToChat(chatId, amt);
            if (!sent.ok) {
              await sendBotMessage(chatId, `⚠️ ${sent.error || "Не вдалося сформувати рахунок Telegram Stars."}`, {
                ttlMs: EPHEMERAL_TTL_MS,
                category: "ephemeral"
              });
            }
          }
        } else if (chatId && data === "cmd_status") {
          const verified = await isChatVerifiedInUkraine(chatId);
          if (!verified) {
            await sendUkraineVerificationPrompt(chatId);
          } else {
            const statusText = await buildLiveStatusText(true);
            await sendBotMessage(chatId, statusText, {
              parse_mode: "Markdown",
              ttlMs: EPHEMERAL_TTL_MS,
              category: "ephemeral",
              dedupKey: "cmd:status"
            });
          }
        }
      }

      const elapsedMs = Math.round(performance.now() - t0);
      console.log(`[Telegram Webhook] Update ${updateId} completed in ${elapsedMs}ms`);
      if (claimedUpdateId !== null) finalizeUpdate(claimedUpdateId);

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, processedInMs: elapsedMs }));
      } catch (innerErr) {
        if (claimedUpdateId !== null) releaseFailedUpdate(claimedUpdateId);
        throw innerErr;
      }
    } catch (err: any) {
      console.error("[Telegram Webhook] Error processing update:", err);
      // Return HTTP 500 on unexpected/transient errors so Telegram retries delivery (never leak raw err.message!)
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Temporary webhook processing error" }));
    }
  });
}
