#!/usr/bin/env node
/**
 * Safe, zero-secret-leak Telegram Bot profile & menu button configurator for @AppEye_bot.
 *
 * Reads TELEGRAM_BOT_TOKEN exclusively from process.env (never reads .env files, never logs secrets).
 *
 * Usage:
 *   TELEGRAM_BOT_TOKEN=<token> node scripts/set-bot-avatar.mjs
 *
 * Optional flags:
 *   --avatar-only   Only upload public/avatar-animated.mp4 via setMyProfilePhoto
 *   --menu-only     Only configure global setChatMenuButton -> https://eye-radar.vercel.app/app
 *
 * NOTE: Telegram's "Open" button shown in the chat list / bot profile header (Main Mini App)
 * has no Bot API endpoint and must be enabled once in @BotFather:
 *   /mybots -> @AppEye_bot -> Bot Settings -> Configure Mini App -> https://eye-radar.vercel.app/app
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const videoPath = path.join(repoRoot, "public", "avatar-animated.mp4");
const appUrl = (process.env.MINI_APP_URL || "https://eye-radar.vercel.app/app").trim();
const token = (process.env.TELEGRAM_BOT_TOKEN || process.env.BOT_TOKEN || "").trim();

const args = new Set(process.argv.slice(2));
const doAvatar = !args.has("--menu-only");
const doMenu = !args.has("--avatar-only");

if (!token) {
  console.error("ERROR: TELEGRAM_BOT_TOKEN is not set in environment.");
  console.error("Set it securely in your shell/CI env and re-run without committing or pasting tokens in chat.");
  process.exit(1);
}

const apiBase = `https://api.telegram.org/bot${token}`;

async function callJson(method, payload) {
  const res = await fetch(`${apiBase}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000)
  });
  const body = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!body.ok) {
    throw new Error(`${method} failed: ${body.error_code ?? res.status} ${body.description ?? "unknown"}`);
  }
  return body;
}

async function uploadAnimatedAvatar() {
  if (!fs.existsSync(videoPath)) {
    throw new Error(`Animated avatar video not found at ${videoPath}`);
  }
  const bytes = fs.readFileSync(videoPath);
  const form = new FormData();
  form.append(
    "photo",
    JSON.stringify({
      type: "animated",
      animation: "attach://profile_animation",
      main_frame_timestamp: 0.75
    })
  );
  form.append("profile_animation", new Blob([bytes], { type: "video/mp4" }), "avatar-animated.mp4");

  const res = await fetch(`${apiBase}/setMyProfilePhoto`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30_000)
  });
  const body = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!body.ok) {
    throw new Error(`setMyProfilePhoto failed: ${body.error_code ?? res.status} ${body.description ?? "unknown"}`);
  }
  console.log("OK setMyProfilePhoto (animated)", bytes.length, "bytes");
}

async function main() {
  if (doAvatar) {
    await uploadAnimatedAvatar();
  }
  if (doMenu) {
    await callJson("setChatMenuButton", {
      menu_button: {
        type: "web_app",
        text: "Радар",
        web_app: { url: appUrl }
      }
    });
    console.log("OK setChatMenuButton ->", appUrl);
  }
  console.log("NOTE: Main Mini App ('Open' button in chat list) must be enabled in @BotFather -> /mybots -> Bot Settings -> Configure Mini App ->", appUrl);
}

main().catch((err) => {
  console.error("FAILED:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
