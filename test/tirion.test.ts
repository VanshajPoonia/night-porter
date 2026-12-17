import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import type { SpendEntry } from "../src/ledger.ts";
import {
  createTirionProfile,
  createTirionRunner,
  createTirionSandbox,
  summarizeOutcome,
  tirionArgs
} from "../src/omega/tirion.ts";
import type { TirionOutcome, TirionRunner } from "../src/omega/tirion.ts";
import { createScrubber } from "../src/scrub.ts";

const FAKE = fileURLToPath(new URL("./support/fake-tirion.ts", import.meta.url));
const FAIL_FIXTURE = fileURLToPath(new URL("./fixtures/tirion-result-fail.json", import.meta.url));
const PLANTED = "fake-sonar-token-123456";
const ENV_NAMES = ["NP_ANTHROPIC_API_KEY", "GH_TOKEN", "GITHUB_TOKEN", "SONAR_TOKEN"] as const;

interface Rig {
  cfg: Config;
  nightDirPath: string;
  notes: string;
  runner: TirionRunner;
}

interface RigOptions {
  mode: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

function seen(notes: string, n: number): Record<string, unknown> {
  return JSON.parse(readFileSync(join(notes, `seen-${n}.json`), "utf8")) as Record<string, unknown>;
}

function buildRig(tmp: string, options: RigOptions): Rig {
  const cfg = loadConfig({ env: { NP_HOME: tmp } });
  const nightDirPath = join(tmp, "night");
  const notes = join(tmp, "notes");
  mkdirSync(cfg.cloneDir, { recursive: true });
  mkdirSync(nightDirPath, { recursive: true });
  mkdirSync(notes, { recursive: true });
  const profile = createTirionProfile(cfg, {
    command: process.execPath,
    argsPrefix: [FAKE],
    env: { FAKE_TIRION_MODE: options.mode, FAKE_TIRION_OUT: notes, ...options.env },
    timeoutMs: options.timeoutMs
  });
  const sandbox = options.timeoutMs === undefined ? undefined : createTirionSandbox(cfg, options.timeoutMs);
  const scrubber = createScrubber({ env: { SONAR_TOKEN: PLANTED } });
  return { cfg, nightDirPath, notes, runner: createTirionRunner({ cfg, nightDirPath, scrubber, profile, sandbox }) };
}

async function withRig(options: RigOptions, fn: (rig: Rig) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  const saved = ENV_NAMES.map((name) => [name, process.env[name]] as const);
  process.env.NP_ANTHROPIC_API_KEY = "fake-anthropic-key-123456";
  process.env.GH_TOKEN = "fake-gh-token-123456";
  process.env.GITHUB_TOKEN = "fake-github-token-123456";
  process.env.SONAR_TOKEN = PLANTED;
  try {
    await fn(buildRig(tmp, options));
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

function spend(micros: number | null): SpendEntry {
  return { at: "2026-01-02T03:00:00.000Z", source: "tirion", label: "x", model: null, micros, inputTokens: null, outputTokens: null, sessionId: null };
}

test("profile and sandbox follow the night settings", () => {
  const cfg = loadConfig({ env: { NP_HOME: "/tmp/np-unused" } });
  assert.deepEqual(tirionArgs(cfg), [
    "--prompt",
    "Do the upkeep task below. Follow AGENTS.md. Never run git commit, git push, git reset or gh.",
    "--cd",
    cfg.cloneDir,
    "--format",
    "result-json",
    "--access",
    "workspace",
    "--prompt-permission-mode",
    "fail-on-ask",
    "--timeout",
    "1200"
  ]);
  const profile = createTirionProfile(cfg);
  assert.equal(profile.command, cfg.tirionBin);
  assert.equal(profile.env?.TIRION_SETTINGS_PATH, cfg.tirionSettingsPath);
  assert.equal(profile.timeoutMs, 1_260_000);
  assert.equal(createTirionSandbox(cfg).mode, "local");
});

test("an ok run goes through the supervisor and the sandbox", async () => {
  await withRig({ mode: "ok" }, async ({ cfg, nightDirPath, notes, runner }) => {
    const outcome = await runner.run({ jobId: "job-1", label: "readme", task: "Fix the typo." });
    assert.equal(outcome.status, "ok");
    assert.equal(outcome.sessionId, "sess_fake_ok");
    assert.equal(outcome.spends[0].micros, 50000);
    assert.equal(outcome.runs, 1);
    const first = seen(notes, 1);
    assert.equal(first.stdin, "Fix the typo.");
    assert.equal(first.settings, cfg.tirionSettingsPath);
    const args = first.args as string[];
    assert.deepEqual(args.slice(-tirionArgs(cfg).length), tirionArgs(cfg));
    const names = first.envNames as string[];
    assert.ok(names.includes("NP_ANTHROPIC_API_KEY"));
    assert.ok(names.includes("TIRION_SETTINGS_PATH"));
    for (const hidden of ["GH_TOKEN", "GITHUB_TOKEN", "SONAR_TOKEN"]) assert.ok(!names.includes(hidden), hidden);
    assert.ok(existsSync(join(cfg.cloneDir, "fake-tirion.txt")));
    const saved = readFileSync(join(nightDirPath, "tirion", "job-1-1.json"), "utf8");
    assert.ok(!saved.includes(PLANTED));
  });
});

test("a failed run still reports its spend", async () => {
  await withRig({ mode: "fail" }, async ({ runner }) => {
    const outcome = await runner.run({ jobId: "job-2", label: "lint", task: "Fix lint." });
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.classification, "failure");
    assert.equal(outcome.spends[0].micros, 120000);
  });
});

test("a lost connection is retried once", async () => {
  await withRig({ mode: "lost-once" }, async ({ nightDirPath, runner }) => {
    const outcome = await runner.run({ jobId: "job-3", label: "deps", task: "Bump deps." });
    assert.equal(outcome.status, "ok");
    assert.equal(outcome.runs, 2);
    assert.equal(outcome.spends.length, 2);
    assert.equal(outcome.spends[0].micros, null);
    assert.ok(existsSync(join(nightDirPath, "tirion", "job-3-1.json")));
    assert.ok(existsSync(join(nightDirPath, "tirion", "job-3-2.json")));
  });
});

test("garbage output is a failure with unknown cost", async () => {
  await withRig({ mode: "garbage" }, async ({ runner }) => {
    const outcome = await runner.run({ jobId: "job-4", label: "docs", task: "Fix docs." });
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.parsed, false);
    assert.equal(outcome.spends[0].micros, null);
  });
});

test("the sandbox timeout stops a hung run", async () => {
  await withRig({ mode: "hang", timeoutMs: 1500 }, async ({ runner }) => {
    const began = Date.now();
    const outcome = await runner.run({ jobId: "job-5", label: "hang", task: "Hang." });
    assert.equal(outcome.status, "timeout");
    assert.ok(Date.now() - began < 15_000);
  });
});

test("a real fail_on_ask result parses as a failure", async () => {
  const env = { FAKE_TIRION_REPLAY: FAIL_FIXTURE, FAKE_TIRION_EXIT: "1" };
  await withRig({ mode: "replay", env }, async ({ runner }) => {
    const outcome = await runner.run({ jobId: "job-6", label: "replay", task: "Replay." });
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.classification, "permission_fail");
    assert.equal(outcome.spends[0].micros, 9383);
  });
});

test("summarizeOutcome sums known micros", () => {
  const base: TirionOutcome = {
    status: "ok",
    exitCode: 0,
    timedOut: false,
    classification: "success",
    outcomeStatus: "completed",
    sessionId: "sess_1",
    finalText: "done",
    parsed: true,
    stderrTail: "",
    spends: [spend(1000), spend(null), spend(2000)],
    runs: 1
  };
  const summary = summarizeOutcome(base);
  assert.equal(summary.micros, 3000);
  assert.equal(summary.sessionId, "sess_1");
  assert.equal(summary.runs, 1);
  assert.equal(summarizeOutcome({ ...base, spends: [spend(null), spend(null)] }).micros, null);
});
