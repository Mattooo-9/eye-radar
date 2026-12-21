// src/server/bot/botAccessGuard.ts
// Fail-closed access-control & anti-spoofing validator for EYE RADAR Telegram bot:
// - Rejects manual map pins (requires real device GNSS accuracy or Live Location).
// - Rejects forwarded locations & venue shares.
// - Enforces strict controlled-Ukraine territory verification (excludes RF, RB, Crimea, occupied territories).
// - Enforces a 24h cooldown after an outside-Ukraine / occupied-territory registration attempt.
// - Manages strict per-chat Telegram Mini App menu button visibility.

import crypto from "node:crypto";
import { isControlledUkraineLocation } from "../sources/ukraineGeo.js";

export const BLOCK_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const INBOUND_WINDOW_MS = 10_000;
export const INBOUND_MAX_UPDATES = 8;
export const INBOUND_MUTE_MS = 30_000;
const MAX_TRACKED_CHATS = 5_000;

export type LocationValidationReason =
  | "ok"
  | "missing_location"
  | "forwarded_or_venue"
  | "manual_pin_rejected"
  | "outside_controlled_ukraine";

export interface TelegramLocationMessageLike {
  location?: {
    latitude?: number;
    longitude?: number;
    horizontal_accuracy?: number;
    live_period?: number;
  };
  forward_origin?: unknown;
  forward_from?: unknown;
  forward_from_chat?: unknown;
  forward_date?: unknown;
  venue?: unknown;
}

export type TelegramLocationValidationResult =
  | {
      ok: true;
      lat: number;
      lon: number;
      accuracyMeters?: number;
    }
  | {
      ok: false;
      reason: Exclude<LocationValidationReason, "ok">;
      lat?: number;
      lon?: number;
      messageUk: string;
    };

/**
 * Strictly validates a Telegram location message before granting bot & Mini App access.
 */
export function validateTelegramLocationMessage(
  msg: TelegramLocationMessageLike | null | undefined
): TelegramLocationValidationResult {
  const loc = msg?.location;
  if (
    !loc ||
    typeof loc.latitude !== "number" ||
    typeof loc.longitude !== "number" ||
    !Number.isFinite(loc.latitude) ||
    !Number.isFinite(loc.longitude)
  ) {
    return {
      ok: false,
      reason: "missing_location",
      messageUk:
        "⛔ Не вдалося зчитати GPS-координати. Натисніть кнопку «📍 Підтвердити реальну локацію в Україні (GPS)»."
    };
  }

  if (
    msg?.forward_origin !== undefined ||
    msg?.forward_from !== undefined ||
    msg?.forward_from_chat !== undefined ||
    msg?.forward_date !== undefined ||
    msg?.venue !== undefined
  ) {
    return {
      ok: false,
      reason: "forwarded_or_venue",
      messageUk:
        "⛔ Переслані локації та точки закладів не приймаються. Надішліть власну реальну GPS-геопозицію кнопкою нижче."
    };
  }

  const hasGpsAccuracy =
    typeof loc.horizontal_accuracy === "number" &&
    Number.isFinite(loc.horizontal_accuracy) &&
    loc.horizontal_accuracy > 0 &&
    loc.horizontal_accuracy <= 1500;
  const hasLivePeriod =
    typeof loc.live_period === "number" &&
    Number.isFinite(loc.live_period) &&
    loc.live_period >= 60;

  if (!hasGpsAccuracy && !hasLivePeriod) {
    return {
      ok: false,
      reason: "manual_pin_rejected",
      messageUk:
        "⛔ Ручний вибір точки на карті заблоковано для захисту від підміни координат. Натисніть саме кнопку «📍 Підтвердити реальну локацію в Україні (GPS)» з телефону або надішліть Live-геопозицію."
    };
  }

  const lat = loc.latitude;
  const lon = loc.longitude;
  if (!isControlledUkraineLocation(lat, lon)) {
    return {
      ok: false,
      reason: "outside_controlled_ukraine",
      lat,
      lon,
      messageUk:
        `⛔ *ДОСТУП ЗАБЛОКОВАНО*\n\n` +
        `Координати \`${lat.toFixed(4)}, ${lon.toFixed(4)}\` знаходяться поза підконтрольною територією України (тимчасово окупована територія, РФ, РБ або інша держава).\n\n` +
        `Доступ до бота та даних EYE RADAR суворо заборонено.`
    };
  }

  return {
    ok: true,
    lat,
    lon,
    accuracyMeters: hasGpsAccuracy ? Math.round(loc.horizontal_accuracy!) : undefined
  };
}

/**
 * Checks whether a chat is currently locked in a 24h anti-spoof cooldown window
 * after an attempted registration from occupied or non-Ukrainian territory.
 */
export function isBlockedCooldownActive(
  record: { enabled?: boolean; cityName?: string | null; updatedAt?: number | null } | null | undefined,
  now = Date.now()
): boolean {
  if (!record) return false;
  if (record.enabled !== false || record.cityName !== "BLOCKED_OUTSIDE_UA") return false;
  if (typeof record.updatedAt !== "number" || !Number.isFinite(record.updatedAt)) return false;
  return now - record.updatedAt < BLOCK_COOLDOWN_MS;
}

/**
 * Grants (`webAppUrl` string) or revokes (`null`) the Telegram Mini App menu button
 * globally (`chatId === null`) or strictly per verified chat.
 */
export async function setChatMenuButtonAccess(
  token: string,
  chatId: number | null,
  webAppUrl: string | null
): Promise<void> {
  if (!token) return;
  const menu_button = webAppUrl
    ? { type: "web_app", text: "📡 Радар", web_app: { url: webAppUrl } }
    : { type: "commands" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/setChatMenuButton`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(chatId !== null ? { chat_id: chatId } : {}),
        menu_button
      }),
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) {
      console.warn(`[botAccessGuard] setChatMenuButton HTTP ${res.status} (chatId=${chatId ?? "global"})`);
    }
  } catch (err) {
    console.warn(`[botAccessGuard] setChatMenuButton error:`, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Derives the cryptographic X-Telegram-Bot-Api-Secret-Token for Telegram setWebhook.
 * Strictly conforms to Telegram Bot API requirement: [A-Za-z0-9_-]{1,256}.
 */
export function getTelegramWebhookSecretToken(botToken: string): string {
  const envSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (envSecret) {
    const sanitized = envSecret.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 256);
    if (sanitized.length >= 8) {
      return sanitized;
    }
  }
  const cleanToken = botToken.trim();
  if (!cleanToken) return "";
  return crypto
    .createHmac("sha256", cleanToken)
    .update("eye-radar-tg-webhook-secret-v1")
    .digest("base64url")
    .slice(0, 48);
}

/**
 * Constant-time verification of incoming Telegram webhook X-Telegram-Bot-Api-Secret-Token header.
 */
export function verifyTelegramWebhookSecretHeader(
  headerValue: string | string[] | undefined,
  botToken: string
): boolean {
  const expected = getTelegramWebhookSecretToken(botToken);
  if (!expected) return false;
  const provided = (Array.isArray(headerValue) ? headerValue[0] : headerValue || "").trim();
  if (!provided) return false;
  const bufA = Buffer.from(provided, "utf8");
  const bufB = Buffer.from(expected, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export type TelegramInitDataVerifyResult =
  | { ok: true; userId?: number; authDate: number }
  | { ok: false; reason: string };

/**
 * Cryptographically verifies Telegram Mini App `window.Telegram.WebApp.initData`
 * per official Telegram documentation: HMAC-SHA256 using key = HMAC_SHA256("WebAppData", botToken).
 */
export function verifyTelegramWebAppInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds = 86_400,
  nowSec = Math.floor(Date.now() / 1000)
): TelegramInitDataVerifyResult {
  const cleanToken = botToken.trim();
  if (!cleanToken) {
    return { ok: false, reason: "bot_token_missing" };
  }
  const raw = (initData || "").trim();
  if (!raw || raw.length > 8192) {
    return { ok: false, reason: "invalid_init_data_length" };
  }

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw);
  } catch {
    return { ok: false, reason: "malformed_query_string" };
  }

  const providedHash = (params.get("hash") || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHash)) {
    return { ok: false, reason: "missing_or_invalid_hash" };
  }

  const authDate = Number.parseInt(params.get("auth_date") || "", 10);
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return { ok: false, reason: "invalid_auth_date" };
  }
  if (nowSec - authDate > maxAgeSeconds) {
    return { ok: false, reason: "expired_init_data" };
  }
  if (authDate > nowSec + 300) {
    return { ok: false, reason: "future_auth_date" };
  }

  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key === "hash") continue;
    pairs.push(`${key}=${value}`);
  }
  pairs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = pairs.join("\n");

  const secretKey = crypto.createHmac("sha256", "WebAppData").update(cleanToken).digest();
  const computedHash = crypto
    .createHmac("sha256", secretKey)
    .update(dataCheckString)
    .digest("hex");

  const bufA = Buffer.from(providedHash, "utf8");
  const bufB = Buffer.from(computedHash, "utf8");
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { ok: false, reason: "hash_mismatch" };
  }

  let userId: number | undefined;
  const userJson = params.get("user");
  if (userJson) {
    try {
      const parsed = JSON.parse(userJson) as { id?: unknown };
      if (typeof parsed?.id === "number" && Number.isSafeInteger(parsed.id) && parsed.id > 0) {
        userId = parsed.id;
      }
    } catch {
      return { ok: false, reason: "malformed_user_json" };
    }
  }

  return { ok: true, userId, authDate };
}

interface ChatRateEntry {
  hits: number[];
  mutedUntil: number;
}

const chatRateState = new Map<number, ChatRateEntry>();

/**
 * Per-chat inbound anti-flood throttle preventing command spam that could trigger Telegram Bot API bans.
 */
export function checkChatInboundRateLimit(
  chatId: number,
  now = Date.now()
): { allowed: boolean; mutedUntil?: number } {
  if (!Number.isFinite(chatId)) {
    return { allowed: true };
  }

  let entry = chatRateState.get(chatId);
  if (!entry) {
    if (chatRateState.size >= MAX_TRACKED_CHATS) {
      const oldestKey = chatRateState.keys().next().value;
      if (oldestKey !== undefined) {
        chatRateState.delete(oldestKey);
      }
    }
    entry = { hits: [], mutedUntil: 0 };
    chatRateState.set(chatId, entry);
  }

  if (now < entry.mutedUntil) {
    return { allowed: false, mutedUntil: entry.mutedUntil };
  }

  entry.hits = entry.hits.filter((ts) => now - ts <= INBOUND_WINDOW_MS);
  entry.hits.push(now);

  if (entry.hits.length > INBOUND_MAX_UPDATES) {
    entry.mutedUntil = now + INBOUND_MUTE_MS;
    return { allowed: false, mutedUntil: entry.mutedUntil };
  }

  return { allowed: true };
}

export function cleanupChatInboundRateLimits(now = Date.now()): number {
  let removed = 0;
  for (const [chatId, entry] of chatRateState.entries()) {
    entry.hits = entry.hits.filter((ts) => now - ts <= INBOUND_WINDOW_MS);
    if (entry.hits.length === 0 && now >= entry.mutedUntil) {
      chatRateState.delete(chatId);
      removed += 1;
    }
  }
  return removed;
}

export function resetChatInboundRateLimits(): void {
  chatRateState.clear();
}
