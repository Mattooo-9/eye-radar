// src/client/lib/safeStorage.ts
// Safe localStorage wrapper preventing SecurityError / QuotaExceededError crashes
// in restricted Telegram WebViews, private browsing, or full storage quotas.

const memoryFallback = new Map<string, string>();

export function safeStorageGet(key: string): string | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // Fall back to in-memory store
  }
  return memoryFallback.get(key) ?? null;
}

export function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, value);
      memoryFallback.delete(key);
      return;
    }
  } catch {
    // Fall back to in-memory store
  }
  memoryFallback.set(key, value);
}

export function safeStorageRemove(key: string): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage removal errors
  }
  memoryFallback.delete(key);
}
