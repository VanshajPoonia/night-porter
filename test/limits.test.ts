import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { NumstatEntry } from "../src/jobs/clone.ts";
import { checkDiffLimits, diffStat, matchesForbidden } from "../src/jobs/limits.ts";
import { loadConfig } from "../src/config.ts";

function entry(path: string, added: number, deleted = 0): NumstatEntry {
  return { path, added, deleted, binary: false };
}

function files(count: number, linesEach: number): NumstatEntry[] {
  return Array.from({ length: count }, (_, i) => entry(`src/file-${i}.ts`, linesEach));
}

function realLimits(): { maxFiles: number; maxChangedLines: number; forbiddenPaths: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const { limits } = loadConfig({ env: { NP_HOME: dir } }).target;
    return { maxFiles: limits.maxFiles, maxChangedLines: limits.maxChangedLines, forbiddenPaths: limits.forbiddenPaths };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("matchesForbidden matches the real forbidden patterns", () => {
  const { forbiddenPaths } = realLimits();
  const matches = (path: string): boolean => forbiddenPaths.some((pattern) => matchesForbidden(path, pattern));
  for (const path of [".github/workflows/ci.yml", ".env", ".env.local", "src/.env", "config/.env.prod", "next.config.ts", "src/proxy.ts", "vercel.json"]) {
    assert.equal(matches(path), true, path);
  }
  for (const path of [".githubx/a", "env.ts", "src/dotenv.ts", "src/proxy.tsx", "docs/vercel.json", "next.config.tsx"]) {
    assert.equal(matches(path), false, path);
  }
});

test("matchesForbidden applies each pattern kind", () => {
  assert.equal(matchesForbidden("a/.github/x", ".github/**"), false);
  assert.equal(matchesForbidden(".github/x/y/z.yml", ".github/**"), true);
  assert.equal(matchesForbidden("x/.env", ".env*"), true);
  assert.equal(matchesForbidden("vercel.json", "vercel.json"), true);
});

test("12 files of 10 lines pass the real limits", () => {
  const verdict = checkDiffLimits(files(12, 10), realLimits());
  assert.equal(verdict.ok, true);
  assert.equal(verdict.reason, null);
  assert.equal(verdict.fileCount, 12);
  assert.equal(verdict.changedLines, 120);
});

test("13 files fail with the file-count reason", () => {
  const verdict = checkDiffLimits(files(13, 10), realLimits());
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, "changes 13 files, the limit is 12");
});

test("400 changed lines pass and 401 fail", () => {
  const limits = realLimits();
  const pass = checkDiffLimits([entry("src/a.ts", 200, 200)], limits);
  assert.equal(pass.ok, true);
  assert.equal(pass.changedLines, 400);
  const fail = checkDiffLimits([entry("src/a.ts", 201, 200)], limits);
  assert.equal(fail.ok, false);
  assert.equal(fail.reason, "changes 401 lines, the limit is 400");
});

test("the lock file is listed but not counted", () => {
  const entries = [entry("pnpm-lock.yaml", 5000), entry("package.json", 2)];
  const verdict = checkDiffLimits(entries, realLimits());
  assert.equal(verdict.ok, true);
  assert.equal(verdict.fileCount, 1);
  assert.equal(verdict.changedLines, 2);
  const stat = diffStat(entries);
  assert.deepEqual(
    stat.files.map((file) => file.path),
    ["pnpm-lock.yaml", "package.json"]
  );
});

test("a binary file counts one file and no lines", () => {
  const stat = diffStat([{ path: "assets/logo.png", added: 0, deleted: 0, binary: true }]);
  assert.equal(stat.fileCount, 1);
  assert.equal(stat.changedLines, 0);
});

test("a forbidden path wins over the count rules", () => {
  const entries = [entry(".github/workflows/x.yml", 1), ...files(20, 1)];
  const verdict = checkDiffLimits(entries, realLimits());
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, "touches a forbidden path: .github/workflows/x.yml");
  assert.deepEqual(verdict.forbidden, [".github/workflows/x.yml"]);
});

test("no entries is ok with zero counts", () => {
  const verdict = checkDiffLimits([], realLimits());
  assert.deepEqual(verdict, { ok: true, reason: null, fileCount: 0, changedLines: 0, forbidden: [] });
});
