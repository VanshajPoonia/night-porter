import { commitFile, gitIn, makeCloneFixture } from "./support/git-repo.ts";
import type { CloneFixture } from "./support/git-repo.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, nightDir } from "../src/config.ts";
import { findJobCommit, prepareNightBranch, resetClone } from "../src/jobs/clone.ts";
import type { CloneOptions } from "../src/jobs/clone.ts";
import { readNightInfo, readTip } from "../src/journal.ts";
import { createCompositeExec } from "./support/composite-exec.ts";
import type { CompositeExec } from "./support/composite-exec.ts";
import { createFakeExec } from "./support/fake-exec.ts";

const NIGHT = "2026-12-18";
const BRANCH = `nightshift/${NIGHT}`;

interface Setup {
  tmp: string;
  fixture: CloneFixture;
  composite: CompositeExec;
  opts: CloneOptions;
}

function setup(tmp: string): Setup {
  const fixture = makeCloneFixture(tmp);
  const cfg = loadConfig({ env: { NP_HOME: tmp, NP_RUNS_DIR: join(tmp, "runs") } });
  const fake = createFakeExec([{ match: (cmd) => cmd === "pnpm", result: { code: 0 } }]);
  const composite = createCompositeExec(fake);
  const env = { PATH: process.env.PATH, HOME: tmp, NP_ANTHROPIC_API_KEY: "fake-key-123456" };
  return { tmp, fixture, composite, opts: { cfg, exec: composite.exec, env } };
}

async function withSetup(body: (s: Setup) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    await body(setup(tmp));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function installs(s: Setup) {
  return s.composite.calls.filter((call) => call.cmd === "pnpm");
}

function branchExists(cloneDir: string): boolean {
  try {
    gitIn(cloneDir, "rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`);
    return true;
  } catch {
    return false;
  }
}

test("prepareNightBranch makes the night branch from origin main", async () => {
  await withSetup(async (s) => {
    const info = await prepareNightBranch(s.opts, NIGHT);
    const { cloneDir, baseSha } = s.fixture;
    assert.equal(gitIn(cloneDir, "rev-parse", "--abbrev-ref", "HEAD").trim(), BRANCH);
    assert.equal(gitIn(cloneDir, "rev-parse", "HEAD").trim(), baseSha);
    assert.equal(info.branch, BRANCH);
    assert.equal(info.baseSha, baseSha);
    const dir = nightDir(s.opts.cfg, NIGHT);
    assert.deepEqual(readNightInfo(dir), info);
    assert.equal(readTip(dir), baseSha);
    const calls = installs(s);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, ["install", "--frozen-lockfile"]);
    assert.equal(calls[0].options?.cwd, cloneDir);
    assert.equal(calls[0].options?.env?.CI, "1");
    assert.ok(!("NP_ANTHROPIC_API_KEY" in (calls[0].options?.env ?? {})));
  });
});

test("prepareNightBranch a second time keeps the branch and does not fetch", async () => {
  await withSetup(async (s) => {
    const first = await prepareNightBranch(s.opts, NIGHT);
    const sha = commitFile(s.fixture.cloneDir, "src/lib/b.ts", "export const b = 2;\n", "Add b");
    const second = await prepareNightBranch(s.opts, NIGHT);
    assert.deepEqual(second, first);
    assert.equal(gitIn(s.fixture.cloneDir, "rev-parse", "HEAD").trim(), sha);
    const fetches = s.composite.calls.filter((call) => call.cmd === "git" && call.args.includes("fetch"));
    assert.equal(fetches.length, 1);
  });
});

test("prepareNightBranch puts a dirty night branch back to the journaled tip", async () => {
  await withSetup(async (s) => {
    const { cloneDir, baseSha } = s.fixture;
    await prepareNightBranch(s.opts, NIGHT);
    const tracked = gitIn(cloneDir, "ls-files").trim().split("\n")[0] ?? "";
    writeFileSync(join(cloneDir, tracked), "half edited\n");
    writeFileSync(join(cloneDir, "stray.txt"), "x\n");
    await prepareNightBranch(s.opts, NIGHT);
    assert.equal(gitIn(cloneDir, "status", "--porcelain").trim(), "");
    assert.equal(gitIn(cloneDir, "rev-parse", "HEAD").trim(), baseSha);
  });
});

test("prepareNightBranch refuses a dirty clone with no night info", async () => {
  await withSetup(async (s) => {
    writeFileSync(join(s.fixture.cloneDir, "stray.txt"), "x\n");
    await assert.rejects(prepareNightBranch(s.opts, NIGHT), /uncommitted changes/);
    assert.equal(branchExists(s.fixture.cloneDir), false);
  });
});

test("resetClone goes back to the given sha and keeps ignored files", async () => {
  await withSetup(async (s) => {
    const { cloneDir, baseSha } = s.fixture;
    await prepareNightBranch(s.opts, NIGHT);
    commitFile(cloneDir, "src/lib/b.ts", "export const b = 2;\n", "Add b");
    writeFileSync(join(cloneDir, "src/lib/a.ts"), "export const a = 9;\n");
    writeFileSync(join(cloneDir, "untracked.txt"), "x\n");
    mkdirSync(join(cloneDir, "node_modules"), { recursive: true });
    writeFileSync(join(cloneDir, "node_modules/keep.txt"), "keep\n");
    await resetClone(s.opts, NIGHT, baseSha);
    assert.equal(gitIn(cloneDir, "rev-parse", "HEAD").trim(), baseSha);
    assert.equal(readFileSync(join(cloneDir, "src/lib/a.ts"), "utf8"), "export const a = 1;\n");
    assert.equal(existsSync(join(cloneDir, "untracked.txt")), false);
    assert.equal(existsSync(join(cloneDir, "src/lib/b.ts")), false);
    assert.ok(existsSync(join(cloneDir, "node_modules/keep.txt")));
    const calls = installs(s);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].args, ["install", "--frozen-lockfile"]);
  });
});

test("resetClone refuses anything that is not the clone root", async () => {
  await withSetup(async (s) => {
    const { cloneDir, baseSha } = s.fixture;
    const other = join(s.tmp, "other");
    mkdirSync(other);
    writeFileSync(join(other, "file.txt"), "safe\n");
    await prepareNightBranch(s.opts, NIGHT);
    gitIn(cloneDir, "switch", "-c", "other");
    await assert.rejects(resetClone(s.opts, NIGHT, baseSha), /not nightshift\/2026-12-18/);
    await assert.rejects(resetClone(s.opts, NIGHT, "abc"), /bad sha/);
    assert.ok(existsSync(join(other, "file.txt")));
  });
});

test("resetClone refuses a spool folder with no git of its own inside another repository", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const parent = join(tmp, "parent");
    mkdirSync(join(parent, "home", "spool"), { recursive: true });
    gitIn(parent, "init", "-b", "main");
    writeFileSync(join(parent, "sentinel.txt"), "kept\n");
    gitIn(parent, "add", "sentinel.txt");
    gitIn(parent, "-c", "commit.gpgsign=false", "commit", "-m", "Sentinel");
    writeFileSync(join(parent, "dirty.txt"), "dirty\n");
    const cfg = loadConfig({ env: { NP_HOME: join(parent, "home"), NP_RUNS_DIR: join(tmp, "runs") } });
    const fake = createFakeExec([{ match: (cmd) => cmd === "pnpm", result: { code: 0 } }]);
    const opts = { cfg, exec: createCompositeExec(fake).exec };
    const sha = gitIn(parent, "rev-parse", "HEAD").trim();
    await assert.rejects(resetClone(opts, NIGHT, sha), /not a git clone/);
    assert.ok(existsSync(join(parent, "dirty.txt")));
    assert.ok(existsSync(join(parent, "sentinel.txt")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("findJobCommit matches the whole trailer line only", async () => {
  await withSetup(async (s) => {
    const { cloneDir, baseSha } = s.fixture;
    await prepareNightBranch(s.opts, NIGHT);
    const first = commitFile(cloneDir, "src/lib/b.ts", "export const b = 2;\n", "Bump\n\nNightshift-Job: dep-bump/next@16.5.20");
    const second = commitFile(cloneDir, "src/lib/c.ts", "export const c = 3;\n", "Bump\n\nNightshift-Job: dep-bump/next@16.5.2");
    assert.equal(await findJobCommit(s.opts, baseSha, "dep-bump/next@16.5.2"), second);
    assert.equal(await findJobCommit(s.opts, baseSha, "dep-bump/next@16.5.20"), first);
    assert.equal(await findJobCommit(s.opts, baseSha, "dep-bump/next@16.5"), null);
    assert.equal(await findJobCommit(s.opts, baseSha, "Seed"), null);
  });
});
