#!/usr/bin/env node
// Standalone scanner regression checks. Uses only a temporary Git repository.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, unlinkSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cwd = mkdtempSync(join(tmpdir(), "eye-secret-scan-"));
const scanner = fileURLToPath(new URL("./scan-secrets.mjs", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
const run = (...args) => spawnSync(process.execPath, ["scripts/scan-secrets.mjs", ...args], { cwd, encoding: "utf8" });
let passed = 0;
function check(name, condition) {
  assert.ok(condition, name);
  console.log("PASS: " + name);
  passed++;
}
try {
  git("init", "-q");
  mkdirSync(join(cwd, "scripts"));
  copyFileSync(scanner, join(cwd, "scripts/scan-secrets.mjs"));
  const file = join(cwd, "sample.txt");
  writeFileSync(file, "ordinary text\n");
  git("add", ".");
  let result = run();
  check("clean working tree", result.status === 0 && result.stdout.includes("1 checked"));
  const dummy = "npg_" + "TESTONLY123456789";
  writeFileSync(file, dummy);
  result = run();
  check("detect pattern without leaking value", result.status === 1 && result.stderr.includes("Neon password token") && !result.stderr.includes(dummy));
  unlinkSync(file);
  result = run();
  check("missing tracked file fails", result.status === 1 && result.stderr.includes("Unreadable"));
  writeFileSync(file, "ordinary text");
  writeFileSync(join(cwd, "large.txt"), Buffer.alloc(2000001, 120));
  git("add", "large.txt");
  result = run();
  check("oversized exclusion disclosed", result.status === 0 && result.stdout.includes("1 oversized"));
  const oddName = process.platform === "win32" ? "line break.txt" : "line\nbreak.txt";
  const odd = join(cwd, oddName);
  writeFileSync(odd, dummy);
  git("add", oddName);
  result = run();
  check("unusual tracked filename scanned safely", result.status === 1 && result.stderr.includes("Neon password token") && !result.stderr.includes(dummy));
  writeFileSync(odd, "ordinary text");
  if (process.platform !== "win32") {
    symlinkSync("sample.txt", join(cwd, "link.txt"));
    git("add", "link.txt");
    result = run();
    check("symlink exclusion disclosed", result.status === 0 && result.stdout.includes("1 symlinks skipped"));
  }
  git("add", ".");
  git("-c", "user.name=Scanner test", "-c", "user.email=scanner@example.invalid", "commit", "-qm", "Test fixture");
  const shallow = join(cwd, "shallow");
  git("clone", "-q", "--depth=1", pathToFileURL(cwd).href, shallow);
  result = spawnSync(process.execPath, ["scripts/scan-secrets.mjs", "--history"], { cwd: shallow, encoding: "utf8" });
  check("shallow history rejected", result.status === 1 && result.stderr.includes("full Git history is required"));
  console.log(passed + " scanner regression tests passed");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
