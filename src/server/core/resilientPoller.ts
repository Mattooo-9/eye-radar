// src/server/core/resilientPoller.ts
// Fault-isolated background source poller with:
// - Hard timeout guard (prevents stalled TCP sockets from locking inFlight forever)
// - Bounded jittered retries on transient errors
// - Per-source Circuit Breaker (CLOSED -> OPEN -> HALF_OPEN)
// - Fast initial recovery for long-interval sources that fail on cold boot with 0 successes

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface PollerCircuitDiagnostics {
  name: string;
  state: CircuitState;
  intervalMs: number;
  consecutiveFailures: number;
  totalSuccesses: number;
  totalFailures: number;
  totalRetries: number;
  lastRunAt: number;
  lastSuccessAt: number;
  nextRunAt: number;
  lastError: string | null;
}

export interface ResilientPollerOptions {
  name: string;
  intervalMs: number;
  initialDelayMs: number;
  hardTimeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  failureThreshold?: number;
  openCooldownMs?: number;
  maxOpenCooldownMs?: number;
  fastRecoveryDelayMs?: number;
  task: () => Promise<void>;
  onFailure?: (err: Error, attempt: number, circuitState: CircuitState) => void;
}

interface InternalPollerEntry {
  opts: Required<Omit<ResilientPollerOptions, "onFailure">> & {
    onFailure?: (err: Error, attempt: number, circuitState: CircuitState) => void;
  };
  state: CircuitState;
  inFlight: boolean;
  stopped: boolean;
  consecutiveFailures: number;
  openTrips: number;
  totalSuccesses: number;
  totalFailures: number;
  totalRetries: number;
  lastRunAt: number;
  lastSuccessAt: number;
  nextRunAt: number;
  lastError: string | null;
  timer: NodeJS.Timeout | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref();
  });
}

export class ResilientPollerManager {
  private readonly entries = new Map<string, InternalPollerEntry>();
  private watchdogTimer: NodeJS.Timeout | null = null;

  constructor() {
    // Autonomous self-healing watchdog: if any poller's inFlight lock ever stalls beyond hardTimeoutMs + 15s,
    // forcibly unlock and reschedule it without disturbing any other isolated poller.
    this.watchdogTimer = setInterval(() => {
      const now = Date.now();
      for (const entry of this.entries.values()) {
        if (entry.stopped) continue;
        const maxAllowedMs = entry.opts.hardTimeoutMs * (1 + entry.opts.maxRetries) + 20_000;
        if (entry.inFlight && entry.lastRunAt > 0 && now - entry.lastRunAt > maxAllowedMs) {
          entry.inFlight = false;
          entry.lastError = `Self-healed stalled poller after ${Math.round((now - entry.lastRunAt) / 1000)}s`;
          this.scheduleNext(entry, 1_500);
        }
      }
    }, 15_000);
    this.watchdogTimer.unref();
  }

  start(options: ResilientPollerOptions): void {
    // Stop existing poller with same name if re-registered
    this.stop(options.name);

    const entry: InternalPollerEntry = {
      opts: {
        name: options.name,
        intervalMs: options.intervalMs,
        initialDelayMs: options.initialDelayMs,
        hardTimeoutMs: options.hardTimeoutMs ?? 20_000,
        maxRetries: options.maxRetries ?? 2,
        retryBaseDelayMs: options.retryBaseDelayMs ?? 1_500,
        failureThreshold: options.failureThreshold ?? 3,
        openCooldownMs: options.openCooldownMs ?? 30_000,
        maxOpenCooldownMs: options.maxOpenCooldownMs ?? 180_000,
        fastRecoveryDelayMs: options.fastRecoveryDelayMs ?? Math.min(15_000, options.intervalMs),
        task: options.task,
        onFailure: options.onFailure
      },
      state: "CLOSED",
      inFlight: false,
      stopped: false,
      consecutiveFailures: 0,
      openTrips: 0,
      totalSuccesses: 0,
      totalFailures: 0,
      totalRetries: 0,
      lastRunAt: 0,
      lastSuccessAt: 0,
      nextRunAt: Date.now() + options.initialDelayMs,
      lastError: null,
      timer: null
    };

    this.entries.set(options.name, entry);
    this.scheduleNext(entry, options.initialDelayMs);
  }

  private scheduleNext(entry: InternalPollerEntry, delayMs: number): void {
    if (entry.stopped) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    const clamped = Math.max(250, Math.round(delayMs));
    entry.nextRunAt = Date.now() + clamped;
    entry.timer = setTimeout(() => {
      void this.executeCycle(entry);
    }, clamped);
    entry.timer.unref();
  }

  private async runWithTimeout(entry: InternalPollerEntry): Promise<void> {
    let timeoutHandle: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        entry.opts.task(),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(new Error(`Scanner ${entry.opts.name} timed out after ${entry.opts.hardTimeoutMs}ms`));
          }, entry.opts.hardTimeoutMs);
          timeoutHandle.unref();
        })
      ]);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  private async executeCycle(entry: InternalPollerEntry): Promise<void> {
    if (entry.stopped || entry.inFlight) return;
    entry.inFlight = true;
    entry.lastRunAt = Date.now();

    // Transition OPEN -> HALF_OPEN when cooldown elapsed
    if (entry.state === "OPEN") {
      entry.state = "HALF_OPEN";
    }

    const maxAttempts = entry.state === "HALF_OPEN" ? 1 : 1 + entry.opts.maxRetries;
    let succeeded = false;
    let lastErr: Error | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (entry.stopped) break;
      try {
        await this.runWithTimeout(entry);
        succeeded = true;
        break;
      } catch (rawErr) {
        lastErr = rawErr instanceof Error ? rawErr : new Error(String(rawErr));
        // Never spin-retry on explicit HTTP 429 rate-limit responses
        const isRateLimited = /429|ліміт запитів|rate.?limit/i.test(lastErr.message);
        if (attempt < maxAttempts && !isRateLimited) {
          entry.totalRetries += 1;
          const jitter = Math.round(Math.random() * 400);
          await sleep(entry.opts.retryBaseDelayMs * Math.pow(2, attempt - 1) + jitter);
        } else {
          break;
        }
      }
    }

    entry.inFlight = false;
    if (entry.stopped) return;

    if (succeeded) {
      entry.state = "CLOSED";
      entry.consecutiveFailures = 0;
      entry.openTrips = 0;
      entry.totalSuccesses += 1;
      entry.lastSuccessAt = Date.now();
      entry.lastError = null;
      this.scheduleNext(entry, entry.opts.intervalMs);
      return;
    }

    entry.consecutiveFailures += 1;
    entry.totalFailures += 1;
    entry.lastError = lastErr?.message || "Unknown scanner error";

    if (entry.consecutiveFailures >= entry.opts.failureThreshold || entry.state === "HALF_OPEN") {
      entry.state = "OPEN";
      entry.openTrips += 1;
      const cooldown = Math.min(
        entry.opts.maxOpenCooldownMs,
        entry.opts.openCooldownMs * Math.pow(1.6, Math.min(4, entry.openTrips - 1))
      );
      try {
        entry.opts.onFailure?.(lastErr ?? new Error(entry.lastError), entry.consecutiveFailures, entry.state);
      } catch {}
      this.scheduleNext(entry, cooldown);
      return;
    }

    try {
      entry.opts.onFailure?.(lastErr ?? new Error(entry.lastError), entry.consecutiveFailures, entry.state);
    } catch {}

    // Fast recovery if a long-interval source (e.g. DeepStateMap 10m) failed on boot before ever succeeding
    const nextDelay =
      entry.totalSuccesses === 0 && entry.opts.intervalMs > entry.opts.fastRecoveryDelayMs
        ? entry.opts.fastRecoveryDelayMs * entry.consecutiveFailures
        : entry.opts.intervalMs;
    this.scheduleNext(entry, nextDelay);
  }

  /**
   * Manually trigger an immediate probe (e.g., for testing or operator recovery).
   */
  async triggerNow(name: string): Promise<boolean> {
    const entry = this.entries.get(name);
    if (!entry || entry.stopped || entry.inFlight) return false;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    await this.executeCycle(entry);
    return true;
  }

  stop(name: string): void {
    const entry = this.entries.get(name);
    if (!entry) return;
    entry.stopped = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.entries.delete(name);
  }

  stopAll(): void {
    for (const name of Array.from(this.entries.keys())) {
      this.stop(name);
    }
  }

  getDiagnostics(): Record<string, PollerCircuitDiagnostics> {
    const out: Record<string, PollerCircuitDiagnostics> = {};
    for (const [name, e] of this.entries.entries()) {
      out[name] = {
        name,
        state: e.state,
        intervalMs: e.opts.intervalMs,
        consecutiveFailures: e.consecutiveFailures,
        totalSuccesses: e.totalSuccesses,
        totalFailures: e.totalFailures,
        totalRetries: e.totalRetries,
        lastRunAt: e.lastRunAt,
        lastSuccessAt: e.lastSuccessAt,
        nextRunAt: e.nextRunAt,
        lastError: e.lastError
      };
    }
    return out;
  }

  getOpenCircuitNames(): string[] {
    const open: string[] = [];
    for (const [name, e] of this.entries.entries()) {
      if (e.state === "OPEN") open.push(name);
    }
    return open;
  }
}

export const resilientPollerManager = new ResilientPollerManager();
