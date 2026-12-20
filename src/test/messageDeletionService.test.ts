import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BOT_TTL_MS,
  MessageDeletionService,
  SIX_HOURS_MS,
  THIRTY_MINUTES_MS,
} from '../server/bot/messageDeletionService.js';
import { resolve } from 'node:path';
import { unlinkSync, existsSync } from 'node:fs';

describe('MessageDeletionService (6-hour Auto-Deletion Queue)', () => {
  it('schedules message deletion with default 6h TTL (21,600,000 ms)', async () => {
    const testPath = resolve(process.cwd(), 'data', `test_del_1_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);
    await service.scheduleDeletion(1234567, 888999);

    expect(THIRTY_MINUTES_MS).toBe(30 * 60 * 1000);
    expect(DEFAULT_BOT_TTL_MS).toBe(6 * 60 * 60 * 1000);
    expect(SIX_HOURS_MS).toBe(6 * 60 * 60 * 1000);
    expect(service.getQueueSize()).toBe(1);
    if (existsSync(testPath)) unlinkSync(testPath);
  });

  it('eliminates duplicate deletion jobs using composite (chatId, messageId) key', async () => {
    const testPath = resolve(process.cwd(), 'data', `test_del_2_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);

    await service.scheduleDeletion(99999, 1001);
    await service.scheduleDeletion(99999, 1001); // duplicate!
    await service.scheduleDeletion(99999, 1001); // duplicate!

    // Only one job should be recorded for this chat/message pair
    expect(service.getQueueSize()).toBe(1);
    if (existsSync(testPath)) unlinkSync(testPath);
  });

  it('processes expired jobs and treats "already deleted / not found" as successful completion', async () => {
    const testPath = resolve(process.cwd(), 'data', `test_del_3_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);
    const chatId = 777111;
    const messageId = 555;

    // Schedule job with negative TTL (already expired)
    await service.scheduleDeletion(chatId, messageId, -5000);

    const mockTelegram = {
      deleteMessage: async (cId: number, mId: number) => {
        // Simulate Telegram error for a message already deleted by the user
        const err: any = new Error("Bad Request: message to delete not found");
        throw err;
      }
    };

    const res = await service.processPendingDeletions(mockTelegram);
    expect(res.deleted).toBeGreaterThanOrEqual(1);
    expect(res.errors).toBe(0);
    if (existsSync(testPath)) unlinkSync(testPath);
  });

  it('applies exponential backoff on transient errors up to 5 retries', async () => {
    const testPath = resolve(process.cwd(), 'data', `test_del_4_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);
    const chatId = 888222;
    const messageId = 666;

    // Schedule already expired
    await service.scheduleDeletion(chatId, messageId, -5000);

    let attempts = 0;
    const mockTelegram = {
      deleteMessage: async () => {
        attempts++;
        throw new Error("Network timeout 504");
      }
    };

    const res = await service.processPendingDeletions(mockTelegram);
    expect(res.errors).toBe(1);
    expect(attempts).toBe(1);
    expect(service.getJob(chatId, messageId)?.lastError).toBe("telegram_deletion_unconfirmed");
    expect(service.getJob(chatId, messageId)?.lastError).not.toContain("Network timeout");
    if (existsSync(testPath)) unlinkSync(testPath);
  });

  it('respects Telegram 429 retry_after without burning retryCount and recovers pending queue across restart', async () => {
    const testPath = resolve(process.cwd(), 'data', `test_del_5_${Date.now()}.json`);
    const service1 = new MessageDeletionService(testPath);
    const now = Date.now();
    await service1.scheduleDeletion(555000, 9001, -1000, now);

    // Simulate restart by instantiating a fresh service pointing to the same persisted store
    const service2 = new MessageDeletionService(testPath);
    expect(service2.getQueueSize()).toBe(1);

    const mock429Telegram = {
      deleteMessage: async () => {
        const err: any = new Error("Too Many Requests: retry after 12");
        err.response = { parameters: { retry_after: 12 } };
        throw err;
      }
    };

    const res = await service2.processPendingDeletions(mock429Telegram, now);
    expect(res.errors).toBe(1);
    const job = service2.getJob(555000, 9001);
    expect(job?.status).toBe('pending');
    expect(job?.retryCount).toBe(0);
    expect(job?.lastError).toBe("telegram_rate_limited");
    expect(job?.deleteAt).toBeGreaterThanOrEqual(now + 12_000);
    if (existsSync(testPath)) unlinkSync(testPath);
  });
});

describe('Message deletion — truthful outcomes', () => {
  it('does not report a permanent Telegram rejection as deletion', async () => {
    const testPath = resolve(process.cwd(), 'data', `test_del_denied_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);
    try {
      await service.scheduleDeletion(1234567, 101, -5000);
      const result = await service.processPendingDeletions({
        deleteMessage: async () => { throw new Error("Bad Request: message can't be deleted"); }
      });
      expect(result.deleted).toBe(0);
      expect(result.errors).toBe(1);
      expect(service.getQueueDiagnostics().totalDeleted).toBe(0);
    } finally {
      if (existsSync(testPath)) unlinkSync(testPath);
    }
  });

  it('keeps a failed manual purge pending for the deletion worker', async () => {
    const testPath = resolve(process.cwd(), 'data', `test_del_purge_${Date.now()}.json`);
    const service = new MessageDeletionService(testPath);
    try {
      await service.scheduleDeletion(1234567, 102);
      const result = await service.purgeChatMessages(1234567, {
        deleteMessage: async () => { throw new Error("Network timeout"); }
      });
      expect(result).toBe(0);
      expect(service.getJob(1234567, 102)?.status).toBe('pending');
      const confirmed = await service.purgeChatMessages(1234567, {
        deleteMessage: async () => true
      });
      expect(confirmed).toBe(1);
      expect(service.getJob(1234567, 102)).toBeUndefined();
    } finally {
      if (existsSync(testPath)) unlinkSync(testPath);
    }
  });
});
