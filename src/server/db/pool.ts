// src/server/db/pool.ts
import pg from "pg";
import { createLogger } from "../observability/logger.js";

const log = createLogger("db-pool");
const { Pool } = pg;

let pool: pg.Pool | null = null;
let isConnected = false;
let lastError: string | null = null;
let selfHealCount = 0;

export function getDatabaseUrl(): string | undefined {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL;
}

export function isTransientDbError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    const msg = String(err || "").toLowerCase();
    return (
      msg.includes("connection terminated unexpectedly") ||
      msg.includes("econnreset") ||
      msg.includes("socket hang up") ||
      msg.includes("client has encountered a connection error")
    );
  }
  const pgErr = err as { code?: unknown; message?: unknown };
  const code = typeof pgErr.code === "string" ? pgErr.code.toUpperCase() : "";
  if (
    code === "57P01" ||
    code === "57P02" ||
    code === "57P03" ||
    code === "08006" ||
    code === "08003" ||
    code === "08000"
  ) {
    return true;
  }
  const msg = typeof pgErr.message === "string" ? pgErr.message.toLowerCase() : "";
  return (
    msg.includes("connection terminated unexpectedly") ||
    msg.includes("econnreset") ||
    msg.includes("socket hang up") ||
    msg.includes("client has encountered a connection error")
  );
}

export async function resetPool(): Promise<void> {
  const current = pool;
  pool = null;
  isConnected = false;
  if (current) {
    try {
      await current.end();
    } catch {
      // Ignore cleanup errors on broken pool
    }
  }
}

export function getPool(): pg.Pool | null {
  if (pool) return pool;

  const connectionString = getDatabaseUrl();
  if (!connectionString) {
    return null;
  }

  try {
    const isLocal = connectionString.includes("localhost") || connectionString.includes("127.0.0.1");
    const isServerless = Boolean(process.env.VERCEL);
    pool = new Pool({
      connectionString,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      min: 0,
      max: Number(process.env.PG_MAX_CONNECTIONS || (isServerless ? 3 : 20)),
      maxUses: 5_000,
      idleTimeoutMillis: isServerless ? 10_000 : 20_000,
      connectionTimeoutMillis: 8_000,
      statement_timeout: 8_000,
      query_timeout: 10_000,
      allowExitOnIdle: true
    });

    pool.on("error", (err) => {
      log.warn({ error: err.message }, "Postgres Pool error");
      isConnected = false;
      lastError = err.message;
      if (isTransientDbError(err)) {
        selfHealCount += 1;
        void resetPool();
      }
    });

    return pool;
  } catch (err: any) {
    log.warn({ error: err?.message || String(err) }, "Could not create Postgres Pool");
    lastError = err?.message || String(err);
    return null;
  }
}

export async function pingDb(): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
  const p = getPool();
  if (!p) {
    return { ok: false, error: "DATABASE_URL not configured" };
  }

  const start = performance.now();
  try {
    const client = await p.connect();
    try {
      await client.query("SELECT 1");
      const latencyMs = Math.round(performance.now() - start);
      isConnected = true;
      lastError = null;
      return { ok: true, latencyMs };
    } finally {
      client.release();
    }
  } catch (err: any) {
    isConnected = false;
    lastError = err?.message || String(err);
    if (isTransientDbError(err)) {
      selfHealCount += 1;
      await resetPool();
    }
    return { ok: false, error: lastError || "Connection failed" };
  }
}

export function isDbConnected(): boolean {
  return isConnected;
}

export function getDbLastError(): string | null {
  return lastError;
}

export function getDbPoolDiagnostics(): {
  configured: boolean;
  connected: boolean;
  lastError: string | null;
  selfHealCount: number;
  totalCount: number;
  idleCount: number;
  waitingCount: number;
} {
  return {
    configured: Boolean(getDatabaseUrl()),
    connected: isConnected,
    lastError,
    selfHealCount,
    totalCount: pool?.totalCount ?? 0,
    idleCount: pool?.idleCount ?? 0,
    waitingCount: pool?.waitingCount ?? 0
  };
}

export async function query<T extends pg.QueryResultRow = any>(
  text: string,
  params?: any[]
): Promise<pg.QueryResult<T>> {
  const p = getPool();
  if (!p) {
    throw new Error("PostgreSQL pool is not initialized (DATABASE_URL missing)");
  }
  try {
    const res = await p.query<T>(text, params);
    isConnected = true;
    lastError = null;
    return res;
  } catch (err: any) {
    if (isTransientDbError(err)) {
      selfHealCount += 1;
      await resetPool();
      const freshPool = getPool();
      if (freshPool) {
        const retryRes = await freshPool.query<T>(text, params);
        isConnected = true;
        lastError = null;
        return retryRes;
      }
    }
    isConnected = false;
    lastError = err?.message || String(err);
    throw err;
  }
}
