// src/server/bot/messageDeletionService.ts
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getPool, query } from "../db/pool.js";
import { RETENTION_POLICY } from "../core/lifecyclePolicy.js";
import { createLogger } from "../observability/logger.js";

const log = createLogger("message-lifecycle");

export type BotMessageCategory = "standard" | "active_warning" | "ephemeral" | "main_menu";

export interface DeletionJob {
  chatId: number;
  messageId: number;
  sentAt?: number;
  deleteAt: number;
  createdAt: number;
  deletedAt?: number;
  retryCount: number;
  status: "pending" | "completed" | "failed";
  category?: BotMessageCategory;
  dedupKey?: string;
  holdUntilClear?: boolean;
  lastError?: string;
}

export interface ScheduleDeletionOptions {
  ttlMs?: number;
  category?: BotMessageCategory;
  dedupKey?: string;
  holdUntilClear?: boolean;
}

export const THIRTY_MINUTES_MS = RETENTION_POLICY.BOT_POST_ALL_CLEAR_TTL_MS;
export const DEFAULT_BOT_TTL_MS = RETENTION_POLICY.BOT_STANDARD_NOTIFICATION_TTL_MS;
export const SIX_HOURS_MS = DEFAULT_BOT_TTL_MS;
export const EPHEMERAL_TTL_MS = RETENTION_POLICY.BOT_EPHEMERAL_REPLY_TTL_MS;
export const TEST_TTL_MS = RETENTION_POLICY.BOT_TEST_TTL_MS;

const getBotTokenFromEnv = (): string =>
  (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || "").trim();

const isAlreadyAbsentTelegramError = (msg: string): boolean =>
  msg.toLowerCase().includes("message to delete not found");

const isNonRetryableTelegramError = (msg: string): boolean => {
  const lower = msg.toLowerCase();
  return (
    lower.includes("message to delete not found") ||
    lower.includes("message can't be deleted") ||
    lower.includes("message identifier is not specified") ||
    lower.includes("chat not found") ||
    lower.includes("bot was blocked") ||
    lower.includes("user is deactivated")
  );
};

export const isPermanentChatBlockedError = (msg: string): boolean => {
  const lower = msg.toLowerCase();
  return (
    lower.includes("bot was blocked") ||
    lower.includes("user is deactivated") ||
    lower.includes("chat not found") ||
    lower.includes("bot can't initiate conversation") ||
    lower.includes("group chat was deactivated") ||
    lower.includes("chat_write_forbidden")
  );
};

const OUTBOUND_PER_CHAT_MIN_GAP_MS = 1_000;
const OUTBOUND_GLOBAL_WINDOW_MS = 1_000;
const OUTBOUND_GLOBAL_MAX_PER_SEC = 25;
const MAX_PACED_CHATS = 5_000;
const lastOutboundPerChat = new Map<number, number>();
let globalOutboundTimestamps: number[] = [];

async function paceTelegramOutboundSend(chatId: number): Promise<void> {
  if (process.env.NODE_ENV === "test") return;

  const now = Date.now();
  if (Number.isFinite(chatId)) {
    const lastChatSend = lastOutboundPerChat.get(chatId) ?? 0;
    const chatWait = OUTBOUND_PER_CHAT_MIN_GAP_MS - (now - lastChatSend);
    if (chatWait > 0) {
      await new Promise((resolve) => setTimeout(resolve, chatWait));
    }
  }

  const afterChatWait = Date.now();
  globalOutboundTimestamps = globalOutboundTimestamps.filter(
    (ts) => afterChatWait - ts < OUTBOUND_GLOBAL_WINDOW_MS
  );
  if (globalOutboundTimestamps.length >= OUTBOUND_GLOBAL_MAX_PER_SEC) {
    const oldest = globalOutboundTimestamps[0];
    const globalWait = Math.max(0, OUTBOUND_GLOBAL_WINDOW_MS - (afterChatWait - oldest));
    if (globalWait > 0) {
      await new Promise((resolve) => setTimeout(resolve, globalWait));
    }
    const afterGlobalWait = Date.now();
    globalOutboundTimestamps = globalOutboundTimestamps.filter(
      (ts) => afterGlobalWait - ts < OUTBOUND_GLOBAL_WINDOW_MS
    );
  }

  const stamp = Date.now();
  globalOutboundTimestamps.push(stamp);
  if (Number.isFinite(chatId)) {
    if (lastOutboundPerChat.size >= MAX_PACED_CHATS && !lastOutboundPerChat.has(chatId)) {
      const oldestKey = lastOutboundPerChat.keys().next().value;
      if (oldestKey !== undefined) lastOutboundPerChat.delete(oldestKey);
    }
    lastOutboundPerChat.set(chatId, stamp);
  }
}

export function cleanupOutboundPacing(now = Date.now()): number {
  let removed = 0;
  for (const [cid, ts] of lastOutboundPerChat.entries()) {
    if (now - ts > 10 * 60_000) {
      lastOutboundPerChat.delete(cid);
      removed += 1;
    }
  }
  globalOutboundTimestamps = globalOutboundTimestamps.filter(
    (ts) => now - ts < OUTBOUND_GLOBAL_WINDOW_MS
  );
  return removed;
}

const MAX_LOCAL_QUEUE_SIZE = 5_000;
const DELETION_LEASE_MS = 60_000;

export class MessageDeletionService {
  private isPostgresAvailable = false;
  private initPromise: Promise<void> | null = null;
  private localQueue = new Map<string, DeletionJob>();
  private readonly storagePath: string;
  private isProcessing = false;
  private nextSweepNotBefore = 0;
  private lastSweepAt: number | null = null;
  private totalDeleted = 0;
  private totalErrors = 0;

  constructor(customStoragePath?: string) {
    const isVercel = Boolean(process.env.VERCEL);
    this.storagePath =
      customStoragePath ||
      (isVercel
        ? resolve("/tmp", "message_deletion_queue.json")
        : resolve(process.cwd(), "data", "message_deletion_queue.json"));
    this.initLocalStore();
    this.initPromise = this.initPostgres();
  }

  private initLocalStore(): void {
    try {
      const dir = dirname(this.storagePath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
      if (existsSync(this.storagePath)) {
        const raw = readFileSync(this.storagePath, "utf8");
        const list = JSON.parse(raw) as DeletionJob[];
        for (const job of list) {
          const key = `${job.chatId}:${job.messageId}`;
          this.localQueue.set(key, job);
        }
      }
    } catch (err) {
      log.warn("Could not read local queue file");
    }
  }

  private persistLocalStore(): void {
    // Cloud-only in production when Neon Postgres is active: zero local container disk writes
    if (process.env.NODE_ENV === "production" && this.isPostgresAvailable) {
      return;
    }
    try {
      const dir = dirname(this.storagePath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
      const data = JSON.stringify([...this.localQueue.values()], null, 2);
      const tempPath = `${this.storagePath}.tmp`;
      writeFileSync(tempPath, data, "utf8");
      renameSync(tempPath, this.storagePath);
    } catch (err) {
      log.warn("Failed to persist local queue");
    }
  }

  private async ensurePostgres(): Promise<boolean> {
    if (process.env.NODE_ENV === "test" && !process.env.TEST_POSTGRES) {
      return false;
    }
    const activePool = getPool();
    if (!activePool) {
      this.isPostgresAvailable = false;
      return false;
    }
    if (this.isPostgresAvailable) return true;
    if (!this.initPromise) {
      this.initPromise = this.initPostgres().finally(() => {
        this.initPromise = null;
      });
    }
    await this.initPromise;
    return this.isPostgresAvailable && Boolean(getPool());
  }

  private async initPostgres(): Promise<void> {
    if (process.env.NODE_ENV === "test" && !process.env.TEST_POSTGRES) {
      this.isPostgresAvailable = false;
      return;
    }
    try {
      const sharedPool = getPool();
      if (!sharedPool) {
        this.isPostgresAvailable = false;
        return;
      }

      const client = await sharedPool.connect();
      try {
        await client.query(`
          ALTER TABLE bot_message_deletion_queue ADD COLUMN IF NOT EXISTS locked_until BIGINT;
        `).catch(() => {});
        await client.query(`
          CREATE TABLE IF NOT EXISTS bot_message_deletion_queue (
            chat_id BIGINT NOT NULL,
            message_id BIGINT NOT NULL,
            sent_at BIGINT,
            delete_at BIGINT NOT NULL,
            created_at BIGINT NOT NULL,
            deleted_at BIGINT,
            retry_count INT DEFAULT 0,
            status VARCHAR(20) DEFAULT 'pending',
            category VARCHAR(32) DEFAULT 'standard',
            dedup_key VARCHAR(128),
            hold_until_clear BOOLEAN DEFAULT false,
            locked_until BIGINT,
            last_error TEXT,
            PRIMARY KEY (chat_id, message_id)
          );
          ALTER TABLE bot_message_deletion_queue ADD COLUMN IF NOT EXISTS sent_at BIGINT;
          ALTER TABLE bot_message_deletion_queue ADD COLUMN IF NOT EXISTS deleted_at BIGINT;
          ALTER TABLE bot_message_deletion_queue ADD COLUMN IF NOT EXISTS category VARCHAR(32) DEFAULT 'standard';
          ALTER TABLE bot_message_deletion_queue ADD COLUMN IF NOT EXISTS dedup_key VARCHAR(128);
          ALTER TABLE bot_message_deletion_queue ADD COLUMN IF NOT EXISTS hold_until_clear BOOLEAN DEFAULT false;
          ALTER TABLE bot_message_deletion_queue ADD COLUMN IF NOT EXISTS locked_until BIGINT;
          CREATE INDEX IF NOT EXISTS idx_bmdq_delete_at ON bot_message_deletion_queue (delete_at) WHERE status = 'pending';
          CREATE INDEX IF NOT EXISTS idx_bmdq_status ON bot_message_deletion_queue (status, created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_bmdq_chat_dedup ON bot_message_deletion_queue (chat_id, dedup_key) WHERE status = 'pending';
          CREATE INDEX IF NOT EXISTS idx_bmdq_hold_active ON bot_message_deletion_queue (chat_id, hold_until_clear) WHERE status = 'pending' AND hold_until_clear = true;
        `);
        this.isPostgresAvailable = true;
        // Hydrate surviving pending jobs from Neon PostgreSQL into localQueue immediately on startup
        // so restart recovery restores dedupKey lookup and queue metrics without blind spots.
        const hydrated = await client.query(
          `SELECT chat_id as "chatId", message_id as "messageId", sent_at as "sentAt",
                  delete_at as "deleteAt", created_at as "createdAt", retry_count as "retryCount",
                  category, dedup_key as "dedupKey", hold_until_clear as "holdUntilClear"
           FROM bot_message_deletion_queue
           WHERE status = 'pending'
           ORDER BY delete_at ASC
           LIMIT 500`
        );
        for (const row of hydrated.rows) {
          const chatId = Number(row.chatId);
          const messageId = Number(row.messageId);
          if (!Number.isFinite(chatId) || !Number.isFinite(messageId)) continue;
          const key = `${chatId}:${messageId}`;
          if (!this.localQueue.has(key)) {
            this.localQueue.set(key, {
              chatId,
              messageId,
              sentAt: row.sentAt ? Number(row.sentAt) : undefined,
              deleteAt: Number(row.deleteAt),
              createdAt: Number(row.createdAt || Date.now()),
              retryCount: Number(row.retryCount || 0),
              status: "pending",
              category: (row.category as BotMessageCategory) || "standard",
              dedupKey: row.dedupKey || undefined,
              holdUntilClear: Boolean(row.holdUntilClear)
            });
          }
        }
      } finally {
        client.release();
      }
    } catch (err) {
      log.warn("PostgreSQL queue unavailable, using local fallback");
      this.isPostgresAvailable = false;
    } finally {
      if (!this.isPostgresAvailable) {
        this.initPromise = null;
      }
    }
  }

  async scheduleDeletion(
    chatId: number,
    messageId: number,
    ttlOrOptions: number | ScheduleDeletionOptions = SIX_HOURS_MS,
    now = Date.now()
  ): Promise<void> {
    const opts: ScheduleDeletionOptions =
      typeof ttlOrOptions === "number" ? { ttlMs: ttlOrOptions } : ttlOrOptions;
    const category: BotMessageCategory = opts.category ?? "standard";
    const holdUntilClear = opts.holdUntilClear ?? category === "active_warning";
    const defaultTtl =
      category === "active_warning"
        ? RETENTION_POLICY.BOT_ACTIVE_WARNING_SAFETY_TTL_MS
        : category === "ephemeral"
        ? EPHEMERAL_TTL_MS
        : category === "main_menu"
        ? RETENTION_POLICY.BOT_MAIN_MENU_TTL_MS
        : DEFAULT_BOT_TTL_MS;
    const ttlMs = opts.ttlMs ?? defaultTtl;
    const deleteAt = now + ttlMs;
    const key = `${chatId}:${messageId}`;

    const job: DeletionJob = {
      chatId,
      messageId,
      sentAt: now,
      deleteAt,
      createdAt: now,
      retryCount: 0,
      status: "pending",
      category,
      dedupKey: opts.dedupKey,
      holdUntilClear
    };

    if (!this.localQueue.has(key) && this.localQueue.size >= MAX_LOCAL_QUEUE_SIZE) {
      for (const [k, existing] of this.localQueue.entries()) {
        if (!existing.holdUntilClear || existing.status !== "pending") {
          this.localQueue.delete(k);
          break;
        }
      }
      if (this.localQueue.size >= MAX_LOCAL_QUEUE_SIZE) {
        const oldestKey = this.localQueue.keys().next().value;
        if (oldestKey !== undefined) this.localQueue.delete(oldestKey);
      }
    }
    this.localQueue.set(key, job);
    this.persistLocalStore();

    if (await this.ensurePostgres()) {
      try {
        await query(
          `INSERT INTO bot_message_deletion_queue
            (chat_id, message_id, sent_at, delete_at, created_at, retry_count, status, category, dedup_key, hold_until_clear, locked_until)
           VALUES ($1, $2, $3, $4, $5, 0, 'pending', $6, $7, $8, NULL)
           ON CONFLICT (chat_id, message_id) DO UPDATE SET
             sent_at = $3,
             delete_at = $4,
             status = 'pending',
             category = $6,
             dedup_key = $7,
             hold_until_clear = $8,
             locked_until = NULL`,
          [chatId, messageId, now, deleteAt, now, category, opts.dedupKey ?? null, holdUntilClear]
        );
      } catch (err) {
        log.warn("Failed to insert deletion job into Postgres");
      }
    }
  }

  /**
   * Finds all active pending message IDs in `chatId` matching `dedupKey`.
   */
  async findAllPendingByDedupKey(chatId: number, dedupKey: string): Promise<number[]> {
    const ids = new Set<number>();
    for (const job of this.localQueue.values()) {
      if (job.chatId === chatId && job.status === "pending" && job.dedupKey === dedupKey) {
        ids.add(job.messageId);
      }
    }

    if (await this.ensurePostgres()) {
      try {
        const res = await query(
          `SELECT message_id as "messageId"
           FROM bot_message_deletion_queue
           WHERE chat_id = $1 AND dedup_key = $2 AND status = 'pending'
           ORDER BY created_at DESC`,
          [chatId, dedupKey]
        );
        for (const row of res.rows) {
          const mid = Number(row.messageId);
          if (Number.isFinite(mid)) ids.add(mid);
        }
      } catch {}
    }
    return [...ids];
  }

  /**
   * Finds an active pending message in `chatId` matching `dedupKey` so repeated
   * notifications update the existing message in-place rather than spamming new ones.
   */
  async findPendingByDedupKey(chatId: number, dedupKey: string): Promise<number | null> {
    const all = await this.findAllPendingByDedupKey(chatId, dedupKey);
    return all.length > 0 ? all[0] : null;
  }

  /**
   * Called on official air-raid ALL-CLEAR ("відбій") for `chatId`:
   * Releases all active civil warning messages (`category === "active_warning"` or `holdUntilClear === true`)
   * and schedules their deletion in exactly 30 minutes (`BOT_POST_ALL_CLEAR_TTL_MS`).
   */
  async releaseActiveWarningsOnAllClear(
    chatId: number,
    postClearTtlMs = THIRTY_MINUTES_MS,
    now = Date.now()
  ): Promise<number> {
    const newDeleteAt = now + postClearTtlMs;
    let released = 0;

    for (const job of this.localQueue.values()) {
      if (
        job.chatId === chatId &&
        job.status === "pending" &&
        (job.category === "active_warning" || job.holdUntilClear)
      ) {
        job.holdUntilClear = false;
        job.deleteAt = newDeleteAt;
        released++;
      }
    }
    if (released > 0) {
      this.persistLocalStore();
    }

    if (await this.ensurePostgres()) {
      try {
        const res = await query(
          `UPDATE bot_message_deletion_queue
           SET hold_until_clear = false,
               delete_at = $2
           WHERE chat_id = $1
             AND status = 'pending'
             AND (category = 'active_warning' OR hold_until_clear = true)`,
          [chatId, newDeleteAt]
        );
        released = Math.max(released, res.rowCount ?? 0);
      } catch (err) {
        log.warn({ err: err instanceof Error ? err.message : String(err) }, "Failed to release active warnings on all-clear");
      }
    }

    return released;
  }

  async replyAndSchedule(
    ctx: any,
    text: string,
    extra?: any,
    ttlOrOptions: number | ScheduleDeletionOptions = SIX_HOURS_MS
  ): Promise<any> {
    const sent = await ctx.reply(text, extra);
    if (sent?.message_id && ctx.chat?.id) {
      await this.scheduleDeletion(ctx.chat.id, sent.message_id, ttlOrOptions);
    }
    return sent;
  }

  async sendMessageAndSchedule(
    telegramOrBot: any,
    chatId: number,
    text: string,
    extra?: any,
    ttlOrOptions: number | ScheduleDeletionOptions = SIX_HOURS_MS
  ): Promise<any> {
    const tg = telegramOrBot.telegram ?? telegramOrBot;
    const sent = await tg.sendMessage(chatId, text, extra);
    if (sent?.message_id) {
      await this.scheduleDeletion(chatId, sent.message_id, ttlOrOptions);
    }
    return sent;
  }

  async processPendingDeletions(
    botOrTelegram?: any,
    now = Date.now()
  ): Promise<{ deleted: number; errors: number }> {
    if (this.isProcessing || now < this.nextSweepNotBefore) return { deleted: 0, errors: 0 };
    this.isProcessing = true;

    let deletedCount = 0;
    let errorCount = 0;
    const safetyCutoff = now - RETENTION_POLICY.BOT_ACTIVE_WARNING_SAFETY_TTL_MS;
    const leaseUntil = now + DELETION_LEASE_MS;

    try {
      const jobsToProcess: DeletionJob[] = [];
      const pgReady = await this.ensurePostgres();

      if (pgReady) {
        try {
          // Atomically claim rows with a 60s lease in a single UPDATE so concurrent Render/Vercel sweeps never double-delete.
          const res = await query(
            `WITH claimed AS (
               SELECT chat_id, message_id
               FROM bot_message_deletion_queue
               WHERE status = 'pending'
                 AND (locked_until IS NULL OR locked_until < $3)
                 AND (
                   (COALESCE(hold_until_clear, false) = false AND delete_at <= $1)
                   OR (created_at <= $2 AND COALESCE(category, 'standard') <> 'main_menu')
                 )
               ORDER BY delete_at ASC
               LIMIT 50
               FOR UPDATE SKIP LOCKED
             )
             UPDATE bot_message_deletion_queue q
             SET locked_until = $4
             FROM claimed
             WHERE q.chat_id = claimed.chat_id AND q.message_id = claimed.message_id
             RETURNING q.chat_id as "chatId", q.message_id as "messageId", q.delete_at as "deleteAt",
                       q.created_at as "createdAt", q.retry_count as "retryCount",
                       q.category, q.dedup_key as "dedupKey", q.hold_until_clear as "holdUntilClear"`,
            [now, safetyCutoff, now, leaseUntil]
          );
          for (const row of res.rows) {
            jobsToProcess.push({
              chatId: Number(row.chatId),
              messageId: Number(row.messageId),
              deleteAt: Number(row.deleteAt),
              createdAt: Number(row.createdAt || 0),
              retryCount: Number(row.retryCount || 0),
              status: "pending",
              category: (row.category as BotMessageCategory) || "standard",
              dedupKey: row.dedupKey || undefined,
              holdUntilClear: Boolean(row.holdUntilClear)
            });
          }
        } catch (err) {
          log.warn("Postgres query failed during deletion sweep");
        }
      }

      if (jobsToProcess.length === 0 && (!pgReady || !getPool())) {
        for (const job of this.localQueue.values()) {
          if (job.status !== "pending") continue;
          const isHeld = Boolean(job.holdUntilClear) && job.createdAt > safetyCutoff;
          if (!isHeld && job.deleteAt <= now) {
            jobsToProcess.push(job);
            if (jobsToProcess.length >= 50) break;
          }
        }
      }

      for (let i = 0; i < jobsToProcess.length; i++) {
        const job = jobsToProcess[i];
        const key = `${job.chatId}:${job.messageId}`;
        let success = false;
        let retryAfterMs: number | null = null;

        try {
          if (botOrTelegram) {
            const tg = botOrTelegram.telegram ?? botOrTelegram;
            await tg.deleteMessage(job.chatId, job.messageId);
            success = true;
          } else {
            const token = getBotTokenFromEnv();
            if (token) {
              const res = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  chat_id: job.chatId,
                  message_id: job.messageId
                }),
                signal: AbortSignal.timeout(4000)
              });
              if (!res.ok) {
                const data = (await res.json().catch(() => ({}))) as {
                  description?: string;
                  parameters?: { retry_after?: number };
                };
                const desc = data.description || `HTTP ${res.status}`;
                if (res.status === 429) {
                  retryAfterMs = Math.max(1_000, Math.min(60_000, Number(data.parameters?.retry_after || 5) * 1000));
                  throw new Error(desc);
                }
                throw new Error(desc);
              } else {
                const data = await res.json() as { ok?: boolean; result?: boolean; description?: string };
                if (data.ok !== true || data.result !== true) throw new Error(data.description || "Telegram deletion not confirmed");
                success = true;
              }
            } else {
              throw new Error("Telegram bot token unavailable");
            }
          }
        } catch (err: any) {
          const errMsg = err?.message || String(err);
          const tgRetryAfter = err?.response?.parameters?.retry_after;
          if (typeof tgRetryAfter === "number" && tgRetryAfter > 0) {
            retryAfterMs = Math.max(1_000, Math.min(60_000, tgRetryAfter * 1000));
          }
          if (isAlreadyAbsentTelegramError(errMsg)) {
            success = true;
          } else if (isPermanentChatBlockedError(errMsg)) {
            errorCount++;
            job.status = "failed";
            job.lastError = "chat_blocked_auto_disabled";
            await this.deactivateBlockedChat(job.chatId);
          } else if (isNonRetryableTelegramError(errMsg)) {
            errorCount++;
            job.status = "failed";
            job.lastError = "telegram_deletion_not_permitted";
          } else if (retryAfterMs !== null) {
            // Respect Telegram API 429 retry_after cleanly WITHOUT consuming a failure retry slot
            errorCount++;
            job.lastError = "telegram_rate_limited";
            job.deleteAt = now + retryAfterMs;
            this.nextSweepNotBefore = now + retryAfterMs;
          } else {
            errorCount++;
            job.retryCount = (job.retryCount || 0) + 1;
            job.lastError = "telegram_deletion_unconfirmed";

            if (job.retryCount >= RETENTION_POLICY.BOT_MAX_RETRY_COUNT) {
              job.status = "failed";
            } else {
              job.deleteAt = now + 1000 * Math.pow(2, job.retryCount);
            }
          }
        }

        if (success) {
          deletedCount++;
          this.localQueue.delete(key);

          if (pgReady && getPool()) {
            try {
              await query(
                `UPDATE bot_message_deletion_queue
                 SET status = 'completed', deleted_at = $3, locked_until = NULL, last_error = NULL
                 WHERE chat_id = $1 AND message_id = $2`,
                [job.chatId, job.messageId, now]
              );
            } catch {}
          }
        } else if (pgReady && getPool()) {
          try {
            await query(
              `UPDATE bot_message_deletion_queue
               SET retry_count = $1, delete_at = $2, status = $3, locked_until = NULL, last_error = $4
               WHERE chat_id = $5 AND message_id = $6`,
              [job.retryCount, job.deleteAt, job.status, job.lastError, job.chatId, job.messageId]
            );
          } catch {}
        }

        // Stop hitting Telegram immediately on HTTP 429 rate-limit until retryAfterMs elapses,
        // and immediately release leases on remaining claimed jobs in this batch so they retry promptly.
        if (retryAfterMs !== null) {
          if (pgReady && getPool() && i + 1 < jobsToProcess.length) {
            const remaining = jobsToProcess.slice(i + 1);
            const remainingChatIds = remaining.map((j) => j.chatId);
            const remainingMsgIds = remaining.map((j) => j.messageId);
            try {
              await query(
                `UPDATE bot_message_deletion_queue AS q
                 SET locked_until = NULL
                 FROM unnest($1::bigint[], $2::bigint[]) AS r(chat_id, message_id)
                 WHERE q.chat_id = r.chat_id AND q.message_id = r.message_id`,
                [remainingChatIds, remainingMsgIds]
              );
            } catch {}
          }
          break;
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 40));
      }

      // Prune completed/failed items from local memory map
      for (const [k, job] of this.localQueue.entries()) {
        if (job.status !== "pending") {
          this.localQueue.delete(k);
        }
      }
      this.persistLocalStore();
      this.lastSweepAt = now;
      this.totalDeleted += deletedCount;
      this.totalErrors += errorCount;
    } finally {
      this.isProcessing = false;
    }

    return { deleted: deletedCount, errors: errorCount };
  }

  async markCompleted(chatId: number, messageId: number): Promise<void> {
    const key = `${chatId}:${messageId}`;
    this.localQueue.delete(key);
    this.persistLocalStore();

    if (await this.ensurePostgres()) {
      try {
        await query(
          `UPDATE bot_message_deletion_queue
           SET status = 'completed', deleted_at = $3, locked_until = NULL, last_error = NULL
           WHERE chat_id = $1 AND message_id = $2`,
          [chatId, messageId, Date.now()]
        );
      } catch {}
    }
  }

  async purgeChatMessages(chatId: number, botOrTelegram?: any, includeMainMenu = false): Promise<number> {
    const tg = botOrTelegram?.telegram ?? botOrTelegram;
    let purged = 0;
    const messageIds: number[] = [];

    if (await this.ensurePostgres()) {
      try {
        const res = await query(
          `SELECT message_id as "messageId", category
           FROM bot_message_deletion_queue
           WHERE chat_id = $1 AND status = 'pending'`,
          [chatId]
        );
        for (const row of res.rows) {
          if (!includeMainMenu && row.category === "main_menu") continue;
          messageIds.push(Number(row.messageId));
        }
      } catch {}
    }

    for (const job of this.localQueue.values()) {
      if (job.chatId === chatId && job.status === "pending") {
        if (!includeMainMenu && job.category === "main_menu") continue;
        if (!messageIds.includes(job.messageId)) {
          messageIds.push(job.messageId);
        }
      }
    }

    const token = getBotTokenFromEnv();
    for (const msgId of messageIds) {
      try {
        if (tg) {
          await tg.deleteMessage(chatId, msgId);
        } else if (token) {
          const response = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, message_id: msgId }),
            signal: AbortSignal.timeout(4000)
          });
          const result = await response.json().catch(() => ({})) as {
            ok?: boolean;
            result?: boolean;
            description?: string;
            parameters?: { retry_after?: number };
          };
          if (response.status === 429) {
            const retrySec = Math.max(1, Math.min(60, Number(result.parameters?.retry_after || 5)));
            this.nextSweepNotBefore = Date.now() + retrySec * 1000;
            break;
          }
          if (!response.ok || result.ok !== true || result.result !== true) {
            throw new Error(result.description || "Telegram deletion not confirmed");
          }
        } else {
          throw new Error("Telegram bot token unavailable");
        }
        await this.markCompleted(chatId, msgId);
        purged++;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 40));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isAlreadyAbsentTelegramError(message)) {
          await this.markCompleted(chatId, msgId);
        } else if (/too many requests|429/i.test(message)) {
          this.nextSweepNotBefore = Date.now() + 5_000;
          break;
        } else {
          // Preserve the pending record for the regular deletion worker. Do not log personal identifiers or raw API errors.
          log.warn("Chat message deletion not confirmed");
        }
      }
    }

    return purged;
  }

  /**
   * Automatically disables future deliveries and purges pending deletion jobs
   * when a chat blocks the bot (HTTP 403 / bot was blocked / deactivated),
   * preventing repeated failed sends that can trigger Telegram anti-spam bans.
   */
  async deactivateBlockedChat(chatId: number): Promise<void> {
    if (!Number.isFinite(chatId)) return;
    const now = Date.now();
    let changedLocal = false;
    for (const [key, job] of this.localQueue.entries()) {
      if (job.chatId === chatId && job.status === "pending") {
        job.status = "failed";
        job.deletedAt = undefined;
        job.lastError = "chat_blocked_auto_disabled";
        this.localQueue.set(key, job);
        changedLocal = true;
      }
    }
    if (changedLocal) {
      this.persistLocalStore();
    }

    if (await this.ensurePostgres()) {
      try {
        await query(
          `UPDATE user_preferences SET enabled = FALSE, updated_at = $2 WHERE chat_id = $1 AND enabled = TRUE`,
          [chatId, now]
        );
        await query(
          `UPDATE bot_message_deletion_queue SET status = 'failed', deleted_at = NULL, locked_until = NULL, last_error = 'chat_blocked_auto_disabled' WHERE chat_id = $1 AND status = 'pending'`,
          [chatId, now]
        );
      } catch {
        log.warn("Failed to deactivate blocked chat in Postgres");
      }
    }
  }

  getQueueSize(): number {
    let pending = 0;
    for (const job of this.localQueue.values()) {
      if (job.status === "pending") pending++;
    }
    return pending;
  }

  getJob(chatId: number, messageId: number): DeletionJob | undefined {
    return this.localQueue.get(`${chatId}:${messageId}`);
  }

  getQueueDiagnostics(): {
    pendingLocal: number;
    postgresAvailable: boolean;
    lastSweepAt: number | null;
    totalDeleted: number;
    totalErrors: number;
  } {
    return {
      pendingLocal: this.getQueueSize(),
      postgresAvailable: this.isPostgresAvailable,
      lastSweepAt: this.lastSweepAt,
      totalDeleted: this.totalDeleted,
      totalErrors: this.totalErrors
    };
  }
}

export const messageDeletionService = new MessageDeletionService();

export interface SendBotMessageOptions {
  parse_mode?: "Markdown" | "HTML";
  reply_markup?: any;
  ttlMs?: number;
  category?: BotMessageCategory;
  dedupKey?: string;
  holdUntilClear?: boolean;
  forceNewMessage?: boolean;
  pin?: boolean;
}

/**
 * Universal Telegram bot message dispatcher with centralized lifecycle policy:
 * - If `dedupKey` matches an active pending message in `chatId`, edits the existing message
 *   in-place (`editMessageText`) instead of creating duplicate notification spam.
 * - Schedules lifecycle retention according to `RETENTION_POLICY` (`standard` 30m,
 *   `active_warning` held until official all-clear + 30m post-clear, `ephemeral` 30m, `main_menu` 30m).
 */
export async function sendBotMessage(
  chatId: number | string,
  text: string,
  options?: SendBotMessageOptions
): Promise<{ ok: boolean; messageId?: number; updatedInPlace?: boolean; blocked?: boolean; error?: string }> {
  const token = getBotTokenFromEnv();
  if (!token) {
    return { ok: false, error: "BOT_TOKEN not configured" };
  }

  const numericChatId = Number(chatId);
  const category: BotMessageCategory = options?.category ?? "standard";
  const dedupKey = options?.dedupKey;
  const holdUntilClear = options?.holdUntilClear ?? category === "active_warning";
  const forceNewMessage = Boolean(options?.forceNewMessage);

  const postTelegramWith429Retry = async (
    method: "editMessageText" | "sendMessage",
    bodyObj: Record<string, any>
  ): Promise<{ res: Response; data: any }> => {
    await paceTelegramOutboundSend(numericChatId);
    let res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
      signal: AbortSignal.timeout(6000)
    });
    let data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: any;
      description?: string;
      parameters?: { retry_after?: number };
    };
    if (res.status === 429) {
      const retryAfterSec = Math.min(
        Math.max(1, Number(data?.parameters?.retry_after || 2)),
        30
      );
      await new Promise((resolve) => setTimeout(resolve, Math.round(retryAfterSec * 1000)));
      await paceTelegramOutboundSend(numericChatId);
      res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyObj),
        signal: AbortSignal.timeout(6000)
      });
      data = (await res.json().catch(() => ({}))) as any;
    }
    return { res, data };
  };

  try {
    let supersededMessageIds: number[] = [];
    // 1. In-place deduplicated update if an active message with the same dedupKey exists (unless forceNewMessage is true, e.g. /start)
    if (dedupKey && Number.isFinite(numericChatId)) {
      const existingMsgIds = await messageDeletionService.findAllPendingByDedupKey(numericChatId, dedupKey);
      const existingMsgId = existingMsgIds[0] ?? null;
      if (existingMsgId) {
        if (forceNewMessage) {
          supersededMessageIds = existingMsgIds;
        } else {
          const editPayload: Record<string, any> = {
            chat_id: chatId,
            message_id: existingMsgId,
            text,
            parse_mode: options?.parse_mode ?? "Markdown"
          };
          if (options?.reply_markup) {
            editPayload.reply_markup = options.reply_markup;
          }
          let { res: editRes, data: editData } = await postTelegramWith429Retry(
            "editMessageText",
            editPayload
          );
          if (!editRes.ok && editData?.description?.toLowerCase().includes("can't parse entities")) {
            delete editPayload.parse_mode;
            ({ res: editRes, data: editData } = await postTelegramWith429Retry("editMessageText", editPayload));
          }

          if (editRes.ok && editData.ok) {
            await messageDeletionService.scheduleDeletion(numericChatId, existingMsgId, {
              ttlMs: options?.ttlMs,
              category,
              dedupKey,
              holdUntilClear
            });
            return { ok: true, messageId: existingMsgId, updatedInPlace: true };
          }
          const editErr = String(editData?.description || "");
          if (editErr.toLowerCase().includes("message is not modified")) {
            await messageDeletionService.scheduleDeletion(numericChatId, existingMsgId, {
              ttlMs: options?.ttlMs,
              category,
              dedupKey,
              holdUntilClear
            });
            return { ok: true, messageId: existingMsgId, updatedInPlace: true };
          }
          if (editRes.status === 403 || isPermanentChatBlockedError(editErr)) {
            await messageDeletionService.deactivateBlockedChat(numericChatId);
            return { ok: false, blocked: true, error: editErr || `HTTP ${editRes.status}` };
          }
          // Only retire the tracked message and send a replacement if Telegram confirms it no longer exists;
          // on transient errors (429/5xx/timeout) abort without duplicating messages into the user's chat.
          if (isAlreadyAbsentTelegramError(editErr)) {
            await messageDeletionService.markCompleted(numericChatId, existingMsgId);
          } else {
            return { ok: false, error: editErr || `HTTP ${editRes.status}` };
          }
        }
      }
    }

    // 2. Send new message
    const payload: Record<string, any> = {
      chat_id: chatId,
      text,
      parse_mode: options?.parse_mode ?? "Markdown"
    };
    if (options?.reply_markup) {
      payload.reply_markup = options.reply_markup;
    }

    let { res, data } = await postTelegramWith429Retry("sendMessage", payload);

    if (!res.ok && data?.description?.toLowerCase().includes("can't parse entities")) {
      delete payload.parse_mode;
      ({ res, data } = await postTelegramWith429Retry("sendMessage", payload));
    }

    if (!res.ok || !data?.ok || !data?.result?.message_id) {
      const errText = data?.description || `HTTP ${res.status}`;
      if (res.status === 403 || isPermanentChatBlockedError(errText)) {
        await messageDeletionService.deactivateBlockedChat(numericChatId);
        log.warn({ error: errText }, "Telegram chat blocked/unavailable; auto-disabled");
        return { ok: false, blocked: true, error: errText };
      }
      log.warn({ error: errText }, "Telegram sendMessage API error");
      return { ok: false, error: errText };
    }

    const messageId = data.result.message_id;
    await messageDeletionService.scheduleDeletion(numericChatId, messageId, {
      ttlMs: options?.ttlMs,
      category,
      dedupKey,
      holdUntilClear
    });
    const toDelete = supersededMessageIds.filter((id) => id !== messageId);
    if (toDelete.length > 0) {
      await Promise.allSettled(
        toDelete.map(async (oldMsgId) => {
          try {
            const delRes = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ chat_id: chatId, message_id: oldMsgId }),
              signal: AbortSignal.timeout(4000)
            });
            const delData = (await delRes.json().catch(() => ({}))) as {
              ok?: boolean;
              result?: boolean;
              description?: string;
            };
            const desc = String(delData?.description || "");
            if (delRes.ok && delData?.ok === true && delData?.result === true) {
              await messageDeletionService.markCompleted(numericChatId, oldMsgId);
            } else if (isAlreadyAbsentTelegramError(desc)) {
              await messageDeletionService.markCompleted(numericChatId, oldMsgId);
            } else if (isNonRetryableTelegramError(desc)) {
              // Message older than 48h cannot be deleted by bot; retire tracking so it doesn't loop forever
              await messageDeletionService.markCompleted(numericChatId, oldMsgId);
            }
          } catch {
            // Keep pending in queue so cleanup sweep retries later
          }
        })
      );
    }
    if (options?.pin) {
      await fetch(`https://api.telegram.org/bot${token}/pinChatMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageId,
          disable_notification: true
        }),
        signal: AbortSignal.timeout(4000)
      }).catch(() => {});
    }
    return { ok: true, messageId, updatedInPlace: false };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    log.warn({ error: errMsg }, "Telegram sendBotMessage exception");
    return { ok: false, error: errMsg };
  }
}
