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
  handlePreCheckoutQuery,
  handleSuccessfulPayment,
  sendStarsInvoiceToChat,
  STARS_PRESET_AMOUNTS
} from "../../src/server/bot/starsPaymentService.js";
import { getPool, query } from "../../src/server/db/pool.js";
import {
  findCityInText,
  isControlledUkraineLocation,
  UKRAINE_CITIES
} from "../../src/server/sources/ukraineGeo.js";

const processedUpdates = new Set<number>();
const verifiedUkraineChats = new Set<number>();
const blockedOutsideUkraineChats = new Set<number>();
const MAX_PROCESSED_CACHE = 5000;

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

async function isChatVerifiedInUkraine(chatId: number): Promise<boolean> {
  if (blockedOutsideUkraineChats.has(chatId)) return false;
  if (verifiedUkraineChats.has(chatId)) return true;
  try {
    const pool = getPool();
    if (!pool) return true;
    const res = await query(
      `SELECT lat, lon, enabled FROM user_preferences WHERE chat_id = $1 LIMIT 1`,
      [chatId]
    );
    if (res.rows.length > 0) {
      const row = res.rows[0];
      const lat = Number(row.lat);
      const lon = Number(row.lon);
      if (row.enabled === false || !isControlledUkraineLocation(lat, lon)) {
        blockedOutsideUkraineChats.add(chatId);
        return false;
      }
      verifiedUkraineChats.add(chatId);
      return true;
    }
  } catch (err) {
    console.warn("[Telegram Webhook] DB verification lookup failed:", err);
  }
  return true;
}

async function markChatBlockedOutsideUkraine(
  chatId: number,
  lat: number,
  lon: number
): Promise<void> {
  verifiedUkraineChats.delete(chatId);
  blockedOutsideUkraineChats.add(chatId);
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
      [chatId, Number(lat.toFixed(3)), Number(lon.toFixed(3)), Date.now()]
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
  verifiedUkraineChats.add(chatId);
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
  const promptText =
    `🛡️ *EYE RADAR // ПЕРЕВІРКА ДОСТУПУ (УКРАЇНА)*\n\n` +
    `Доступ до бота та оперативних даних ППО надається **виключно резидентам підконтрольної території України** (з урахуванням лінії бойового зіткнення).\n\n` +
    `Для отримання повного доступу до карти, висот, швидкостей, напрямків руху цілей та сповіщень підтвердіть свою локацію кнопкою нижче або командою \`/setlocation <Місто>\`:`;

  await sendBotMessage(chatId, promptText, {
    parse_mode: "Markdown",
    reply_markup: {
      keyboard: [[{ text: "📍 Підтвердити локацію в Україні (GPS)", request_location: true }]],
      resize_keyboard: true,
      one_time_keyboard: true
    },
    ttlMs: SIX_HOURS_MS
  });
}

async function sendFullAccessLaunchMessage(chatId: number, token: string, webAppUrl: string): Promise<void> {
  const launchText =
    `🛰️ *EYE RADAR // СИСТЕМА МОНІТОРИНГУ ПОВІТРЯНОГО ПРОСТОРУ*\n\n` +
    `• Офіційні сигнали тривог ДСНС / ОВА та хвилі руху по районах у реальному часі\n` +
    `• Класифіковані спостереження військової авіації ADS-B (AWACS, ISR, танкери, транспорт)\n` +
    `• Жива лінія фронту DeepStateMap, супутникові термоточки NASA FIRMS та автоочищення повідомлень\n\n` +
    `_🔓 Доступ для території України активний. Натисніть кнопку нижче або «📡 Радар» у меню (повідомлення видаляються автоматично через 30 хв)._`;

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
          { text: "🔔 Тривоги", callback_data: "cmd_alerts" },
          { text: "⚙️ Статус", callback_data: "cmd_status" },
          { text: "🧹 Очистити чат", callback_data: "cmd_clean" }
        ]
      ]
    },
    category: "main_menu",
    dedupKey: "main_menu",
    forceNewMessage: true
  });

  void fetch(`https://api.telegram.org/bot${token}/setChatMenuButton`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      menu_button: {
        type: "web_app",
        text: "📡 Радар",
        web_app: { url: `${webAppUrl}?v=4.2.0` }
      }
    })
  }).catch(() => {});
}

function rememberUpdate(id: number): boolean {
  if (processedUpdates.has(id)) return false;
  if (processedUpdates.size > MAX_PROCESSED_CACHE) {
    const first = processedUpdates.values().next().value;
    if (first !== undefined) processedUpdates.delete(first);
  }
  processedUpdates.add(id);
  return true;
}

function formatLiveAlertsMessage(data: any): string {
  const alerts: Array<{ name: string; active?: boolean; alertLevel?: string; threatKind?: string }> = Array.isArray(data?.alerts)
    ? data.alerts.filter((a: any) => a?.active && typeof a?.name === "string")
    : [];
  const missileSet = new Set<string>(Array.isArray(data?.missileThreatOblasts) ? data.missileThreatOblasts : []);
  if (alerts.length === 0 && data?.status === "fresh") {
    return `🟢 *Офіційні повітряні тривоги відсутні*\n_Джерело: ${data?.source || "alerts.in.ua"}_`;
  }
  if (alerts.length === 0) {
    return "⚠️ *Стан офіційних тривог тимчасово недоступний* (це НЕ відбій — перевіряйте офіційні канали ДСНС).";
  }
  const missileOblasts = alerts.filter((a) => missileSet.has(a.name) || a.alertLevel === "red" || a.threatKind === "missile");
  const standardAlerts = alerts.filter((a) => !missileOblasts.some((m) => m.name === a.name));
  const blocks: string[] = [];
  if (missileOblasts.length > 0) {
    blocks.push(
      `🔴 *Ракетна небезпека (${missileOblasts.length})* _(координати не підтверджено / регіон)_:\n` +
        missileOblasts.slice(0, 12).map((a) => `• ${a.name}`).join("\n")
    );
  }
  if (standardAlerts.length > 0) {
    blocks.push(
      `🟠 *Повітряна тривога / загроза БпЛА (${standardAlerts.length}):*\n` +
        standardAlerts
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
  return `${blocks.join("\n\n")}\n\n_Джерело: ${data?.source || "alerts.in.ua"} · статус: ${data?.status || "fresh"}_`;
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
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    body += chunk;
  });

  req.on("end", async () => {
    const t0 = performance.now();
    try {
      // If BOT_TOKEN is not in local serverless env (e.g. Vercel Edge without BOT_TOKEN), proxy to Render backend where BOT_TOKEN is always active
      if (!token) {
        const proxyRes = await fetch("https://eye-radar.onrender.com/api/telegram/webhook", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(8500)
        });
        const proxyText = await proxyRes.text();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(proxyText || JSON.stringify({ ok: true, proxiedToRender: true }));
        return;
      }

      const update = JSON.parse(body);
      const updateId = update.update_id;

      if (typeof updateId === "number") {
        if (!rememberUpdate(updateId)) {
          console.log(`[Telegram Webhook] Duplicate update ${updateId} ignored.`);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, duplicate: true }));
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
          // 1a. Location verification via Telegram GPS message
          if (msg.location) {
            const loc = msg.location;
            if (!isControlledUkraineLocation(loc.latitude, loc.longitude)) {
              await markChatBlockedOutsideUkraine(chatId, loc.latitude, loc.longitude);
              const blockedText =
                `⛔ *ДОСТУП ЗАБЛОКОВАНО*\n\n` +
                `Координати \`${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}\` знаходяться поза підконтрольною територією України (РФ, РБ або за лінією фронту).\n` +
                `Доступ до бота та даних EYE RADAR суворо заборонено.`;
              await sendBotMessage(chatId, blockedText, {
                parse_mode: "Markdown",
                ttlMs: SIX_HOURS_MS
              });
            } else {
              const nearest = findNearestOblast(loc.latitude, loc.longitude);
              await saveVerifiedUkraineLocation(chatId, loc.latitude, loc.longitude, nearest.nameUk);
              const locText =
                `✅ *Локацію в Україні підтверджено!*\n` +
                `📍 Сектор: *${nearest.nameUk}* (\`${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}\`)\n\n` +
                `🔓 Повний доступ до всіх даних EYE RADAR, висот, швидкостей та сповіщень відкрито.`;
              await sendBotMessage(chatId, locText, {
                parse_mode: "Markdown",
                ttlMs: SIX_HOURS_MS
              });
              await sendFullAccessLaunchMessage(chatId, token, webAppUrl);
            }
          }

          // 1b. Command: /setlocation <Місто>
          else if (text.startsWith("/setlocation")) {
            const parts = text.split(" ").slice(1).join(" ").trim();
            if (!parts) {
              await sendBotMessage(
                chatId,
                "Вкажіть назву міста на підконтрольній території України (наприклад: `/setlocation Київ`) або натисніть кнопку GPS-підтвердження.",
                { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS }
              );
            } else {
              const city = findCityInText(parts);
              if (!city) {
                await sendBotMessage(
                  chatId,
                  `Не вдалося знайти місто "${parts}". Спробуйте іншу назву (Київ, Харків, Одеса, Дніпро, Запоріжжя, Львів тощо).`,
                  { ttlMs: SIX_HOURS_MS }
                );
              } else if (!isControlledUkraineLocation(city.lat, city.lon)) {
                await markChatBlockedOutsideUkraine(chatId, city.lat, city.lon);
                await sendBotMessage(
                  chatId,
                  `⛔ *ДОСТУП ЗАБЛОКОВАНО:* Локація *${city.nameUk}* знаходиться за лінією фронту на тимчасово окупованій території. Доступ дозволено лише на підконтрольній території України.`,
                  { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS }
                );
              } else {
                await saveVerifiedUkraineLocation(chatId, city.lat, city.lon, city.nameUk);
                await sendBotMessage(
                  chatId,
                  `✅ Локацію в Україні підтверджено: *${city.nameUk}* (\`${city.lat.toFixed(3)}, ${city.lon.toFixed(3)}\`).\n🔓 Повний доступ до всіх даних EYE RADAR відкрито!`,
                  { parse_mode: "Markdown", ttlMs: SIX_HOURS_MS }
                );
                await sendFullAccessLaunchMessage(chatId, token, webAppUrl);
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
              // Asynchronously clean old non-menu bot clutter in the background without blocking /start latency
              void messageDeletionService.purgeChatMessages(chatId, undefined, false).catch(() => {});
            }
          }

          // Command: /status (real live /health telemetry — zero hardcoded fake green)
          else if (text.startsWith("/status")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              let statusText = "⚠️ *Не вдалося отримати телеметрію ядра* — спробуйте за кілька секунд.";
              try {
                const resH = await fetch("https://eye-radar.onrender.com/health", {
                  signal: AbortSignal.timeout(4500)
                });
                if (resH.ok) {
                  const h = (await resH.json()) as any;
                  const configured = Array.isArray(h.sources) ? h.sources.filter((s: any) => s.configured) : [];
                  const lines = configured.map((s: any) => {
                    const icon = s.state === "LIVE" ? "🟢" : s.state === "AVAILABLE" ? "🔵" : s.state === "DEGRADED" ? "🟡" : "🔴";
                    return `• \`${s.name}\`: ${icon} ${s.state} (${s.lastRecordsCount ?? 0} зап. · ${s.lastLatencyMs ?? 0} мс)`;
                  });
                  statusText =
                    `⚙️ *Фактичний статус ядра Eye Radar*\n\n` +
                    `📡 Активних записів на карті: *${h.tracks ?? 0}*\n` +
                    `🟢 Живих сканерів: *${h.summary?.liveSources ?? 0}* · Стан: *${h.summary?.overallHealth ?? "UNKNOWN"}*\n` +
                    `🐘 Neon PostgreSQL: *${h.database?.ok ? `OK (${h.database.latencyMs} мс)` : "OFFLINE"}*\n` +
                    `💾 Пам'ять ядра: *${h.watchdog?.memoryMb ?? "?"} MB*\n` +
                    `🗑️ Автовидалення: *30 хв · тривоги: 30 хв після відбою*\n\n` +
                    `*Підключені сканери:*\n` +
                    (lines.join("\n") || "• немає даних");
                }
              } catch {}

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

          // Command: /alerts (real live active oblasts from /api/alerts with missile vs drone separation)
          else if (text.startsWith("/alerts")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              let alertsText = "⚠️ *Стан офіційних тривог тимчасово недоступний* (це НЕ відбій — перевіряйте офіційні канали ДСНС).";
              try {
                const resA = await fetch("https://eye-radar.onrender.com/api/alerts", {
                  signal: AbortSignal.timeout(4500)
                });
                if (resA.ok) {
                  alertsText = formatLiveAlertsMessage(await resA.json());
                }
              } catch {}

              await sendBotMessage(chatId, alertsText, {
                parse_mode: "Markdown",
                reply_markup: {
                  inline_keyboard: [[{ text: "🗺️ Переглянути карту тривог", web_app: { url: `${webAppUrl}?v=4.3.0` } }]]
                },
                ttlMs: EPHEMERAL_TTL_MS,
                category: "ephemeral",
                dedupKey: "cmd:alerts"
              });
            }
          }

          // Command: /support (voluntary Telegram Stars support)
          else if (text.startsWith("/support")) {
            await sendBotMessage(
              chatId,
              "⭐ *Підтримати розробників EYE RADAR*\n\n" +
                "100% добровільного внеску через *Telegram Stars* надходить напряму на баланс @AppEye_bot для оплати серверів моніторингу та карт. Усі функції сервісу завжди безкоштовні.\n\n" +
                "_Оберіть суму нижче (повідомлення буде автоматично видалено через 30 хвилин):_",
              {
                parse_mode: "Markdown",
                ttlMs: THIRTY_MINUTES_MS,
                category: "ephemeral",
                dedupKey: "cmd:support",
                reply_markup: {
                  inline_keyboard: [
                    STARS_PRESET_AMOUNTS.slice(0, 3).map((amt) => ({
                      text: `⭐ ${amt}`,
                      callback_data: `stars_pay:${amt}`
                    })),
                    STARS_PRESET_AMOUNTS.slice(3).map((amt) => ({
                      text: `⭐ ${amt}`,
                      callback_data: `stars_pay:${amt}`
                    }))
                  ]
                }
              }
            );
          }

          // Command: /briefing (live situational briefing + 15-min auto-delete)
          else if (text.startsWith("/briefing")) {
            const verified = await isChatVerifiedInUkraine(chatId);
            if (!verified) {
              await sendUkraineVerificationPrompt(chatId);
            } else {
              let briefingText =
                `📊 *Оперативне тактичне зведення*\n\n` +
                `Постійний моніторинг повітряного простору активний. Відкрийте радар для перегляду актуальної обстановки.`;
              try {
                const resB = await fetch("https://eye-radar.onrender.com/api/briefing", {
                  signal: AbortSignal.timeout(6000)
                });
                if (resB.ok) {
                  const data = (await resB.json()) as any;
                  if (typeof data.briefing === "string" && data.briefing.trim().length > 20) {
                    briefingText = data.briefing.slice(0, 3500);
                  }
                }
              } catch {}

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
        } else if (chatId && data === "cmd_alerts") {
          const verified = await isChatVerifiedInUkraine(chatId);
          if (!verified) {
            await sendUkraineVerificationPrompt(chatId);
          } else {
            let alertsText = "⚠️ *Стан офіційних тривог тимчасово недоступний* (це НЕ відбій).";
            try {
              const resA = await fetch("https://eye-radar.onrender.com/api/alerts", { signal: AbortSignal.timeout(4500) });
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
          const amt = Number.parseInt(data.split(":")[1] || "0", 10);
          const sent = await sendStarsInvoiceToChat(chatId, amt);
          if (!sent.ok) {
            await sendBotMessage(chatId, `⚠️ ${sent.error || "Не вдалося сформувати рахунок Telegram Stars."}`, {
              ttlMs: EPHEMERAL_TTL_MS,
              category: "ephemeral"
            });
          }
        } else if (chatId && data === "cmd_status") {
          const verified = await isChatVerifiedInUkraine(chatId);
          if (!verified) {
            await sendUkraineVerificationPrompt(chatId);
          } else {
            let statusText = "⚙️ *Ядро Eye Radar активне.*";
            try {
              const resH = await fetch("https://eye-radar.onrender.com/health", { signal: AbortSignal.timeout(4500) });
              if (resH.ok) {
                const h = (await resH.json()) as any;
                statusText =
                  `⚙️ *Статус Eye Radar*\n` +
                  `📡 Цілей/секторів: *${h.tracks ?? 0}*\n` +
                  `🟢 Живих сканерів: *${h.summary?.liveSources ?? 0}* (${h.summary?.overallHealth ?? "OK"})\n` +
                  `🗑️ Автовидалення: *30 хв · тривоги: 30 хв після відбою*`;
              }
            } catch {}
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

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, processedInMs: elapsedMs }));
    } catch (err: any) {
      console.error("[Telegram Webhook] Error processing update:", err);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, error: err?.message || String(err) }));
    }
  });
}
