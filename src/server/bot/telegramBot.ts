import { Telegraf } from "telegraf";
import { env } from "../config/env.js";
import {
  EPHEMERAL_TTL_MS,
  messageDeletionService,
  SIX_HOURS_MS,
  THIRTY_MINUTES_MS,
  sendBotMessage
} from "./messageDeletionService.js";
import {
  handlePreCheckoutQuery,
  handleSuccessfulPayment,
  sendStarsInvoiceToChat
} from "./starsPaymentService.js";
import {
  getTelegramWebhookSecretToken,
  isBlockedCooldownActive,
  setChatMenuButtonAccess,
  validateTelegramLocationMessage
} from "./botAccessGuard.js";
import { AiBriefingService } from "../core/aiBriefing.js";
import { StorageManager } from "../core/storage.js";
import { ThreatEngine } from "../core/threatEngine.js";
import { bearingDegrees, haversineMeters } from "../domain/geo.js";
import type { AlertRegion, TrackState, UserAlertPreference } from "../domain/types.js";
import type { AlertsInUaSource } from "../sources/alertsInUa.js";
import type { SourceHealthTracker } from "../sources/sourceHealth.js";
import { findCityInText, isControlledUkraineLocation, UKRAINE_CITIES } from "../sources/ukraineGeo.js";
import { alertStateMachine, type TrackAlertEvaluation } from "../core/alertStateMachine.js";
import { parseOsintText } from "../ingest/osintParser.js";
import type { Observation } from "../domain/types.js";
import {
  isCitizenAirDefenseOrMilitaryReport,
  isProtectedDefenseInfrastructureText
} from "../domain/opsecGuard.js";

export function escapeTelegramMd(text: string): string {
  return String(text || "").replace(/([\\_*`\[\]])/g, "\\$1");
}

function compassDirectionUk(deg: number): { short: string; phraseFromUser: string } {
  const norm = ((deg % 360) + 360) % 360;
  if (norm >= 337.5 || norm < 22.5) return { short: "Пн", phraseFromUser: "на північ від вас" };
  if (norm < 67.5) return { short: "Пн-Сх", phraseFromUser: "на північний схід від вас" };
  if (norm < 112.5) return { short: "Сх", phraseFromUser: "на схід від вас" };
  if (norm < 157.5) return { short: "Пд-Сх", phraseFromUser: "на південний схід від вас" };
  if (norm < 202.5) return { short: "Пд", phraseFromUser: "на південь від вас" };
  if (norm < 247.5) return { short: "Пд-Зх", phraseFromUser: "на південний захід від вас" };
  if (norm < 292.5) return { short: "Зх", phraseFromUser: "на захід від вас" };
  return { short: "Пн-Зх", phraseFromUser: "на північний захід від вас" };
}

function courseDirectionUk(deg: number): string {
  const norm = Math.round(((deg % 360) + 360) % 360) % 360;
  if (norm >= 337.5 || norm < 22.5) return `на північ (${norm}°)`;
  if (norm < 67.5) return `на північний схід (${norm}°)`;
  if (norm < 112.5) return `на схід (${norm}°)`;
  if (norm < 157.5) return `на південний схід (${norm}°)`;
  if (norm < 202.5) return `на південь (${norm}°)`;
  if (norm < 247.5) return `на південний захід (${norm}°)`;
  if (norm < 292.5) return `на захід (${norm}°)`;
  return `на північний захід (${norm}°)`;
}

function findNearestCityInfo(lat: number, lon: number): { nameUk: string; oblast: string; distKm: number } | null {
  let best: { nameUk: string; oblast: string; distKm: number } | null = null;
  let bestMeters = Infinity;
  for (const city of Object.values(UKRAINE_CITIES)) {
    const meters = haversineMeters(lat, lon, city.lat, city.lon);
    if (meters < bestMeters) {
      bestMeters = meters;
      best = {
        nameUk: city.nameUk,
        oblast: city.oblast || "",
        distKm: Math.round(meters / 1000)
      };
    }
  }
  return best;
}

function extractSanitizedDispatchQuote(track: TrackState): string | null {
  const raw = track.provenanceChain?.slice(-1)[0]?.provenanceStr;
  if (!raw) return null;
  let cleaned = raw
    .replace(/^(PUBLIC_OSINT|\[PUBLIC_OSINT\]|OSINT|EYEWITNESS)\s*:?\s*/i, "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/t\.me\/\S+/gi, "")
    .replace(/@[A-Za-z0-9_]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 6) return null;
  if (isProtectedDefenseInfrastructureText(cleaned)) return null;
  if (cleaned.length > 180) {
    cleaned = `${cleaned.slice(0, 177).trimEnd()}…`;
  }
  return cleaned;
}

function formatFreshnessUk(timestampMs: number, now: number): string | null {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return null;
  const ageSec = Math.max(0, Math.round((now - timestampMs) / 1000));
  if (ageSec > 3600) return null;
  if (ageSec <= 10) return "щойно";
  if (ageSec < 60) return `${ageSec} с тому`;
  return `${Math.round(ageSec / 60)} хв тому`;
}

export function formatBotRegionalAlertNotification(params: {
  level: "missile" | "air_raid" | "clear";
  pref: UserAlertPreference;
  nearest: { nameUk: string; oblast: string };
  tracks?: TrackState[];
  now?: number;
}): string {
  const { level, pref, nearest, tracks = [], now = Date.now() } = params;
  const sectorLabel = `${escapeTelegramMd(pref.cityName || nearest.nameUk)} (${escapeTelegramMd(nearest.oblast)} область)`;

  if (level === "clear") {
    return (
      `🟢 *ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ*\n\n` +
      `📍 Сектор: *${sectorLabel}*\n` +
      `🛡️ Офіційний сигнал тривоги скасовано. Попередження буде автоматично видалено через 6 годин.`
    );
  }

  const scanRadiusKm = Math.max(120, (pref.radiusKm || 50) + 45);
  const sectorThreats = tracks
    .filter((tr) => {
      if (tr.isSynthetic || tr.type === "thermal") return false;
      if (now - tr.timestamp > 35 * 60 * 1000) return false;
      const distKm = haversineMeters(pref.lat, pref.lon, tr.lat, tr.lon) / 1000;
      return distKm <= scanRadiusKm;
    })
    .map((tr) => ({
      track: tr,
      distKm: Math.round(haversineMeters(pref.lat, pref.lon, tr.lat, tr.lon) / 1000)
    }))
    .sort((a, b) => a.distKm - b.distKm)
    .slice(0, 4);

  const threatLines = sectorThreats.map(({ track, distKm }) => {
    const dirFromUser = compassDirectionUk(bearingDegrees(pref.lat, pref.lon, track.lat, track.lon));
    const nearestCity = findNearestCityInfo(track.lat, track.lon);
    const knownHeading =
      Number.isFinite(track.measuredHeading) && (track.measuredHeading ?? -1) >= 0
        ? track.measuredHeading!
        : Number.isFinite(track.heading) && track.heading >= 0
        ? track.heading
        : null;
    const modelName = escapeTelegramMd(
      track.model || (track.type === "munition" ? "Ракета" : track.type === "aircraft" ? "Авіація" : "БПЛА")
    );
    const areaPart = nearestCity ? `р-н ${escapeTelegramMd(nearestCity.nameUk)}, ` : "";
    const coursePart = knownHeading !== null ? `, курс ${courseDirectionUk(knownHeading)}` : "";
    return `• *${modelName}* — ${areaPart}~${distKm} км ${dirFromUser.phraseFromUser}${coursePart}`;
  });

  if (level === "missile") {
    const lines = [
      `🚀 *РАКЕТНА НЕБЕЗПЕКА* · ${sectorLabel}`
    ];
    if (threatLines.length > 0) {
      lines.push(...threatLines);
    } else {
      lines.push(`Негайно прямуйте в укриття.`);
    }
    return lines.join("\n");
  }

  const lines = [
    `🚨 *ПОВІТРЯНА ТРИВОГА* · ${sectorLabel}`
  ];
  if (threatLines.length > 0) {
    lines.push(...threatLines);
  }
  lines.push(`🛡️ Перейдіть в укриття.`);
  return lines.join("\n");
}

export function formatBotTrackNotification(params: {
  track: TrackState;
  evalResult: TrackAlertEvaluation;
  pref: UserAlertPreference;
  now?: number;
}): string {
  const { track, evalResult, pref, now = Date.now() } = params;
  if (evalResult.state === "NEW") return "";

  const isMissileTrack = evalResult.targetType === "munition";
  const isOsint = track.dataCategory === "osint_message" || track.evidenceFamilies?.includes("osint");
  const isUnverifiedTrack =
    track.id.startsWith("osint-unverified-") ||
    /неперевірен|неофіційн/i.test(track.callsign || "");

  const headerByState: Record<string, string> = {
    CRITICAL: isMissileTrack ? `🚀 *РАКЕТА ПОРУЧ*` : `🔴 *ЗАГРОЗА ПОРУЧ*`,
    APPROACHING: isMissileTrack ? `🚀 *РАКЕТА НА ВАС*` : `⚠️ *РУХ У ВАШ СЕКТОР*`,
    PASSED: `ℹ️ *ЦІЛЬ ВІДДАЛЯЄТЬСЯ*`,
    CLEARED: `ℹ️ *ОНОВЛЕНЬ НЕМАЄ*`
  };
  const header = headerByState[evalResult.state];
  if (!header) return "";

  const modelLabel = escapeTelegramMd(evalResult.targetModel || "Повітряна ціль");
  const nearestCity = findNearestCityInfo(track.lat, track.lon);
  const dirFromUser = compassDirectionUk(bearingDegrees(pref.lat, pref.lon, track.lat, track.lon));

  const lines: string[] = [];
  if (evalResult.state !== "CLEARED") {
    const placePart = nearestCity ? `р-н ${escapeTelegramMd(nearestCity.nameUk)}` : "ваш сектор";
    lines.push(`${header} · *${modelLabel}*`);
    lines.push(`📍 ${placePart} · *~${evalResult.distanceKm} км* ${dirFromUser.phraseFromUser}`);
  } else {
    const lastPart = nearestCity ? ` (${escapeTelegramMd(nearestCity.nameUk)})` : "";
    lines.push(`${header} · *${modelLabel}*${lastPart}`);
  }

  const knownCourse =
    Number.isFinite(track.measuredHeading) && (track.measuredHeading ?? -1) >= 0
      ? track.measuredHeading!
      : Number.isFinite(track.heading) && track.heading >= 0
      ? track.heading
      : null;
  const measuredSpeedKmh =
    !isOsint && typeof track.measuredSpeed === "number" && track.measuredSpeed > 0
      ? Math.round(track.measuredSpeed * 3.6)
      : !isOsint && track.dataCategory === "sensor_observation" && evalResult.speedKmh > 0
      ? evalResult.speedKmh
      : null;
  const measuredAltM =
    !isOsint && typeof track.measuredAltitude === "number" && track.measuredAltitude > 0
      ? Math.round(track.measuredAltitude)
      : null;

  const metaParts: string[] = [];
  if (knownCourse !== null && evalResult.state !== "CLEARED") {
    metaParts.push(`курс ${courseDirectionUk(knownCourse)}`);
  }
  if (measuredSpeedKmh !== null) metaParts.push(`*${measuredSpeedKmh} км/год*`);
  if (measuredAltM !== null) metaParts.push(`*~${measuredAltM} м*`);
  if (evalResult.etaMinutes !== null && evalResult.etaMinutes > 0) {
    metaParts.push(`підліт *~${evalResult.etaMinutes} хв*`);
  }
  if (metaParts.length > 0) {
    lines.push(`🧭 ${metaParts.join(" · ")}`);
  }

  const accuracyKm = Math.max(1, Math.round((track.uncertaintyRadius || (isOsint ? 6000 : 1200)) / 1000));
  const freshness = formatFreshnessUk(track.timestamp, now);
  const srcShort = isUnverifiedTrack ? "моніторинг" : isOsint ? "ПС ЗСУ/OSINT" : "ADS-B";
  const srcLabel = track.callsign ? `${srcShort} (${escapeTelegramMd(track.callsign)})` : srcShort;
  lines.push(`📡 ${srcLabel} · ±${accuracyKm} км${freshness ? ` · ${freshness}` : ""}`);

  const quote = extractSanitizedDispatchQuote(track);
  if (quote) {
    lines.push(`💬 _«${escapeTelegramMd(quote.length > 120 ? `${quote.slice(0, 117).trimEnd()}…` : quote)}»_`);
  }

  if (evalResult.state === "CRITICAL") {
    lines.push(`🚨 *В укриття!*`);
  } else if (evalResult.state === "APPROACHING") {
    lines.push(isMissileTrack ? `🚨 *В укриття!*` : `🛡️ Правило двох стін.`);
  } else if (evalResult.state === "PASSED") {
    lines.push(`⏳ До офіційного відбою.`);
  }

  return lines.join("\n");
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

export class EyeRadarBotManager {
  private bot: Telegraf | null = null;
  private readonly storage = new StorageManager();
  private readonly threatEngine = new ThreatEngine();
  private readonly aiBriefing = new AiBriefingService();
  private healthTracker?: SourceHealthTracker;
  private trackCountProvider?: () => number;
  private tracksProvider?: () => TrackState[];
  private alertsSource?: AlertsInUaSource;
  private onReportHandler?: (obs: Observation) => void;
  private webAppUrl = "https://eye-radar.vercel.app/app";
  private isBroadcasting = false;
  private readonly userGeoCache = new Map<
    number,
    {
      lat: number;
      lon: number;
      controlled: boolean;
      nearest: { nameUk: string; oblast: string };
      oblastKey: string;
    }
  >();
  private readonly maxUserGeoCache = 250_000;
  private webhookDiagnostics: {
    configured: boolean;
    webhookUrl: string | null;
    webAppUrl: string | null;
    pendingUpdateCount: number;
    lastErrorMessage: string | null;
    checkedAt: number | null;
  } = {
    configured: false,
    webhookUrl: null,
    webAppUrl: null,
    pendingUpdateCount: 0,
    lastErrorMessage: null,
    checkedAt: null
  };

  constructor() {
    if (!env.botToken || env.botToken === "YOUR_TELEGRAM_BOT_TOKEN") {
      console.warn("⚠️ BOT_TOKEN not configured. Telegram bot disabled.");
      return;
    }

    try {
      this.bot = new Telegraf(env.botToken);
      this.setupHandlers();
    } catch (err) {
      console.error("Failed to initialize Telegraf:", err);
    }
  }

  scheduleMessageDeletion(chatId: number, messageId: number, delayMs = THIRTY_MINUTES_MS): void {
    void messageDeletionService.scheduleDeletion(chatId, messageId, delayMs);
  }

  private async deleteTelegramMessage(chatId: number, messageId: number): Promise<void> {
    if (!this.bot) return;
    try {
      await this.bot.telegram.deleteMessage(chatId, messageId);
    } catch {
      // Handled in messageDeletionService
    }
  }

  private async processPendingDeletions(): Promise<void> {
    if (!this.bot) return;
    await messageDeletionService.processPendingDeletions(this.bot.telegram);
  }

  setHealthTracker(tracker: SourceHealthTracker, trackCountProvider: () => number, tracksProvider?: () => TrackState[]): void {
    this.healthTracker = tracker;
    this.trackCountProvider = trackCountProvider;
    this.tracksProvider = tracksProvider;
  }

  setAlertsSource(source: AlertsInUaSource): void {
    this.alertsSource = source;
  }

  setOnReportHandler(handler: (obs: Observation) => void): void {
    this.onReportHandler = handler;
  }

  private setupHandlers(): void {
    if (!this.bot) return;

    const bot = this.bot;
    const baseWebUrl =
      process.env.VERCEL_APP_URL ||
      (env.publicBaseUrl.startsWith("https://") && !env.publicBaseUrl.includes("onrender.com")
        ? `${env.publicBaseUrl.replace(/\/+$/, "")}${env.webAppPath}`
        : "https://eye-radar.vercel.app/app");
    const buildTag = Date.now().toString(36);
    const webAppUrl = `${baseWebUrl}?v=3.6.0&t=${buildTag}`;
    this.webAppUrl = webAppUrl;

    bot.telegram.setMyCommands([
      { command: "start", description: "Запустити радар та налаштування" },
      { command: "radar", description: "Відкрити інтерактивну карту (Mini App)" },
      { command: "briefing", description: "Оперативне тактичне AI-зведення" },
      { command: "alerts", description: "Поточні повітряні тривоги" },
      { command: "setlocation", description: "Встановити місто чи координати для сповіщень" },
      { command: "radius", description: "Встановити радіус тривоги (наприклад: /radius 30)" },
      { command: "status", description: "Діагностика та статус системи eye-radar" },
      { command: "support", description: "Підтримати розробників (Telegram Stars)" },
      { command: "clean", description: "Очистити попередні повідомлення бота" },
      { command: "testdelete", description: "Тест автовидалення повідомлення (5 сек)" },
      { command: "report", description: "Повідомити про звук або спостереження БПЛА" }
    ]).catch(() => {});

    const isHttps = webAppUrl.startsWith("https://");
    const getRadarButton = (text = "🛰️ Відкрити Eye Radar") => {
      const clean = text.replace(/\s*\((Mini App|Web)\)/gi, "").trim();
      return isHttps
        ? { text: `${clean} (Mini App)`, web_app: { url: webAppUrl } }
        : { text: `${clean} (Web)`, url: webAppUrl };
    };

    // Security: NEVER expose global web_app menu button to unverified chats; grant per-chat only after Ukraine GPS verification
    void setChatMenuButtonAccess(env.botToken, null, null);

    const isUserVerifiedInUkraine = (chatId: number): boolean => {
      const pref = this.storage.getPreference(chatId);
      if (!pref || !pref.enabled || pref.cityName === "BLOCKED_OUTSIDE_UA") {
        return false;
      }
      return isControlledUkraineLocation(pref.lat, pref.lon);
    };

    const hasConfirmedSectorInUkraine = (chatId: number): boolean => isUserVerifiedInUkraine(chatId);

    const sendVerificationRequiredPrompt = async (chatId: number) => {
      const existing = this.storage.getPreference(chatId);
      if (isBlockedCooldownActive(existing)) {
        await sendBotMessage(
          chatId,
          "⛔ *ДОСТУП ТИМЧАСОВО ЗАБЛОКОВАНО НА 24 ГОДИНИ*\n\n" +
            "Виявлено спробу входу з тимчасово окупованої або іноземної території. Повторна перевірка можлива через 24 години.",
          { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS, category: "ephemeral" }
        );
        return;
      }
      try {
        await sendBotMessage(
          chatId,
          `🛡️ *EYE RADAR // ПЕРЕВІРКА ДОСТУПУ (УКРАЇНА)*\n\n` +
            `Доступ до бота, функцій і карти надається *виключно користувачам на підконтрольній території України* (тимчасово окуповані території, РФ та РБ заблоковано).\n\n` +
            `Реєстрація текстом або ручним вибором точки на карті вимкнена. Натисніть кнопку нижче, щоб підтвердити реальну *GPS-геопозицію* пристрою:`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              keyboard: [[{ text: "📍 Підтвердити реальну локацію в Україні (GPS)", request_location: true }]],
              resize_keyboard: true,
              one_time_keyboard: true
            },
            ttlMs: SIX_HOURS_MS
          }
        );
      } catch (err) {
        console.error("Failed to send verification prompt:", err);
      }
    };

    const sendLaunchMessage = async (chatId: number) => {
      if (!isUserVerifiedInUkraine(chatId)) {
        await sendVerificationRequiredPrompt(chatId);
        return;
      }
      try {
        const primaryBtn = isHttps
          ? { text: "🛰️ ВІДКРИТИ EYE RADAR", web_app: { url: webAppUrl } }
          : { text: "🛰️ ВІДКРИТИ EYE RADAR", url: webAppUrl };
        const isSectorConfirmed = hasConfirmedSectorInUkraine(chatId);
        const footerNote = isSectorConfirmed
          ? `_🔓 Локацію в Україні підтверджено. Повний доступ активний (повідомлення очищуються через 30 хв, карта завжди доступна в меню «📡 Радар»)._`
          : `_📍 Для персональних сповіщень підтвердіть локацію в додатку або командою /setlocation <Місто>._`;

        // Auto-deleted after 30 minutes per RETENTION_POLICY; permanent access remains via Telegram Menu Button
        await sendBotMessage(
          chatId,
          `🛰️ *EYE RADAR // СИСТЕМА ЦИВІЛЬНОГО ІНФОРМУВАННЯ*\n\n` +
            `• Офіційні сигнали повітряної тривоги та ракетної небезпеки (alerts.in.ua · ДСНС / ОВА)\n` +
            `• Підтверджені зведення ПС ЗСУ у реальному часі без вигаданих координат\n` +
            `• Спостереження авіації (ADS-B), термоточки FIRMS та лінія фронту\n\n` +
            footerNote,
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [[primaryBtn]]
            },
            category: "main_menu",
            dedupKey: "main_menu",
            ttlMs: SIX_HOURS_MS,
            holdUntilClear: false,
            forceNewMessage: true
          }
        );
      } catch (err) {
        console.error("Failed to send launch message:", err);
      }
    };

    const handleBriefing = async (ctx: any) => {
      if (!isUserVerifiedInUkraine(ctx.chat.id)) {
        await sendVerificationRequiredPrompt(ctx.chat.id);
        return;
      }
      const waitMsg = await ctx.reply("⏳ Аналіз повітряного простору та генерація AI-зведення...");
      const pref = this.storage.getPreference(ctx.chat.id);
      const tracks = this.tracksProvider ? this.tracksProvider() : [];

      const summary = await this.aiBriefing.generateBriefing({
        tracks,
        userCity: pref ? `Координати ${pref.lat.toFixed(2)}, ${pref.lon.toFixed(2)} (радіус ${pref.radiusKm} км)` : undefined,
        userCoords: pref ? { lat: pref.lat, lon: pref.lon } : undefined,
        activeAlerts: this.alertsSource ? this.alertsSource.getActiveAlertOblastNames() : [],
        alertsStatus: this.alertsSource ? this.alertsSource.getStatus() : undefined
      });

      try {
        await ctx.telegram.deleteMessage(ctx.chat.id, waitMsg.message_id);
      } catch {}

      const briefingMsg = await ctx.reply(summary, {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[getRadarButton("🛰️ Відкрити Радар")]]
        }
      });
      if (briefingMsg?.message_id) {
        this.scheduleMessageDeletion(ctx.chat.id, briefingMsg.message_id, THIRTY_MINUTES_MS);
      }
    };

    const replyAndSchedule = async (ctx: any, text: string, extra?: any, ttlMs = EPHEMERAL_TTL_MS) => {
      return messageDeletionService.replyAndSchedule(ctx, text, extra, {
        ttlMs,
        category: "ephemeral"
      });
    };

    bot.command("briefing", handleBriefing);
    bot.action("cmd_briefing", async (ctx) => {
      await ctx.answerCbQuery();
      await handleBriefing(ctx);
    });

    bot.hears("🛰️ ВІДКРИТИ 3D РАДАР", async (ctx) => {
      await sendLaunchMessage(ctx.chat.id);
    });
    bot.hears("📊 AI-Зведення", handleBriefing);
    bot.hears("🔔 Тривоги", async (ctx) => {
      if (!isUserVerifiedInUkraine(ctx.chat.id)) {
        await sendVerificationRequiredPrompt(ctx.chat.id);
        return;
      }
      await replyAndSchedule(ctx, formatAlertsReport(), {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[getRadarButton("🗺️ Відкрити радар")]]
        }
      });
    });
    bot.hears("⚙️ Статус", async (ctx) => {
      if (!isUserVerifiedInUkraine(ctx.chat.id)) {
        await sendVerificationRequiredPrompt(ctx.chat.id);
        return;
      }
      await replyAndSchedule(ctx, formatStatusReport(), { parse_mode: "Markdown" });
    });

    bot.start(async (ctx) => {
      await sendLaunchMessage(ctx.chat.id);
    });

    bot.command("radar", async (ctx) => {
      await sendLaunchMessage(ctx.chat.id);
    });

    bot.command(["clean", "clear"], async (ctx) => {
      const chatId = ctx.chat.id;
      const purgedCount = await messageDeletionService.purgeChatMessages(chatId, bot.telegram);
      const notice = await ctx.reply(`🧹 Очищено ${purgedCount} повідомлень бота.`);
      setTimeout(() => {
        bot.telegram.deleteMessage(chatId, notice.message_id).catch(() => {});
      }, 4000);
    });

    bot.command("testdelete", async (ctx) => {
      const chatId = ctx.chat.id;
      await sendBotMessage(
        chatId,
        "⏱️ *Тест автовидалення*: це повідомлення зникне автоматично через 5 секунд.",
        { parse_mode: "Markdown", ttlMs: 5000 }
      );
    });

    bot.command("radius", async (ctx) => {
      if (!isUserVerifiedInUkraine(ctx.chat.id)) {
        await sendVerificationRequiredPrompt(ctx.chat.id);
        return;
      }
      const parts = ctx.message.text.split(" ");
      const km = parseInt(parts[1], 10);
      if (isNaN(km) || km < 5 || km > 150) {
        await replyAndSchedule(ctx, "Вкажіть радіус від 5 до 150 км. Приклад: `/radius 35`", { parse_mode: "Markdown" });
        return;
      }

      const pref = this.storage.getPreference(ctx.chat.id)!;
      pref.radiusKm = km;
      this.storage.savePreference(pref);

      await replyAndSchedule(ctx, `✅ Радіус персонального сповіщення встановлено: *${km} км*`, { parse_mode: "Markdown" });
    });

    bot.command("setlocation", async (ctx) => {
      if (!isUserVerifiedInUkraine(ctx.chat.id)) {
        await replyAndSchedule(
          ctx,
          "⛔ Реєстрація текстом заблокована. Спочатку підтвердіть реальну GPS-геопозицію на підконтрольній території України кнопкою нижче.",
          { parse_mode: "Markdown" }
        );
        await sendVerificationRequiredPrompt(ctx.chat.id);
        return;
      }

      const parts = ctx.message.text.split(" ").slice(1).join(" ");
      if (!parts) {
        await replyAndSchedule(
          ctx,
          "Вкажіть назву міста на підконтрольній території України (наприклад: `/setlocation Полтава`) або надішліть GPS-геопозицію кнопкою в чаті.",
          { parse_mode: "Markdown" }
        );
        return;
      }

      const city = findCityInText(parts);
      if (city) {
        if (!isControlledUkraineLocation(city.lat, city.lon)) {
          await replyAndSchedule(
            ctx,
            `⛔ *ЗАБЛОКОВАНО:* Локація *${city.nameUk}* знаходиться за лінією фронту на тимчасово окупованій території або поза Україною.`,
            { parse_mode: "Markdown" }
          );
          return;
        }
        const pref = this.storage.getPreference(ctx.chat.id) ?? {
          chatId: ctx.chat.id,
          lat: city.lat,
          lon: city.lon,
          radiusKm: 30,
          enabled: true,
          updatedAt: Date.now()
        };
        pref.lat = city.lat;
        pref.lon = city.lon;
        pref.enabled = true;
        pref.cityName = city.nameUk;
        pref.updatedAt = Date.now();
        this.storage.savePreference(pref);

        await replyAndSchedule(ctx, `✅ Сектор сповіщень оновлено: *${city.nameUk}* (${city.lat.toFixed(3)}, ${city.lon.toFixed(3)}). Радіус: *${pref.radiusKm} км*.`, {
          parse_mode: "Markdown"
        });
        await sendLaunchMessage(ctx.chat.id);
      } else {
        await replyAndSchedule(ctx, `Не вдалося знайти місто "${parts}". Спробуйте іншу назву на підконтрольній території України (Київ, Харків, Одеса, Дніпро, Запоріжжя, Львів тощо).`);
      }
    });

    bot.on("location", async (ctx) => {
      const chatId = ctx.chat.id;
      const existing = this.storage.getPreference(chatId);
      if (isBlockedCooldownActive(existing)) {
        await setChatMenuButtonAccess(env.botToken, chatId, null);
        await replyAndSchedule(
          ctx,
          "⛔ *ДОСТУП ТИМЧАСОВО ЗАБЛОКОВАНО НА 24 ГОДИНИ*\n\n" +
            "Виявлено попередню спробу входу з окупованої або іноземної території.",
          { parse_mode: "Markdown" }
        );
        return;
      }

      const check = validateTelegramLocationMessage(ctx.message);
      if (!check.ok) {
        if (check.reason === "outside_controlled_ukraine" && typeof check.lat === "number" && typeof check.lon === "number") {
          const blockedPref: UserAlertPreference = existing ?? {
            chatId,
            lat: check.lat,
            lon: check.lon,
            radiusKm: 30,
            enabled: false
          };
          blockedPref.lat = check.lat;
          blockedPref.lon = check.lon;
          blockedPref.cityName = "BLOCKED_OUTSIDE_UA";
          blockedPref.enabled = false;
          blockedPref.updatedAt = Date.now();
          this.storage.savePreference(blockedPref);
          await setChatMenuButtonAccess(env.botToken, chatId, null);
        }
        await replyAndSchedule(ctx, check.messageUk, { parse_mode: "Markdown" });
        return;
      }

      const nearest = findNearestOblast(check.lat, check.lon);
      const pref = existing ?? {
        chatId,
        lat: check.lat,
        lon: check.lon,
        radiusKm: 30,
        enabled: true
      };
      pref.lat = check.lat;
      pref.lon = check.lon;
      pref.enabled = true;
      pref.cityName = nearest.nameUk;
      pref.updatedAt = Date.now();
      this.storage.savePreference(pref);

      if (isHttps) {
        await setChatMenuButtonAccess(env.botToken, chatId, webAppUrl);
      }

      await replyAndSchedule(
        ctx,
        `✅ *Реальну локацію в Україні підтверджено!*\n📍 Сектор: *${nearest.nameUk}* (\`${check.lat.toFixed(4)}, ${check.lon.toFixed(4)}\`)\n📏 Радіус контролю: *${pref.radiusKm} км*\n🔓 Повний доступ до бота та Mini App відкрито!`,
        { parse_mode: "Markdown" }
      );
      await sendLaunchMessage(chatId);
    });

    const formatStatusReport = (): string => {
      const uptimeSec = Math.round(process.uptime());
      const hours = Math.floor(uptimeSec / 3600);
      const mins = Math.floor((uptimeSec % 3600) / 60);
      const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
      const trackCount = this.trackCountProvider ? this.trackCountProvider() : 0;
      const subsCount = this.storage.getAllPreferences().length;

      let sourcesReport = "";
      if (this.healthTracker) {
        const statuses = this.healthTracker.getStatuses();
        sourcesReport = statuses.map((s) => `• ${s.name}: ${s.status === "online" ? "🟢 OK" : "🟡 " + s.status} (${s.lastLatencyMs}ms)`).join("\n");
      }

      return (
        "⚙️ *Статус ядра Eye Radar*\n\n" +
        `⏱️ Аптайм: *${hours}г ${mins}хв*\n` +
        `💾 Пам'ять (RSS): *${memMb} MB*\n` +
        `📡 Активні повітряні цілі: *${trackCount}*\n` +
        `👥 Підписників на гео-оповіщення: *${subsCount}*\n\n` +
        `🔌 *Статус адаптерів даних:*\n` +
        (sourcesReport || "• Дані моніторингу джерел недоступні")
      );
    };

    bot.command("status", async (ctx) => {
      if (!isUserVerifiedInUkraine(ctx.chat.id)) {
        await sendVerificationRequiredPrompt(ctx.chat.id);
        return;
      }
      await replyAndSchedule(ctx, formatStatusReport(), { parse_mode: "Markdown" });
    });

    bot.action("cmd_status", async (ctx) => {
      await ctx.answerCbQuery();
      const chatId = ctx.chat?.id;
      if (!chatId) return;
      if (!isUserVerifiedInUkraine(chatId)) {
        await sendVerificationRequiredPrompt(chatId);
        return;
      }
      await replyAndSchedule(ctx, formatStatusReport(), { parse_mode: "Markdown" });
    });

    const formatAlertsReport = (): string => {
      if (!this.alertsSource) {
        return "⚠️ *Стан офіційних тривог невідомий* — джерело не підключено. Перевірте офіційні канали ДСНС / обласної ОВА.";
      }
      const now = Date.now();
      const meta = this.alertsSource.getMetadata(now);
      const names = this.alertsSource.getActiveAlertOblastNames();

      const formatTimeUk = (ts: number): string =>
        new Date(ts).toLocaleTimeString("uk-UA", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          timeZone: "Europe/Kyiv"
        });

      const formatAgeUk = (ts: number): string => {
        const ageSec = Math.max(0, Math.round((now - ts) / 1000));
        if (ageSec < 60) return `${ageSec} сек тому`;
        return `${Math.round(ageSec / 60)} хв тому`;
      };

      if (meta.status === "unavailable") {
        return (
          "⚠️ *Стан офіційних тривог невідомий* (немає зв'язку з джерелом).\n" +
          "Це *НЕ* відбій тривоги. Орієнтуйтесь на сирени та офіційні канали ДСНС / обласної ОВА."
        );
      }

      const confirmedTime = meta.lastConfirmedAt ? `${formatTimeUk(meta.lastConfirmedAt)} (${formatAgeUk(meta.lastConfirmedAt)})` : "невідомо";

      if (meta.status === "stale") {
        const lastStateBlock = names.length > 0
          ? `Останній підтверджений стан — активна тривога (${names.length}):\n` +
            names.slice(0, 20).map((n) => `• ${n}`).join("\n")
          : "Останній підтверджений стан — тривог не зафіксовано (але дані застарілі).";
        return (
          "⚠️ *Втрачено зв'язок із джерелом тривог — поточний стан невідомий (це НЕ відбій!).*\n\n" +
          `${lastStateBlock}\n\n` +
          `_Джерело: ${meta.source} · останнє підтвердження: ${confirmedTime}_\n` +
          "Перевірте офіційні канали ДСНС / обласної ОВА."
        );
      }

      if (names.length === 0) {
        return `🟢 *Офіційні повітряні тривоги відсутні*\n_Джерело: ${meta.source} · підтверджено ${confirmedTime}_`;
      }

      const missileSet = new Set(this.alertsSource.getMissileThreatOblasts());
      const allActive = this.alertsSource.getActiveAlerts().filter((a) => a.active);
      const missileOblasts = allActive.filter((a) => missileSet.has(a.name)).map((a) => a.name);
      const otherAlerts = allActive.filter((a) => !missileSet.has(a.name));

      const sections: string[] = [];
      if (missileOblasts.length > 0) {
        sections.push(
          `🔴 *Ракетна небезпека (${missileOblasts.length})* _(координати не підтверджено / регіон)_:\n` +
            missileOblasts.slice(0, 12).map((n) => `• ${n}`).join("\n")
        );
      }
      if (otherAlerts.length > 0) {
        sections.push(
          `🟠 *Повітряна тривога / загроза БпЛА (${otherAlerts.length}):*\n` +
            otherAlerts
              .slice(0, 18)
              .map((a) =>
                a.threatKind === "drone" || a.alertLevel === "yellow"
                  ? `• ${a.name} _(БпЛА)_`
                  : a.threatKind === "artillery"
                    ? `• ${a.name} _(артилерія)_`
                    : `• ${a.name}`
              )
              .join("\n")
        );
      }

      return (
        sections.join("\n\n") +
        `\n\n_Джерело: ${meta.source} · підтверджено ${confirmedTime}_`
      );
    };

    bot.command("alerts", async (ctx) => {
      if (!isUserVerifiedInUkraine(ctx.chat.id)) {
        await sendVerificationRequiredPrompt(ctx.chat.id);
        return;
      }
      await replyAndSchedule(ctx, formatAlertsReport(), {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[getRadarButton("🗺️ Відкрити радар")]]
        }
      });
    });

    bot.action("cmd_alerts", async (ctx) => {
      await ctx.answerCbQuery();
      const chatId = ctx.chat?.id;
      if (!chatId) return;
      if (!isUserVerifiedInUkraine(chatId)) {
        await sendVerificationRequiredPrompt(chatId);
        return;
      }
      await replyAndSchedule(ctx, formatAlertsReport(), {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [[getRadarButton("🗺️ Відкрити радар")]]
        }
      });
    });

    bot.command("support", async (ctx) => {
      const chatId = ctx.chat.id;
      if (!isUserVerifiedInUkraine(chatId)) {
        await sendVerificationRequiredPrompt(chatId);
        return;
      }
      const argRaw = (ctx.message?.text || "").replace(/^\/support(?:@\S+)?\s*/i, "").trim();
      const customStars = /^\d+$/.test(argRaw) ? Number.parseInt(argRaw, 10) : NaN;
      if (Number.isFinite(customStars) && customStars >= 1 && customStars <= 2500) {
        const sent = await sendStarsInvoiceToChat(chatId, customStars);
        if (!sent.ok) {
          await sendBotMessage(chatId, `⚠️ ${sent.error || "Не вдалося сформувати рахунок Telegram Stars."}`, {
            ttlMs: SIX_HOURS_MS,
            category: "ephemeral"
          });
        }
        return;
      }
      await sendBotMessage(
        chatId,
        "⭐ *Підтримати розробників EYE RADAR*\n\n" +
          "100% добровільного внеску через *Telegram Stars* надходить напряму на баланс @AppEye_bot для оплати серверів моніторингу й розвитку карт. Усі функції сервісу завжди безкоштовні.\n\n" +
          "Без жодних фіксованих шаблонів — надішліть будь-яку бажану суму командою `/support 10` або відкрийте вільне поле підтримки у додатку _(повідомлення автоматично видалиться через 30 хв)_.",
        {
          parse_mode: "Markdown",
          ttlMs: SIX_HOURS_MS,
          category: "ephemeral",
          dedupKey: "cmd:support",
          reply_markup: {
            inline_keyboard: [[getRadarButton("⭐ Підтримати у додатку")]]
          }
        }
      );
    });

    bot.action(/^stars_pay:(\d+)$/, async (ctx: any) => {
      const chatId = ctx.chat?.id;
      if (!chatId || !isUserVerifiedInUkraine(chatId)) {
        await ctx.answerCbQuery("Спочатку підтвердіть реальну локацію в Україні.");
        if (chatId) await sendVerificationRequiredPrompt(chatId);
        return;
      }
      const amount = Number.parseInt(ctx.match?.[1] || "0", 10);
      if (!chatId || !Number.isFinite(amount) || amount < 1) {
        await ctx.answerCbQuery("Некоректна сума у зірках.");
        return;
      }
      await ctx.answerCbQuery(`Формуємо рахунок на ${amount} ⭐...`);
      const res = await sendStarsInvoiceToChat(chatId, amount);
      if (!res.ok) {
        await sendBotMessage(chatId, `⚠️ ${res.error || "Не вдалося сформувати рахунок Telegram Stars."}`, {
          ttlMs: EPHEMERAL_TTL_MS,
          category: "ephemeral"
        });
      }
    });

    bot.on("pre_checkout_query", async (ctx: any) => {
      if (ctx.preCheckoutQuery) {
        await handlePreCheckoutQuery(ctx.preCheckoutQuery);
      }
    });

    bot.on("successful_payment", async (ctx: any) => {
      const chatId = ctx.chat?.id;
      const payment = ctx.message?.successful_payment;
      if (chatId && payment) {
        await handleSuccessfulPayment(chatId, payment);
      }
    });

    bot.command("report", async (ctx) => {
      if (!isUserVerifiedInUkraine(ctx.chat.id)) {
        await sendVerificationRequiredPrompt(ctx.chat.id);
        return;
      }
      const text = ctx.message.text.replace(/^\/report\s*/, "").trim().slice(0, 240);
      if (!text) {
        await replyAndSchedule(ctx, "Вкажіть спостереження після команди. Приклад: `/report Чую звук БпЛА біля Білої Церкви`", {
          parse_mode: "Markdown"
        });
        return;
      }

      if (isCitizenAirDefenseOrMilitaryReport("", text) || isProtectedDefenseInfrastructureText(text)) {
        await replyAndSchedule(
          ctx,
          "⛔ Публікація координат роботи ППО, радарів та військових об'єктів суворо заборонена.",
          { parse_mode: "Markdown" }
        );
        return;
      }

      const parsedObs = parseOsintText(text, Date.now());
      if (parsedObs.length > 0 && this.onReportHandler) {
        for (const obs of parsedObs) {
          obs.id = `citizen-tg-${Date.now().toString(36)}`;
          obs.source = "manual";
          obs.speed = 0;
          obs.altitude = undefined;
          obs.confidence = 0.45;
          obs.uncertaintyRadius = 5000;
          obs.threatEvidence = ["citizen_report"];
          obs.meta = {
            ...obs.meta,
            source_id: "manual",
            source_family: "manual",
            reportType: "citizen_telegram_report",
            unverifiedEyewitness: true,
            speedIsMeasured: false,
            model: "Неперевірене повідомлення очевидця (Telegram)",
            provenance: `Неперевірене повідомлення очевидця: «${text.slice(0, 120)}»`,
            isSynthetic: false
          };
          this.onReportHandler(obs);
        }
        await replyAndSchedule(ctx, `✅ Повідомлення зафіксовано як *неперевірене повідомлення очевидця* (без статусу підтвердженого ППО).`, {
          parse_mode: "Markdown"
        });
      } else {
        await replyAndSchedule(ctx, "ℹ️ Не вдалося визначити населений пункт у повідомленні. Вкажіть місто або район України.");
      }
    });
  }

  async subscribeUserLocation(
    chatId: number,
    lat: number,
    lon: number,
    cityName?: string,
    radiusKm = 30
  ): Promise<boolean> {
    const existing = this.storage.getPreference(chatId);
    if (isBlockedCooldownActive(existing)) {
      return false;
    }
    if (!isControlledUkraineLocation(lat, lon)) {
      if (existing) {
        existing.enabled = false;
        existing.updatedAt = Date.now();
        this.storage.savePreference(existing);
      }
      return false;
    }
    const nearest = findNearestOblast(lat, lon);
    const resolvedCity = cityName || nearest.nameUk;

    // If identical preference already confirmed, do not resend notification message
    const isSame =
      existing &&
      existing.enabled &&
      Math.abs(existing.lat - lat) < 0.001 &&
      Math.abs(existing.lon - lon) < 0.001 &&
      existing.radiusKm === radiusKm &&
      existing.cityName === resolvedCity;

    const locationMoved =
      !existing ||
      Math.hypot((existing.lat - lat) * 111.1, (existing.lon - lon) * 73) > 10;

    const now = Date.now();
    const pref: UserAlertPreference = {
      chatId,
      lat,
      lon,
      radiusKm,
      enabled: true,
      cityName: resolvedCity,
      lastAlertState: locationMoved ? undefined : existing?.lastAlertState,
      lastAlertLevel: locationMoved ? undefined : existing?.lastAlertLevel,
      lastNotified: locationMoved ? undefined : existing?.lastNotified,
      updatedAt: now
    };
    this.storage.savePreference(pref);

    if (isSame) {
      return true;
    }

    if (this.bot) {
      try {
        await sendBotMessage(
          chatId,
          `📍 *Локацію в Україні підтверджено!*\n\n` +
            `🎯 Сектор: *${escapeTelegramMd(resolvedCity)}* (${escapeTelegramMd(nearest.oblast)} обл.)\n` +
            `🌐 Координати: \`${lat.toFixed(4)}, ${lon.toFixed(4)}\`\n` +
            `📏 Радіус контролю: *${radiusKm} км*\n\n` +
            `🔓 *Повний доступ до всіх даних EYE RADAR відкрито!*\n` +
            `• Сигнали початку та відбою повітряної тривоги для вашого сектору\n` +
            `• Попередження про пряме наближення ударних БпЛА, ракет та КАБів у радіус ${radiusKm} км\n\n` +
            `_Змінити локацію можна кліком на карті або командою /setlocation_`,
          { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS, category: "standard" }
        );
        return true;
      } catch (err) {
        console.warn(`Could not send confirmation to chat ${chatId}:`, err);
      }
    }
    return true;
  }

  getUserLocation(chatId: number): UserAlertPreference | undefined {
    return this.storage.getPreference(chatId);
  }

  async broadcastThreatAlerts(tracks: TrackState[]): Promise<void> {
    if (!this.bot || this.isBroadcasting) return;
    this.isBroadcasting = true;
    try {
      await this.broadcastThreatAlertsInner(tracks);
    } finally {
      this.isBroadcasting = false;
    }
  }

  private async broadcastThreatAlertsInner(tracks: TrackState[]): Promise<void> {
    if (!this.bot) return;

    const preferences = this.storage.getAllPreferences();
    if (preferences.length === 0) return;

    const now = Date.now();
    const alertMeta = this.alertsSource ? this.alertsSource.getMetadata(now) : null;
    const isAlertFeedFresh = alertMeta?.status === "fresh";
    const activeOblastNames = this.alertsSource ? this.alertsSource.getActiveAlertOblastNames() : [];
    const missileOblastNames = this.alertsSource ? this.alertsSource.getMissileThreatOblasts() : [];
    const activeOblastsLower = activeOblastNames.map((o) => o.toLowerCase());
    const missileOblastsLower = missileOblastNames.map((o) => o.toLowerCase());
    const oblastLevelCache = new Map<string, { alarmed: boolean; missile: boolean }>();
    const getOblastLevel = (userOblastKey: string) => {
      const hit = oblastLevelCache.get(userOblastKey);
      if (hit) return hit;
      const matches = (list: string[]) =>
        list.some(
          (lower) =>
            lower.includes(userOblastKey) ||
            userOblastKey.includes(lower.replace("область", "").trim())
        );
      const val = {
        alarmed: matches(activeOblastsLower),
        missile: matches(missileOblastsLower)
      };
      oblastLevelCache.set(userOblastKey, val);
      return val;
    };

    // Pre-filter actionable tracks once per sweep instead of O(users * all_tracks)
    const threatTracks = tracks.filter(
      (t) =>
        !t.id.startsWith("citizen-") &&
        (t.threatLevel === "critical" ||
          t.threatLevel === "high" ||
          t.type === "uav" ||
          t.type === "munition" ||
          t.type === "bomb")
    );

    const sendJobs: Array<() => Promise<void>> = [];

    for (const pref of preferences) {
      if (!pref.enabled) continue;

      let geo = this.userGeoCache.get(pref.chatId);
      if (!geo || geo.lat !== pref.lat || geo.lon !== pref.lon) {
        if (this.userGeoCache.size >= this.maxUserGeoCache && !this.userGeoCache.has(pref.chatId)) {
          const oldest = this.userGeoCache.keys().next().value;
          if (oldest !== undefined) this.userGeoCache.delete(oldest);
        }
        const controlled = isControlledUkraineLocation(pref.lat, pref.lon);
        const nearest = controlled ? findNearestOblast(pref.lat, pref.lon) : { nameUk: "", oblast: "" };
        geo = {
          lat: pref.lat,
          lon: pref.lon,
          controlled,
          nearest,
          oblastKey: nearest.oblast.toLowerCase()
        };
        this.userGeoCache.set(pref.chatId, geo);
      }
      if (!geo.controlled) continue;

      const { nearest, oblastKey: userOblastKey } = geo;
      const oblastStatus = getOblastLevel(userOblastKey);
      const isOblastAlarmed = oblastStatus.alarmed;
      const isOblastMissile = oblastStatus.missile;
      const targetAlertLevel: "none" | "air_raid" | "missile" = isOblastMissile
        ? "missile"
        : isOblastAlarmed
        ? "air_raid"
        : "none";

      // 1. Regional Air Raid & Missile Danger transitions (Start / Escalation / All-Clear)
      // Strictly evaluate transitions ONLY when official alert source is fresh (outage != all-clear!)
      if (isAlertFeedFresh) {
        const isFirstCheck = pref.lastAlertState === undefined && pref.lastAlertLevel === undefined;
        const prevLevel: "none" | "air_raid" | "missile" =
          pref.lastAlertLevel ?? (pref.lastAlertState ? "air_raid" : pref.lastAlertState === false ? "none" : "none");
        const shouldSendInitialActive =
          isFirstCheck && targetAlertLevel !== "none" && now - (pref.lastNotified ?? 0) > 3 * 60_000;

        if (isFirstCheck && !shouldSendInitialActive) {
          this.storage.updateAlertState(pref.chatId, {
            lastAlertState: isOblastAlarmed,
            lastAlertLevel: targetAlertLevel
          });
        } else if (shouldSendInitialActive || isOblastAlarmed !== pref.lastAlertState || targetAlertLevel !== prevLevel) {
          this.storage.updateAlertState(pref.chatId, {
            lastAlertState: isOblastAlarmed,
            lastAlertLevel: targetAlertLevel,
            ...(shouldSendInitialActive ? { lastNotified: now } : {})
          });

          const capturedPref = pref;
          const capturedNearest = nearest;
          const capturedLevel = targetAlertLevel;
          const capturedOblastKey = userOblastKey;
          sendJobs.push(async () => {
            try {
              let alertSendRes: { blocked?: boolean } | undefined;
              if (capturedLevel === "missile" || capturedLevel === "air_raid") {
                alertSendRes = await sendBotMessage(
                  capturedPref.chatId,
                  formatBotRegionalAlertNotification({
                    level: capturedLevel,
                    pref: capturedPref,
                    nearest: capturedNearest,
                    tracks,
                    now
                  }),
                  {
                    parse_mode: "Markdown",
                    category: "active_warning",
                    ttlMs: SIX_HOURS_MS,
                    dedupKey: `oblast_alert:${capturedOblastKey}`,
                    holdUntilClear: true
                  }
                );
              } else {
                // Official all-clear: schedule all active warnings in this chat for deletion in 30 minutes
                await messageDeletionService.releaseActiveWarningsOnAllClear(capturedPref.chatId, THIRTY_MINUTES_MS, now);
                alertSendRes = await sendBotMessage(
                  capturedPref.chatId,
                  formatBotRegionalAlertNotification({
                    level: "clear",
                    pref: capturedPref,
                    nearest: capturedNearest,
                    tracks,
                    now
                  }),
                  {
                    parse_mode: "Markdown",
                    ttlMs: SIX_HOURS_MS,
                    category: "standard",
                    dedupKey: `oblast_clear:${capturedOblastKey}`,
                    holdUntilClear: false
                  }
                );
              }
              if (alertSendRes?.blocked) {
                capturedPref.enabled = false;
                capturedPref.updatedAt = now;
                this.storage.savePreference(capturedPref);
              }
            } catch {
              // Ignore delivery errors
            }
          });
        }
      }

      // 2. Direct aerial targets: rough bounding-box cull (~165 km) before exact haversine alert state machine
      if (threatTracks.length > 0) {
        for (const track of threatTracks) {
          if (Math.abs(track.lat - pref.lat) > 1.5 || Math.abs(track.lon - pref.lon) > 2.2) {
            continue;
          }
          const evalResult = alertStateMachine.evaluateTrack(pref, track, now);
          if (evalResult.shouldNotify) {
            this.storage.updateAlertState(pref.chatId, { lastNotified: now });

            const msg = formatBotTrackNotification({
              track,
              evalResult,
              pref,
              now
            });

            if (msg) {
              const capturedPref = pref;
              const capturedTrackId = track.id;
              sendJobs.push(async () => {
                try {
                  const trackSendRes = await sendBotMessage(capturedPref.chatId, msg, {
                    parse_mode: "Markdown",
                    category: "active_warning",
                    ttlMs: SIX_HOURS_MS,
                    dedupKey: `track:${capturedTrackId}`,
                    holdUntilClear: true
                  });
                  if (trackSendRes.blocked) {
                    capturedPref.enabled = false;
                    capturedPref.updatedAt = now;
                    this.storage.savePreference(capturedPref);
                  }
                } catch {
                  // Ignore delivery errors
                }
              });
            }
          }
        }
      }
    }

    // Periodically prune obsolete alertStateMachine lifecycle entries so RAM stays bounded forever
    alertStateMachine.pruneStale(now, new Set(tracks.map((t) => t.id)));

    // Flush queued Telegram messages with bounded concurrency so one slow chat never blocks others
    if (sendJobs.length > 0) {
      const CONCURRENCY = 8;
      let cursor = 0;
      const workers = Array.from({ length: Math.min(CONCURRENCY, sendJobs.length) }, async () => {
        while (cursor < sendJobs.length) {
          const idx = cursor++;
          await sendJobs[idx]();
        }
      });
      await Promise.all(workers);
    }
  }

  private getTargetWebhookUrl(): string {
    return (
      process.env.TELEGRAM_WEBHOOK_URL ||
      (env.publicBaseUrl.startsWith("https://")
        ? `${env.publicBaseUrl.replace(/\/+$/, "")}/api/telegram/webhook`
        : "https://eye-radar.onrender.com/api/telegram/webhook")
    );
  }

  async refreshPreferencesFromDb(): Promise<void> {
    await this.storage.refreshFromPostgres();
  }

  async ensureWebhookHealthy(): Promise<{ healthy: boolean; repaired: boolean; error: string | null }> {
    if (!this.bot || !env.botToken || process.env.NODE_ENV === "test") {
      return { healthy: true, repaired: false, error: null };
    }
    const targetWebhookUrl = this.getTargetWebhookUrl();
    const secretToken = getTelegramWebhookSecretToken(env.botToken);
    try {
      const info = await this.bot.telegram.getWebhookInfo();
      const needsRepair =
        info.url !== targetWebhookUrl ||
        Boolean(info.last_error_message) ||
        (info.pending_update_count ?? 0) > 50;

      if (!needsRepair) {
        this.webhookDiagnostics = {
          configured: true,
          webhookUrl: info.url || targetWebhookUrl,
          webAppUrl: this.webAppUrl,
          pendingUpdateCount: info.pending_update_count ?? 0,
          lastErrorMessage: info.last_error_message ?? null,
          checkedAt: Date.now()
        };
        return { healthy: true, repaired: false, error: null };
      }

      await this.bot.telegram.setWebhook(targetWebhookUrl, {
        drop_pending_updates: false,
        allowed_updates: ["message", "callback_query", "pre_checkout_query"],
        ...(secretToken ? { secret_token: secretToken } : {})
      });
      await setChatMenuButtonAccess(env.botToken, null, null);
      const updatedInfo = await this.bot.telegram.getWebhookInfo();
      this.webhookDiagnostics = {
        configured: true,
        webhookUrl: updatedInfo.url || targetWebhookUrl,
        webAppUrl: this.webAppUrl,
        pendingUpdateCount: updatedInfo.pending_update_count ?? 0,
        lastErrorMessage: updatedInfo.last_error_message ?? null,
        checkedAt: Date.now()
      };
      return {
        healthy: updatedInfo.url === targetWebhookUrl && !updatedInfo.last_error_message,
        repaired: true,
        error: updatedInfo.last_error_message ?? null
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.webhookDiagnostics.lastErrorMessage = msg;
      this.webhookDiagnostics.checkedAt = Date.now();
      return { healthy: false, repaired: false, error: msg };
    }
  }

  async launch(): Promise<void> {
    if (!this.bot) return;
    try {
      this.webhookDiagnostics.configured = true;
      if (process.env.NODE_ENV !== "test") {
        const targetWebhookUrl = this.getTargetWebhookUrl();
        const secretToken = getTelegramWebhookSecretToken(env.botToken);
        try {
          await this.bot.telegram.setWebhook(targetWebhookUrl, {
            drop_pending_updates: false,
            allowed_updates: ["message", "callback_query", "pre_checkout_query"],
            ...(secretToken ? { secret_token: secretToken } : {})
          });
          // Strictly revoke global default web_app menu button; granted ONLY per GPS-verified Ukraine chat
          await setChatMenuButtonAccess(env.botToken, null, null);
          const info = await this.bot.telegram.getWebhookInfo();
          this.webhookDiagnostics = {
            configured: true,
            webhookUrl: info.url || targetWebhookUrl,
            webAppUrl: this.webAppUrl,
            pendingUpdateCount: info.pending_update_count ?? 0,
            lastErrorMessage: info.last_error_message ?? null,
            checkedAt: Date.now()
          };
          console.log(`Telegram bot webhook bound to ${this.webhookDiagnostics.webhookUrl} (pending=${this.webhookDiagnostics.pendingUpdateCount}).`);
        } catch (whErr) {
          this.webhookDiagnostics.lastErrorMessage = (whErr as Error).message;
          this.webhookDiagnostics.checkedAt = Date.now();
          console.warn("Could not bind Telegram webhook:", (whErr as Error).message);
        }
      }
      if (env.adminId) {
        try {
          await sendBotMessage(Number(env.adminId), "🟢 Eye Radar cloud worker онлайн (webhook active).", {
            ttlMs: EPHEMERAL_TTL_MS,
            category: "ephemeral",
            dedupKey: "sys:worker_online"
          });
        } catch (err) {
          console.log("ℹ️ Повідомлення адміну не надіслано:", (err as Error).message);
        }
      }
    } catch (err) {
      console.warn("Could not launch Telegram bot in webhook mode:", err);
    }
  }

  getWebhookDiagnostics() {
    return { ...this.webhookDiagnostics };
  }

  getBotInstance(): Telegraf | null {
    return this.bot;
  }
}

export const createTelegramBot = (): EyeRadarBotManager => {
  return new EyeRadarBotManager();
};
