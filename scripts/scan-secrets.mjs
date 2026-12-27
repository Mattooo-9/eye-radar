#!/usr/bin/env node
/**
 * Secret leak scanner for tracked repository files (ACCEPTANCE.md Section 6 / Security).
 * Fails (exit 1) if any hardcoded credential pattern is found in git-tracked files.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, lstatSync } from "node:fs";

const PATTERNS = [
  { name: "Neon/Postgres password URL", re: /postgres(?:ql)?:\/\/[^\s"'`:@/]+:[^\s"'`@]{6,}@/i },
  { name: "Neon password token", re: /npg_[A-Za-z0-9]{8,}/ },
  { name: "Telegram bot token", re: /\b\d{8,11}:AA[A-Za-z0-9_-]{30,}\b/ },
  { name: "Vercel token", re: /\bvcp_[A-Za-z0-9]{20,}\b/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: "OpenAI-style key", re: /\bsk-[A-Za-z0-9_-]{24,}\b/ },
  { name: "Private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ }
];

const SKIP = [/^package-lock\.json$/, /\.pmtiles$/, /\.(png|jpe?g|gif|ico|woff2?)$/i, /^scripts\/scan-secrets\.mjs$/];

// Full-history scanning is deliberately separate from the quick working-tree gate.
if (process.argv.includes("--history")) {
  if (execFileSync("git", ["rev-parse", "--is-shallow-repository"], { encoding: "utf8" }).trim() !== "false") {
    console.error("SECRET HISTORY SCAN INCOMPLETE: full Git history is required.");
    process.exit(1);
  }
  const result = spawnSync("gitleaks", ["git", "--redact=100", "--log-opts=--all", "--no-banner", "."], { stdio: "ignore" });
  if (result.error || result.status !== 0) {
    console.error("SECRET HISTORY SCAN FAILED OR UNAVAILABLE: check gitleaks installation, repository history and redacted results locally.");
    process.exit(1);
  }
  console.log("SECRET HISTORY SCAN PASSED: available Git history (gitleaks).");
  process.exit(0);
}

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
const files = tracked.filter((f) => !SKIP.some((re) => re.test(f)));
const findings = [];
const failures = [];
let scanned = 0;
let oversized = 0;
let symlinks = 0;

for (const file of files) {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) { symlinks++; continue; }
    if (!stat.isFile()) throw new Error("not a regular file");
    if (stat.size > 2_000_000) { oversized++; continue; }
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const p of PATTERNS) {
        if (p.re.test(line)) findings.push(`${JSON.stringify(file)}:${idx + 1} — ${p.name}`);
      }
    });
    scanned++;
  } catch {
    failures.push(JSON.stringify(file));
  }
}
if (findings.length || failures.length) {
  console.error(`SECRET SCAN FAILED: ${findings.length} potential leak(s), ${failures.length} unreadable file(s)`);
  for (const f of findings) console.error(f);
  for (const f of failures) console.error(`Unreadable: ${f}`);
  process.exit(1);
}
console.log(`SECRET SCAN PASSED: ${scanned} checked, ${tracked.length - files.length} excluded, ${oversized} oversized and ${symlinks} symlinks skipped; no matching patterns in checked files. Git history not checked.`);
