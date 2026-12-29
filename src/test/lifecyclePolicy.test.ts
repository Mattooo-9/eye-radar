import { existsSync, mkdirSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  EPHEMERAL_TTL_MS,
  MessageDeletionService,
  messageDeletionService,
  SIX_HOURS_MS,
  THIRTY_MINUTES_MS,
  sendBotMessage
} from "../server/bot/messageDeletionService.js";
import { LifecycleCleanupService, RETENTION_POLICY } from "../server/core/lifecyclePolicy.js";

describe("Unified Information Lifecycle & Self-Cleaning Policy", () => {
  it("enforces centralized retention constants across bot, map, and database", () => {
    expect(THIRTY_MINUTES_MS).toBe(30 * 60 * 1000);
    expect(SIX_HOURS_MS).toBe(6 * 60 * 60 * 1000);
    expect(EPHEMERAL_TTL_MS).toBe(6 * 60 * 60 * 1000);
    expect(RETENTION_POLICY.BOT_STANDARD_NOTIFICATION_TTL_MS).toBe(6 * 60 * 60 * 1000);
    expect(RETENTION_POLICY.BOT_MAIN_MENU_TTL_MS).toBe(6 * 60 * 60 * 1000);
    expect(RETENTION_POLICY.BOT_POST_ALL_CLEAR_TTL_MS).toBe(30 * 60 * 1000);
    expect(RETENTION_POLICY.BOT_EPHEMERAL_REPLY_TTL_MS).toBe(6 * 60 * 60 * 1000);
    expect(RETENTION_POLICY.DB_TEMP_RECORDS_RETENTION_MS).toBe(24 * 60 * 60 * 1000);
    expect(RETENTION_POLICY.DB_DIAGNOSTIC_LOGS_RETENTION_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(RETENTION_POLICY.DB_OFFICIAL_ALERT_HISTORY_RETENTION_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });

  it("holds active civil warnings until official all-clear, then deletes them 30 minutes after all-clear", async () => {
    const testPath = resolve(process.cwd(), "data", `test_lc_warn_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);
    const chatId = 505001;
    const warningMsgId = 9001;
    const t0 = 1_795_520_000_000;

    await service.scheduleDeletion(
      chatId,
      warningMsgId,
      {
        category: "active_warning",
        dedupKey: "oblast_alert:київська",
        holdUntilClear: true,
        ttlMs: 1000 // even if nominal ttl is short, holdUntilClear keeps it active during the alarm
      },
      t0
    );

    const deletedIds: number[] = [];
    const mockTg = {
      deleteMessage: async (_cId: number, mId: number) => {
        deletedIds.push(mId);
      }
    };

    // 1. Two hours into an ongoing air-raid alert: active warning MUST NOT be deleted prematurely
    await service.processPendingDeletions(mockTg, t0 + 2 * 60 * 60 * 1000);
    expect(deletedIds).toHaveLength(0);
    expect(service.getQueueSize()).toBe(1);

    // 2. Official all-clear arrives at t0 + 2h -> schedules deletion in 30 minutes
    const tClear = t0 + 2 * 60 * 60 * 1000;
    const released = await service.releaseActiveWarningsOnAllClear(chatId, THIRTY_MINUTES_MS, tClear);
    expect(released).toBe(1);

    // 3. 15 minutes after all-clear: still visible (within 30-min post-clear window)
    await service.processPendingDeletions(mockTg, tClear + 15 * 60 * 1000);
    expect(deletedIds).toHaveLength(0);

    // 4. 31 minutes after all-clear: automatically deleted!
    const res = await service.processPendingDeletions(mockTg, tClear + 31 * 60 * 1000);
    expect(res.deleted).toBe(1);
    expect(deletedIds).toEqual([warningMsgId]);
    expect(service.getQueueSize()).toBe(0);

    if (existsSync(testPath)) unlinkSync(testPath);
  });

  it("keeps active main_menu briefly and auto-deletes it after 30 minutes", async () => {
    const testPath = resolve(process.cwd(), "data", `test_lc_menu_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);
    const chatId = 505002;
    const menuMsgId = 100;
    const ephemeralMsgId = 101;
    const t0 = 1_795_520_000_000;

    await service.scheduleDeletion(
      chatId,
      menuMsgId,
      { category: "main_menu", dedupKey: "main_menu" },
      t0
    );
    await service.scheduleDeletion(
      chatId,
      ephemeralMsgId,
      { category: "ephemeral", ttlMs: 15 * 60 * 1000 },
      t0
    );

    const deletedIds: number[] = [];
    const mockTg = {
      deleteMessage: async (_cId: number, mId: number) => {
        deletedIds.push(mId);
      }
    };

    // After 20 minutes: shorter ephemeral reply is deleted, active main_menu still remains until 6h
    await service.processPendingDeletions(mockTg, t0 + 20 * 60 * 1000);
    expect(deletedIds).toEqual([ephemeralMsgId]);
    expect(await service.findPendingByDedupKey(chatId, "main_menu")).toBe(menuMsgId);

    // Explicit non-forced /clean keeps active main_menu while within its 6h window
    await service.purgeChatMessages(chatId, mockTg, false);
    expect(await service.findPendingByDedupKey(chatId, "main_menu")).toBe(menuMsgId);

    // After 3 hours (< 6h TTL): main_menu still remains active
    await service.processPendingDeletions(mockTg, t0 + 3 * 60 * 60 * 1000);
    expect(deletedIds).toEqual([ephemeralMsgId]);

    // After 6 hours + 1 minute (> 6h TTL): main_menu auto-deletes cleanly
    await service.processPendingDeletions(mockTg, t0 + (6 * 60 + 1) * 60 * 1000);
    expect(deletedIds).toEqual([ephemeralMsgId, menuMsgId]);
    expect(await service.findPendingByDedupKey(chatId, "main_menu")).toBeNull();

    if (existsSync(testPath)) unlinkSync(testPath);
  });

  it("updates repeated notifications in-place via editMessageText when dedupKey matches", async () => {
    const origFetch = globalThis.fetch;
    const origToken = process.env.BOT_TOKEN;
    process.env.BOT_TOKEN = "123456:TEST_TOKEN_FOR_UNIT_TEST";

    const calls: Array<{ url: string; body: any }> = [];
    globalThis.fetch = vi.fn(async (url: any, init: any) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      calls.push({ url: String(url), body });
      if (String(url).includes("/sendMessage")) {
        return new Response(JSON.stringify({ ok: true, result: { message_id: 777 } }), { status: 200 });
      }
      if (String(url).includes("/editMessageText")) {
        return new Response(JSON.stringify({ ok: true, result: { message_id: 777 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    const uniqueDedupKey = `track:osint-uav-${Date.now()}`;
    try {
      const first = await sendBotMessage(90901, "БпЛА ~25 км", {
        category: "active_warning",
        dedupKey: uniqueDedupKey
      });
      expect(first.ok).toBe(true);
      expect(first.messageId).toBe(777);
      expect(first.updatedInPlace).toBe(false);

      const second = await sendBotMessage(90901, "БпЛА ~12 км (оновлено)", {
        category: "active_warning",
        dedupKey: uniqueDedupKey
      });
      expect(second.ok).toBe(true);
      expect(second.messageId).toBe(777);
      expect(second.updatedInPlace).toBe(true);
      expect(calls.some((c) => c.url.includes("/editMessageText"))).toBe(true);
    } finally {
      await messageDeletionService.markCompleted(90901, 777);
      globalThis.fetch = origFetch;
      if (origToken === undefined) delete process.env.BOT_TOKEN;
      else process.env.BOT_TOKEN = origToken;
    }
  });

  it("handles Telegram 429 retry_after and 48h 'message can't be deleted' without infinite loops", async () => {
    const testPath = resolve(process.cwd(), "data", `test_lc_429_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);
    const t0 = 1_795_520_000_000;

    await service.scheduleDeletion(6001, 201, 1000, t0);
    await service.scheduleDeletion(6001, 202, 1000, t0);
    await service.scheduleDeletion(6001, 203, 1000, t0);

    let calls202 = 0;
    const mockTg = {
      deleteMessage: async (_cId: number, mId: number) => {
        if (mId === 201) {
          const err: any = new Error("Too Many Requests: retry after 45");
          err.response = { parameters: { retry_after: 45 } };
          throw err;
        }
        if (mId === 202) {
          calls202 += 1;
          throw new Error("Bad Request: message can't be deleted");
        }
        throw new Error("Bad Request: message to delete not found");
      }
    };

    // Queue 203 & 202 before 201 so the sweep verifies 48h terminal handling AND 429 loop break without hammering further items
    const testPath2 = resolve(process.cwd(), "data", `test_lc_429_b_${Date.now()}.json`);
    const service2 = new MessageDeletionService(testPath2);
    try {
      await service2.scheduleDeletion(6001, 203, 1000, t0);
      await service2.scheduleDeletion(6001, 202, 1000, t0);
      await service2.scheduleDeletion(6001, 201, 1000, t0);

      const res = await service2.processPendingDeletions(mockTg, t0 + 5_000);
      // 203 is confirmed absent (deleted=1); 202 fails terminally without claiming deletion; 201 hits 429, breaks loop, reschedules +45s
      expect(res.deleted).toBe(1);
      expect(res.errors).toBe(2);
      const job201 = service2.getJob(6001, 201);
      expect(job201?.deleteAt).toBe(t0 + 5_000 + 45_000);
      expect(service2.getJob(6001, 202)).toBeUndefined();

      // Second sweep confirms 202 is never retried in an infinite loop
      await service2.processPendingDeletions(mockTg, t0 + 10_000);
      expect(calls202).toBe(1);

      // Separate queue confirms a leading 429 halts the sweep immediately (Telegram anti-ban)
      let tailCalled = false;
      const mockTg429 = {
        deleteMessage: async (_cId: number, mId: number) => {
          if (mId === 201) {
            const err: any = new Error("Too Many Requests: retry after 45");
            err.response = { parameters: { retry_after: 45 } };
            throw err;
          }
          tailCalled = true;
        }
      };
      const res429 = await service.processPendingDeletions(mockTg429, t0 + 5_000);
      expect(res429.deleted).toBe(0);
      expect(tailCalled).toBe(false);
      expect(service.getJob(6001, 201)?.deleteAt).toBe(t0 + 5_000 + 45_000);
    } finally {
      if (existsSync(testPath)) unlinkSync(testPath);
      if (existsSync(testPath2)) unlinkSync(testPath2);
    }
  });

  it("records anonymized official alert history and cleans orphaned .tmp files", async () => {
    const cleanup = new LifecycleCleanupService();
    const now = Date.now();

    await cleanup.recordOfficialAlertTransition({
      oblast: "Київська область",
      eventType: "alert_start",
      source: "ubilling.net.ua/aerialalerts",
      recordedAt: now - 10_000
    });
    await cleanup.recordOfficialAlertTransition({
      oblast: "Київська область",
      eventType: "alert_clear",
      source: "ubilling.net.ua/aerialalerts",
      recordedAt: now
    });

    const history = await cleanup.getOfficialAlertHistory(10);
    expect(history.length).toBeGreaterThanOrEqual(2);
    expect(history[0].eventType).toBe("alert_clear");
    expect(history[1].eventType).toBe("alert_start");

    // Create an old orphaned .tmp file in data/ and verify sweep removes it
    const dataDir = resolve(process.cwd(), "data");
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    const staleTmp = resolve(dataDir, `orphan_${now}.tmp`);
    writeFileSync(staleTmp, "stale", "utf8");
    const oldTime = new Date(now - RETENTION_POLICY.LOCAL_TMP_FILE_MAX_AGE_MS - 60_000);
    utimesSync(staleTmp, oldTime, oldTime);

    const stats = await cleanup.runCleanupSweep(now);
    expect(stats.cleanedTempFiles).toBeGreaterThanOrEqual(1);
    expect(existsSync(staleTmp)).toBe(false);
  });

  it("replaces and deletes ALL previous main_menu Start cards and pins only the newest one", async () => {
    const origFetch = globalThis.fetch;
    const origToken = process.env.BOT_TOKEN;
    process.env.BOT_TOKEN = "123456:TEST_TOKEN_FOR_PIN_TEST";
    const chatId = 707001;
    const calls: Array<{ method: string; body: any }> = [];

    try {
      // Seed two stale Start cards in the same chat
      await messageDeletionService.scheduleDeletion(chatId, 401, {
        category: "main_menu",
        dedupKey: "main_menu",
        ttlMs: 365 * 24 * 60 * 60 * 1000
      });
      await messageDeletionService.scheduleDeletion(chatId, 402, {
        category: "main_menu",
        dedupKey: "main_menu",
        ttlMs: 365 * 24 * 60 * 60 * 1000
      });

      globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        const method = u.split("/").pop() || "";
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        calls.push({ method, body });
        if (method === "sendMessage") {
          return new Response(JSON.stringify({ ok: true, result: { message_id: 403 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      }) as typeof fetch;

      const sent = await sendBotMessage(chatId, "START MENU", {
        category: "main_menu",
        dedupKey: "main_menu",
        ttlMs: 365 * 24 * 60 * 60 * 1000,
        forceNewMessage: true,
        pin: true
      });

      expect(sent.ok).toBe(true);
      expect(sent.messageId).toBe(403);

      const deletedIds = calls
        .filter((c) => c.method === "deleteMessage")
        .map((c) => c.body.message_id)
        .sort((a, b) => a - b);
      expect(deletedIds).toEqual([401, 402]);

      const pinCalls = calls.filter((c) => c.method === "pinChatMessage");
      expect(pinCalls).toHaveLength(1);
      expect(pinCalls[0].body).toMatchObject({
        chat_id: chatId,
        message_id: 403,
        disable_notification: true
      });

      // Only the newest pinned Start card remains tracked
      const remaining = await messageDeletionService.findAllPendingByDedupKey(chatId, "main_menu");
      expect(remaining).toEqual([403]);
      await messageDeletionService.markCompleted(chatId, 403);
    } finally {
      globalThis.fetch = origFetch;
      if (origToken === undefined) delete process.env.BOT_TOKEN;
      else process.env.BOT_TOKEN = origToken;
    }
  });
});
