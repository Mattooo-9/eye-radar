// src/server/bot/botAccessGuard.ts
// Fail-closed access-control & anti-spoofing validator for EYE RADAR Telegram bot:
// - Rejects manual map pins (requires real device GNSS accuracy or Live Location).
// - Rejects forwarded locations & venue shares.
// - Enforces strict controlled-Ukraine territory verification (excludes RF, RB, Crimea, occupied territories).
// - Enforces a 24h cooldown after an outside-Ukraine / occupied-territory registration attempt.
// - Manages strict per-chat Telegram Mini App menu button visibility.

import { isControlledUkraineLocation } from "../sources/ukraineGeo.js";

export const BLOCK_COOLDOWN_MS = 24 * 60 * 60 * 1000;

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
    await fetch(`https://api.telegram.org/bot${token}/setChatMenuButton`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(chatId !== null ? { chat_id: chatId } : {}),
        menu_button
      }),
      signal: AbortSignal.timeout(5000)
    });
  } catch {}
}
