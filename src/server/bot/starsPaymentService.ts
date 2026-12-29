import crypto from "node:crypto";
import { getPool, query } from "../db/pool.js";
import { messageDeletionService, sendBotMessage, SIX_HOURS_MS, THIRTY_MINUTES_MS } from "./messageDeletionService.js";
import { createLogger } from "../observability/logger.js";

const log = createLogger("stars-payments");

export const STARS_PRESET_AMOUNTS = [25, 50, 100, 250, 500] as const;
export const MIN_STARS = 1;
export const MAX_STARS = 2500;
export const STARS_FRAGMENT_MIN_PAYOUT = 1000;
export const STARS_HOLD_DAYS = 21;
export const STARS_HOLD_PERIOD_MS = STARS_HOLD_DAYS * 24 * 60 * 60 * 1000;
export const STARS_ESTIMATED_USD_RATE = 0.013;

export interface PreCheckoutQueryInput {
  id: string;
  from?: { id?: number };
  currency?: string;
  total_amount?: number;
  invoice_payload?: string;
}

export interface SuccessfulPaymentInput {
  currency?: string;
  total_amount?: number;
  invoice_payload?: string;
  telegram_payment_charge_id?: string;
  provider_payment_charge_id?: string;
}

const getBotToken = (): string =>
  (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || "").trim();

const MAX_INVOICE_PAYLOAD_AGE_MS = 24 * 60 * 60 * 1000;

const getSigningSecret = (): string => {
  const secret = (
    process.env.STARS_HMAC_SECRET ||
    process.env.ADMIN_API_KEY ||
    process.env.BOT_TOKEN ||
    process.env.TELEGRAM_BOT_TOKEN ||
    ""
  ).trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("Stars HMAC secret is not configured in production");
  }
  return "eye-radar-local-stars-test-key";
};

const processedChargeIds = new Set<string>();
const processedPayloads = new Set<string>();

/**
 * Generates an HMAC-SHA256 signed Telegram Stars invoice payload (<= 128 bytes).
 */
export function buildSignedStarsPayload(amountStars: number, chatId?: number): string {
  const safeAmt = Math.trunc(amountStars);
  const safeChat = typeof chatId === "number" && Number.isFinite(chatId) && chatId > 0 ? Math.trunc(chatId) : 0;
  const nonce = crypto.randomBytes(6).toString("hex");
  const ts = Date.now().toString(36);
  const body = `er_stars:${safeAmt}:${safeChat}:${ts}:${nonce}`;
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(body)
    .digest("hex")
    .slice(0, 24);
  return `${body}:${sig}`;
}

/**
 * Verifies an HMAC-SHA256 signed Stars invoice payload using constant-time comparison.
 */
export function verifySignedStarsPayload(
  payload: string,
  expectedAmount?: number
): { valid: boolean; amountStars?: number; chatId?: number; reason?: string } {
  if (!payload || typeof payload !== "string") {
    return { valid: false, reason: "Відсутні дані платіжного рахунку." };
  }
  const parts = payload.split(":");
  if (parts.length !== 6 || parts[0] !== "er_stars") {
    return { valid: false, reason: "Недійсний формат рахунку." };
  }
  const amountStars = Number.parseInt(parts[1], 10);
  const chatId = Number.parseInt(parts[2], 10);
  const tsMs = Number.parseInt(parts[3], 36);
  const sig = parts[5];
  if (!Number.isFinite(amountStars) || amountStars < MIN_STARS || amountStars > MAX_STARS) {
    return { valid: false, reason: "Некоректна сума у зірках." };
  }
  if (!Number.isFinite(tsMs) || tsMs <= 0 || Date.now() - tsMs > MAX_INVOICE_PAYLOAD_AGE_MS || tsMs > Date.now() + 300_000) {
    return { valid: false, reason: "Термін дії платіжного рахунку закінчився. Створіть новий." };
  }
  if (expectedAmount !== undefined && expectedAmount !== amountStars) {
    return { valid: false, reason: "Сума оплати не відповідає рахунку." };
  }
  let secret: string;
  try {
    secret = getSigningSecret();
  } catch {
    return { valid: false, reason: "Платіжний модуль тимчасово не налаштовано." };
  }
  const body = parts.slice(0, 5).join(":");
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(body)
    .digest("hex")
    .slice(0, 24);

  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: "Невірний цифровий підпис рахунку." };
  }
  return { valid: true, amountStars, chatId: Number.isFinite(chatId) ? chatId : 0 };
}

async function isPayloadAlreadyCredited(payload: string, chargeId?: string): Promise<boolean> {
  if (processedPayloads.has(payload)) return true;
  if (chargeId && processedChargeIds.has(chargeId)) return true;
  const pool = getPool();
  if (!pool) return false;
  const res = chargeId
    ? await query(
        `SELECT 1 FROM star_donations WHERE invoice_payload = $1 OR telegram_payment_charge_id = $2 LIMIT 1`,
        [payload, chargeId]
      )
    : await query(
        `SELECT 1 FROM star_donations WHERE invoice_payload = $1 LIMIT 1`,
        [payload]
      );
  return res.rows.length > 0;
}

export async function createStarsInvoiceLink(params: {
  amountStars: number;
  chatId?: number;
}): Promise<{ ok: true; invoiceUrl: string; payload: string; amountStars: number; currency: "XTR" } | { ok: false; error: string }> {
  const amount = Math.trunc(params.amountStars);
  if (!Number.isFinite(amount) || amount < MIN_STARS || amount > MAX_STARS) {
    return { ok: false, error: `Оберіть кількість від ${MIN_STARS} до ${MAX_STARS} Telegram Stars.` };
  }
  const token = getBotToken();
  if (!token) {
    return { ok: false, error: "Платіжний модуль бота тимчасово не налаштовано на сервері." };
  }

  const payload = buildSignedStarsPayload(amount, params.chatId);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/createInvoiceLink`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Підтримати розробників EYE RADAR",
        description: "100% добровільного внеску надходить напряму на баланс @AppEye_bot для оплати серверів моніторингу та розвитку цивільного оповіщення.",
        payload,
        provider_token: "",
        currency: "XTR",
        prices: [{ label: "Підтримка розробників EYE RADAR", amount }]
      }),
      signal: AbortSignal.timeout(6000)
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: string; description?: string };
    if (!res.ok || !data.ok || typeof data.result !== "string" || !data.result.startsWith("https://")) {
      log.warn({ error: data.description || `HTTP ${res.status}` }, "Failed to create Telegram Stars invoice link");
      return { ok: false, error: "Не вдалося створити рахунок Telegram Stars. Спробуйте пізніше." };
    }
    return {
      ok: true,
      invoiceUrl: data.result,
      payload,
      amountStars: amount,
      currency: "XTR"
    };
  } catch (err) {
    log.warn({ error: err instanceof Error ? err.message : String(err) }, "Stars createInvoiceLink network error");
    return { ok: false, error: "Помилка з'єднання з Telegram для створення рахунку." };
  }
}

async function answerPreCheckout(queryId: string, ok: boolean, errorMessage?: string): Promise<boolean> {
  const token = getBotToken();
  if (!token) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/answerPreCheckoutQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pre_checkout_query_id: queryId,
        ok,
        ...(ok ? {} : { error_message: errorMessage || "Платіж не пройшов перевірку." })
      }),
      signal: AbortSignal.timeout(5000)
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return Boolean(res.ok && data.ok);
  } catch {
    return false;
  }
}

export async function handlePreCheckoutQuery(
  preCheckout: PreCheckoutQueryInput
): Promise<{ ok: boolean; errorMessage?: string }> {
  if (!preCheckout?.id) {
    return { ok: false, errorMessage: "Некоректний запит підтвердження оплати." };
  }

  if (preCheckout.currency !== "XTR") {
    const msg = "Підтримується лише оплата через Telegram Stars (XTR).";
    await answerPreCheckout(preCheckout.id, false, msg);
    return { ok: false, errorMessage: msg };
  }

  const amount = Number(preCheckout.total_amount);
  const verified = verifySignedStarsPayload(preCheckout.invoice_payload || "", amount);
  if (!verified.valid) {
    const msg = verified.reason || "Помилка перевірки рахунку оплати.";
    await answerPreCheckout(preCheckout.id, false, msg);
    return { ok: false, errorMessage: msg };
  }

  if (
    verified.chatId &&
    verified.chatId > 0 &&
    typeof preCheckout.from?.id === "number" &&
    preCheckout.from.id !== verified.chatId
  ) {
    const msg = "Рахунок належить іншому користувачу Telegram.";
    await answerPreCheckout(preCheckout.id, false, msg);
    return { ok: false, errorMessage: msg };
  }

  try {
    if (await isPayloadAlreadyCredited(preCheckout.invoice_payload || "")) {
      const msg = "Цей платіж уже був опрацьований раніше.";
      await answerPreCheckout(preCheckout.id, false, msg);
      return { ok: false, errorMessage: msg };
    }
  } catch {
    const msg = "Тимчасова помилка перевірки платежу. Спробуйте ще раз.";
    await answerPreCheckout(preCheckout.id, false, msg);
    return { ok: false, errorMessage: msg };
  }

  const answered = await answerPreCheckout(preCheckout.id, true);
  if (!answered && getBotToken()) {
    return { ok: false, errorMessage: "Не вдалося передати підтвердження в Telegram." };
  }
  return { ok: true };
}

export async function handleSuccessfulPayment(
  chatId: number,
  payment: SuccessfulPaymentInput
): Promise<{ ok: boolean; credited: boolean; duplicate: boolean; amountStars?: number; error?: string }> {
  const currency = payment.currency;
  const amount = Number(payment.total_amount);
  const chargeId = (payment.telegram_payment_charge_id || "").trim();
  const payload = (payment.invoice_payload || "").trim();

  if (currency !== "XTR" || !chargeId || !Number.isFinite(amount) || amount < MIN_STARS) {
    return { ok: false, credited: false, duplicate: false, error: "Недійсні параметри платежу Telegram Stars." };
  }

  const verified = verifySignedStarsPayload(payload, amount);
  if (!verified.valid) {
    return { ok: false, credited: false, duplicate: false, error: verified.reason || "Підпис платежу недійсний." };
  }
  if (verified.chatId && verified.chatId > 0 && chatId !== verified.chatId) {
    return { ok: false, credited: false, duplicate: false, error: "Невідповідність користувача платіжного рахунку." };
  }

  try {
    if (await isPayloadAlreadyCredited(payload, chargeId)) {
      return { ok: true, credited: false, duplicate: true, amountStars: amount };
    }
  } catch (err) {
    log.warn({ error: err instanceof Error ? err.message : String(err) }, "Stars dedup DB lookup failed — requesting retry");
    return { ok: false, credited: false, duplicate: false, error: "Тимчасова помилка БД при перевірці платежу." };
  }

  const pool = getPool();
  if (pool) {
    try {
      const inserted = await query(
        `INSERT INTO star_donations
          (telegram_payment_charge_id, provider_payment_charge_id, invoice_payload, chat_id, amount_stars, currency, status, created_at)
         VALUES ($1, $2, $3, $4, $5, 'XTR', 'completed', $6)
         ON CONFLICT DO NOTHING
         RETURNING telegram_payment_charge_id`,
        [
          chargeId.slice(0, 160),
          (payment.provider_payment_charge_id || "").slice(0, 160) || null,
          payload.slice(0, 160),
          chatId,
          Math.trunc(amount),
          Date.now()
        ]
      );
      if (inserted.rows.length === 0) {
        processedChargeIds.add(chargeId);
        processedPayloads.add(payload);
        return { ok: true, credited: false, duplicate: true, amountStars: amount };
      }
    } catch (err) {
      log.warn({ error: err instanceof Error ? err.message : String(err) }, "Failed to persist Telegram Stars donation — requesting retry");
      return { ok: false, credited: false, duplicate: false, error: "Тимчасова помилка запису платежу. Telegram повторить доставку." };
    }
  } else if (process.env.NODE_ENV === "production") {
    log.error("DATABASE_URL unavailable during Stars payment in production — refusing silent credit");
    return { ok: false, credited: false, duplicate: false, error: "Тимчасова недоступність БД. Telegram повторить доставку платежу." };
  }

  processedChargeIds.add(chargeId);
  processedPayloads.add(payload);
  if (processedChargeIds.size > 2000) {
    const firstC = processedChargeIds.values().next().value;
    if (firstC) processedChargeIds.delete(firstC);
  }
  if (processedPayloads.size > 2000) {
    const firstP = processedPayloads.values().next().value;
    if (firstP) processedPayloads.delete(firstP);
  }

  if (getBotToken() && Number.isFinite(chatId) && chatId > 0) {
    void sendBotMessage(
      chatId,
      `⭐ *Щиро дякуємо за підтримку EYE RADAR!*\n\n` +
        `Зараховано добровільний внесок: *${Math.trunc(amount)} Telegram Stars*.\n` +
        `Ваша допомога підтримує безперервну роботу серверів та розвиток цивільного оповіщення.\n\n` +
        `_Квитанцію буде автоматично видалено з чату через 6 годин._`,
      {
        parse_mode: "Markdown",
        ttlMs: SIX_HOURS_MS,
        category: "standard",
        dedupKey: `stars_receipt:${chargeId.slice(0, 48)}`
      }
    ).catch(() => {});
  }

  return { ok: true, credited: true, duplicate: false, amountStars: amount };
}

export async function getDonationsSummary(): Promise<{ ok: boolean; totalTransactions: number; totalStars: number; error?: string }> {
  const pool = getPool();
  if (!pool) {
    return { ok: true, totalTransactions: processedChargeIds.size, totalStars: 0 };
  }
  try {
    const res = await query(
      `SELECT COUNT(*)::int as cnt, COALESCE(SUM(amount_stars), 0)::int as total FROM star_donations WHERE status = 'completed'`
    );
    return {
      ok: true,
      totalTransactions: Number(res.rows[0]?.cnt ?? 0),
      totalStars: Number(res.rows[0]?.total ?? 0)
    };
  } catch (err) {
    return { ok: false, totalTransactions: 0, totalStars: 0, error: err instanceof Error ? err.message : "DB error" };
  }
}

export async function sendStarsInvoiceToChat(
  chatId: number,
  amountStars: number
): Promise<{ ok: boolean; messageId?: number; error?: string }> {
  const token = getBotToken();
  const amount = Math.trunc(Number(amountStars));
  if (!token) {
    return { ok: false, error: "Платіжний модуль Telegram Stars тимчасово недоступний." };
  }
  if (!Number.isFinite(chatId) || chatId <= 0 || !Number.isFinite(amount) || amount < MIN_STARS || amount > MAX_STARS) {
    return { ok: false, error: `Оберіть суму від ${MIN_STARS} до ${MAX_STARS} Telegram Stars.` };
  }

  const payload = buildSignedStarsPayload(amount, chatId);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendInvoice`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        title: "Підтримати розробників EYE RADAR",
        description: `Добровільний внесок ${amount} ⭐: 100% надходить напряму на баланс @AppEye_bot на сервери та розвиток сервісу.`,
        payload,
        provider_token: "",
        currency: "XTR",
        prices: [{ label: "Добровільна підтримка розробників", amount }]
      }),
      signal: AbortSignal.timeout(6000)
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { message_id?: number };
      description?: string;
    };
    if (!res.ok || !data.ok || !data.result?.message_id) {
      log.warn({ error: data.description || `HTTP ${res.status}` }, "Failed to send Telegram Stars invoice to chat");
      return { ok: false, error: "Не вдалося надіслати рахунок Telegram Stars. Спробуйте пізніше." };
    }

    await messageDeletionService
      .scheduleDeletion(chatId, data.result.message_id, {
        ttlMs: THIRTY_MINUTES_MS,
        category: "ephemeral",
        dedupKey: `stars_invoice:${chatId}`
      })
      .catch(() => {});

    return { ok: true, messageId: data.result.message_id };
  } catch (err) {
    log.warn({ error: err instanceof Error ? err.message : String(err) }, "Stars sendInvoice network error");
    return { ok: false, error: "Помилка з'єднання з Telegram при надсиланні рахунку." };
  }
}

export interface BotStarTransactionsResult {
  ok: boolean;
  transactionsCount?: number;
  netStars?: number;
  totalIncomingStars?: number;
  totalOutgoingStars?: number;
  maturedIncomingStars?: number;
  pendingHoldIncomingStars?: number;
  nextUnlockAt?: number | null;
  error?: string;
}

export async function getTelegramBotStarBalance(): Promise<{
  ok: boolean;
  amount?: number;
  nanostarAmount?: number;
  error?: string;
}> {
  const token = getBotToken();
  if (!token) {
    return { ok: false, error: "BOT_TOKEN not configured" };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMyStarBalance`, {
      signal: AbortSignal.timeout(6000)
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { amount?: number; nanostar_amount?: number };
      description?: string;
    };
    if (!res.ok || !data.ok || typeof data.result?.amount !== "number" || !Number.isFinite(data.result.amount)) {
      return { ok: false, error: data.description || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      amount: Math.trunc(data.result.amount),
      nanostarAmount:
        typeof data.result.nanostar_amount === "number" && Number.isFinite(data.result.nanostar_amount)
          ? Math.trunc(data.result.nanostar_amount)
          : 0
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function getTelegramBotStarTransactions(
  limit = 100,
  now = Date.now()
): Promise<BotStarTransactionsResult> {
  const token = getBotToken();
  if (!token) {
    return { ok: false, error: "BOT_TOKEN not configured" };
  }
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getStarTransactions?limit=${safeLimit}`, {
      signal: AbortSignal.timeout(6000)
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: {
        transactions?: Array<{
          amount?: number;
          date?: number;
          source?: { type?: string };
          receiver?: { type?: string };
        }>;
      };
      description?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || `HTTP ${res.status}` };
    }
    const txs = Array.isArray(data.result?.transactions) ? data.result.transactions : [];
    const holdCutoffMs = now - STARS_HOLD_PERIOD_MS;
    let netStars = 0;
    let totalIncomingStars = 0;
    let totalOutgoingStars = 0;
    let maturedIncomingStars = 0;
    let pendingHoldIncomingStars = 0;
    let nextUnlockAt: number | null = null;

    for (const tx of txs) {
      if (typeof tx?.amount !== "number" || !Number.isFinite(tx.amount)) continue;
      const amt = Math.trunc(tx.amount);
      const txTsMs = typeof tx?.date === "number" && Number.isFinite(tx.date) ? tx.date * 1000 : 0;
      const isOutgoing = Boolean(tx.receiver && !tx.source);
      if (isOutgoing) {
        netStars -= amt;
        totalOutgoingStars += amt;
      } else {
        netStars += amt;
        totalIncomingStars += amt;
        if (txTsMs > 0 && txTsMs <= holdCutoffMs) {
          maturedIncomingStars += amt;
        } else {
          pendingHoldIncomingStars += amt;
          if (txTsMs > 0) {
            const unlockAt = txTsMs + STARS_HOLD_PERIOD_MS;
            if (nextUnlockAt === null || unlockAt < nextUnlockAt) {
              nextUnlockAt = unlockAt;
            }
          }
        }
      }
    }
    return {
      ok: true,
      transactionsCount: txs.length,
      netStars,
      totalIncomingStars,
      totalOutgoingStars,
      maturedIncomingStars,
      pendingHoldIncomingStars,
      nextUnlockAt
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface StarsTreasuryReport {
  ok: boolean;
  currency: "XTR";
  botUsername: "AppEye_bot";
  directToBotOwner: true;
  manualWithdrawalOnly: true;
  currentBalanceStars: number | null;
  maturedEstimateStars: number;
  pendingHoldStars: number;
  minPayoutStars: number;
  holdDays: number;
  estimatedUsdRate: number;
  estimatedUsdAvailable: number;
  estimatedUsdTotal: number | null;
  readyForFragmentWithdraw: boolean;
  starsNeededForWithdraw: number;
  nextUnlockAt: number | null;
  ledger: { ok: boolean; totalTransactions: number; totalStars: number; error?: string };
  transactions: BotStarTransactionsResult;
  checkedAt: number;
  error?: string;
}

/**
 * Computes an honest, read-only Telegram Stars treasury snapshot (21-day Fragment hold & 1,000 ⭐ payout floor).
 * Note: Telegram provides NO API for automated Stars withdrawal or direct hosting card billing.
 */
export async function getStarsTreasuryReport(now = Date.now()): Promise<StarsTreasuryReport> {
  const [balance, txSummary, ledger] = await Promise.all([
    getTelegramBotStarBalance(),
    getTelegramBotStarTransactions(100, now),
    getDonationsSummary()
  ]);

  const currentBalanceStars = balance.ok && typeof balance.amount === "number" ? Math.max(0, balance.amount) : null;
  const maturedNet = Math.max(0, (txSummary.maturedIncomingStars ?? 0) - (txSummary.totalOutgoingStars ?? 0));
  const maturedEstimateStars = txSummary.ok
    ? currentBalanceStars !== null
      ? Math.min(currentBalanceStars, maturedNet)
      : maturedNet
    : 0;
  const pendingHoldStars =
    currentBalanceStars !== null
      ? Math.max(0, currentBalanceStars - maturedEstimateStars)
      : txSummary.pendingHoldIncomingStars ?? 0;
  const estimatedUsdAvailable = Math.round(maturedEstimateStars * STARS_ESTIMATED_USD_RATE * 100) / 100;
  const estimatedUsdTotal =
    currentBalanceStars !== null
      ? Math.round(currentBalanceStars * STARS_ESTIMATED_USD_RATE * 100) / 100
      : null;
  const ok = Boolean(balance.ok || txSummary.ok);
  const error = ok ? undefined : balance.error || txSummary.error || "Telegram Stars API unavailable";

  return {
    ok,
    currency: "XTR",
    botUsername: "AppEye_bot",
    directToBotOwner: true,
    manualWithdrawalOnly: true,
    currentBalanceStars,
    maturedEstimateStars,
    pendingHoldStars,
    minPayoutStars: STARS_FRAGMENT_MIN_PAYOUT,
    holdDays: STARS_HOLD_DAYS,
    estimatedUsdRate: STARS_ESTIMATED_USD_RATE,
    estimatedUsdAvailable,
    estimatedUsdTotal,
    readyForFragmentWithdraw: maturedEstimateStars >= STARS_FRAGMENT_MIN_PAYOUT,
    starsNeededForWithdraw: Math.max(0, STARS_FRAGMENT_MIN_PAYOUT - maturedEstimateStars),
    nextUnlockAt: txSummary.nextUnlockAt ?? null,
    ledger,
    transactions: txSummary,
    checkedAt: now,
    ...(error ? { error } : {})
  };
}

export function formatStarsTreasuryMessageUk(report: StarsTreasuryReport): string {
  if (!report.ok) {
    return `⚠️ *Казна Telegram Stars тимчасово недоступна*\n_${report.error || "Перевірте BOT_TOKEN"}_`;
  }
  const totalStr = report.currentBalanceStars !== null ? `${report.currentBalanceStars} ⭐` : "невідомо";
  const usdTotalStr = report.estimatedUsdTotal !== null ? ` (~$${report.estimatedUsdTotal.toFixed(2)})` : "";
  const statusLine = report.readyForFragmentWithdraw
    ? `✅ Доступно до ручного виводу на *Fragment*`
    : `⏳ До порогу виводу (${report.minPayoutStars} ⭐) бракує: *${report.starsNeededForWithdraw} ⭐*`;
  const unlockLine =
    report.pendingHoldStars > 0 && report.nextUnlockAt
      ? `\n• Найближче розмороження (${report.holdDays} дн.): *${new Date(report.nextUnlockAt).toLocaleDateString("uk-UA")}*`
      : "";
  return (
    `⭐ *Казна @${report.botUsername} (лише читання)*\n\n` +
    `• Баланс: *${totalStr}*${usdTotalStr}\n` +
    `• Готові (> ${report.holdDays} дн.): *${report.maturedEstimateStars} ⭐* (~$${report.estimatedUsdAvailable.toFixed(2)})\n` +
    `• На холді (< ${report.holdDays} дн.): *${report.pendingHoldStars} ⭐*${unlockLine}\n` +
    `• Транзакцій у реєстрі: *${report.ledger.totalTransactions}* (${report.ledger.totalStars} ⭐)\n\n` +
    `${statusLine}\n` +
    `_Автовивід зірок та автооплата хостингів недоступні в Telegram — вивід лише вручну через fragment.com (2FA) у TON._`
  );
}

export async function maybeNotifyAdminStarsReady(now = Date.now()): Promise<{
  checked: boolean;
  ready: boolean;
  notified: boolean;
}> {
  const adminIdRaw = (process.env.ADMIN_ALERT_CHAT_ID || process.env.ADMIN_ID || "").trim();
  const adminChatId = Number.parseInt(adminIdRaw, 10);
  if (!getBotToken() || !Number.isFinite(adminChatId) || adminChatId <= 0) {
    return { checked: false, ready: false, notified: false };
  }
  const report = await getStarsTreasuryReport(now);
  if (!report.ok || !report.readyForFragmentWithdraw) {
    return { checked: report.ok, ready: false, notified: false };
  }
  const sent = await sendBotMessage(adminChatId, formatStarsTreasuryMessageUk(report), {
    parse_mode: "Markdown",
    category: "standard",
    dedupKey: "stars_treasury_ready",
    ttlMs: SIX_HOURS_MS
  });
  return { checked: true, ready: true, notified: sent.ok };
}

export function resetStarsMemoryCacheForTests(): void {
  processedChargeIds.clear();
  processedPayloads.clear();
}
