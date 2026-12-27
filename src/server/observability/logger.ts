import pino from "pino";

const isTest = process.env.NODE_ENV === "test";
const isProd = process.env.NODE_ENV === "production";
const level = process.env.LOG_LEVEL || (isTest ? "silent" : isProd ? "warn" : "info");
const releaseSha = (
  process.env.RENDER_GIT_COMMIT ||
  process.env.GITHUB_SHA ||
  process.env.VERCEL_GIT_COMMIT_SHA ||
  "dev"
).slice(0, 12);

/**
 * Canonical structured JSON logger (Pino).
 * Zero worker transports -> minimal memory footprint and clean ESM bundling on Render.
 * Automatically redacts sensitive credentials and headers.
 */
export const logger = pino({
  level,
  base: {
    service: "eye-radar",
    releaseSha,
    env: process.env.NODE_ENV || "development"
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers['x-api-key']",
      "req.headers['x-telegram-init-data']",
      "req.headers['x-telegram-bot-api-secret-token']",
      "headers.authorization",
      "headers.cookie",
      "headers['x-api-key']",
      "headers['x-telegram-init-data']",
      "headers['x-telegram-bot-api-secret-token']",
      "token",
      "botToken",
      "apiKey",
      "secret",
      "signature",
      "databaseUrl",
      "DATABASE_URL",
      "ADMIN_API_KEY",
      "CRON_SECRET",
      "PRIVATE_INTEL_TOKEN",
      "initData",
      "password",
      "chatId",
      "chat_id",
      "userId",
      "user_id",
      "lat",
      "lon",
    ],
    censor: "[REDACTED]"
  }
});

export const createLogger = (moduleName: string) => logger.child({ module: moduleName });
