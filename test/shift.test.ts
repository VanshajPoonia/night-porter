import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { saveCheckpoint } from "../src/checkpoint.ts";
import type { SavedCheckpoint } from "../src/checkpoint.ts";
import { main } from "../src/cli.ts";
import { loadConfig, nightDir, runDir, shiftLockPath } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import type { DoctorCheck } from "../src/doctor.ts";
import type { NightInfo, RoundRecord } from "../src/journal.ts";
import { launchNight } from "../src/launch.ts";
import { LockHeldError, acquireLock } from "../src/lock.ts";
import { runNight } from "../src/night.ts";
import type { NightBase, NightDeps } from "../src/night.ts";
import type { RoundOutcome } from "../src/omega/round.ts";
import { createScrubber } from "../src/scrub.ts";

const NIGHT = "2026-12-18";
const MINUTE = 60_000;
const START = Date.parse("2026-12-18T00:00:00Z");
const INFO: NightInfo = { night: NIGHT, branch: `nightshift/${NIGHT}`, baseSha: "abcdef1234567890", startedAt: "2026-12-18T00:00:00Z" };

interface Harness {
  cfg: Config;
  base: NightBase;
  clock: { ms: number };
  deps: NightDeps;
  rounds: { resume?: SavedCheckpoint }[];
  handovers: { useModel: boolean }[];
  log(): string;
}

type Round = (options: { resume?: SavedCheckpoint }, h: Harness) => Promise<RoundOutcome>;

function outcome(round: number, record: RoundRecord | null = null): RoundOutcome {
  return { round, status: "succeeded", resumed: false, record };
}

function fallbackRecord(round: number, note: string): RoundRecord {
  return {
    night: NIGHT,
    round,
    at: "2026-12-18T00:00:00Z",
    planSource: "fallback",
    planNote: note,
    inspector: "none",
    inspectorNote: null,
    jobs: [],
    pushed: false,
    pushNote: null,
    prNumber: null
  };
}

function makeHarness(tmp: string, hours: number, round: Round, overrides: Partial<NightDeps> = {}): Harness {
  const env = { NP_HOME: join(tmp, "home"), NP_RUNS_DIR: join(tmp, "runs") };
  const cfg = loadConfig({ env });
  const clock = { ms: START };
  const rounds: { resume?: SavedCheckpoint }[] = [];
  const handovers: { useModel: boolean }[] = [];
  const checks: DoctorCheck[] = [{ name: "node", status: "ok", detail: "fine" }];
  const h: Harness = {
    cfg,
    base: { cfg, night: NIGHT, hours, env, scrubber: createScrubber({ env }) },
    clock,
    rounds,
    handovers,
    log: () => readFileSync(join(runDir(cfg, NIGHT), "run.log"), "utf8"),
    deps: {
      now: () => new Date(clock.ms),
      sleep: async (ms) => {
        clock.ms += ms;
      },
      doctor: async () => checks,
      prepare: async () => INFO,
      round: async (options) => {
        rounds.push(options);
        return round(options, h);
      },
      handover: async (options) => {
        handovers.push(options);
        return { reportPath: join(tmp, "report.md"), headline: "h", clerk: "off" };
      },
      tickMs: 20 * MINUTE,
      heartbeatMs: 60 * MINUTE,
      marginMs: 30 * MINUTE,
      ...overrides
    }
  };
  return h;
}

async function withHarness(hours: number, round: Round, body: (h: Harness) => Promise<void>, overrides: Partial<NightDeps> = {}): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    await body(makeHarness(tmp, hours, round, overrides));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const quickRound: Round = async (_options, h) => {
  h.clock.ms += 5 * MINUTE;
  return outcome(h.rounds.length);
};

function fakeCheckpoint(): AgentWorkflowCheckpoint {
  return {
    id: "cp-0",
    phase: "running",
    superstep: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedNodeIds: ["input"],
    scheduledNodeIds: [],
    matchedEdgeIds: [],
    nextNodeIds: ["step_2"],
    state: {}
  } as unknown as AgentWorkflowCheckpoint;
}

test("a round longer than the tick delays the next one, never overlaps", async () => {
  let running = false;
  const starts: number[] = [];
  const round: Round = async (_options, h) => {
    assert.equal(running, false);
    running = true;
    starts.push((h.clock.ms - START) / MINUTE);
    h.clock.ms += 25 * MINUTE;
    running = false;
    return outcome(starts.length);
  };
  await withHarness(2, round, async (h) => {
    assert.equal(await runNight(h.base, h.deps), 0);
    assert.deepEqual(starts, [0, 25, 50, 75]);
  });
});

test("rounds keep the tick and stop at the margin", async () => {
  const starts: number[] = [];
  const round: Round = async (options, h) => {
    starts.push((h.clock.ms - START) / MINUTE);
    return quickRound(options, h);
  };
  await withHarness(1, round, async (h) => {
    assert.equal(await runNight(h.base, h.deps), 0);
    assert.deepEqual(starts, [0, 20]);
    assert.match(h.log(), /last round margin reached, no new rounds/);
    assert.match(h.log(), /round 1 finished: succeeded in 5m/);
    assert.deepEqual(h.handovers, [{ useModel: true }]);
    assert.equal(existsSync(shiftLockPath(h.cfg)), false);
    assert.match(h.log(), /shift ended\n$/);
  });
});

test("an unfinished round resumes first", async () => {
  await withHarness(1, quickRound, async (h) => {
    const saved: SavedCheckpoint = { night: NIGHT, round: 3, workflowRunId: "run-3", checkpoint: fakeCheckpoint() };
    saveCheckpoint(nightDir(h.cfg, NIGHT), saved);
    await runNight(h.base, h.deps);
    assert.equal(h.rounds.length, 2);
    assert.equal(h.rounds[0].resume?.round, 3);
    assert.equal(h.rounds[1].resume, undefined);
  });
});

test("a held lock ends before any file is written", async () => {
  await withHarness(1, quickRound, async (h) => {
    const held = acquireLock(shiftLockPath(h.cfg), { night: "other" });
    try {
      await assert.rejects(runNight(h.base, h.deps), LockHeldError);
      assert.equal(existsSync(runDir(h.cfg, NIGHT)), false);
    } finally {
      held.release();
    }
  });
});

test("a failed doctor stops the shift", async () => {
  const failing: DoctorCheck[] = [{ name: "clone", status: "fail", detail: "missing" }];
  await withHarness(1, quickRound, async (h) => {
    assert.equal(await runNight(h.base, h.deps), 1);
    assert.equal(h.rounds.length, 0);
    assert.match(h.log(), /doctor fail clone: missing/);
    assert.match(h.log(), /doctor failed, shift not started/);
    assert.equal(existsSync(shiftLockPath(h.cfg)), false);
  }, { doctor: async () => failing });
});

test("two rounds with no usable Foreman answer stop the models", async () => {
  const round: Round = async (_options, h) => {
    h.clock.ms += 5 * MINUTE;
    return outcome(h.rounds.length, fallbackRecord(h.rounds.length, "Foreman answer rejected: no JSON"));
  };
  await withHarness(7, round, async (h) => {
    assert.equal(await runNight(h.base, h.deps), 0);
    assert.equal(h.rounds.length, 2);
    assert.match(h.log(), /two rounds in a row without a usable Foreman answer, no more model calls tonight/);
    assert.deepEqual(h.handovers, [{ useModel: false }]);
  });
});

test("a round error is logged and the shift goes on", async () => {
  const round: Round = async (options, h) => {
    if (h.rounds.length === 1) throw new Error("boom");
    return quickRound(options, h);
  };
  await withHarness(1, round, async (h) => {
    await runNight(h.base, h.deps);
    assert.match(h.log(), /round error: boom/);
    assert.equal(h.rounds.length, 2);
  });
});

test("three round errors in a row end the shift early", async () => {
  const round: Round = async () => {
    throw new Error("boom");
  };
  await withHarness(7, round, async (h) => {
    await runNight(h.base, h.deps);
    assert.equal(h.rounds.length, 3);
    assert.match(h.log(), /three round errors in a row, ending the shift early/);
    assert.equal(h.handovers.length, 1);
  });
});

test("heartbeats fill a long round", async () => {
  const round: Round = async (_options, h) => {
    await new Promise((resolve) => setTimeout(resolve, 90));
    return outcome(h.rounds.length);
  };
  await withHarness(0.25, round, async (h) => {
    await runNight(h.base, h.deps);
    assert.equal(h.rounds.length, 1);
    const beats = h.log().split("\n").filter((line) => line.includes("heartbeat: round"));
    assert.ok(beats.length >= 2, `got ${beats.length} heartbeats`);
  }, { heartbeatMs: 20, marginMs: 0 });
});

test("launch starts a detached night and caffeinate", () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const cfg = loadConfig({ env: { NP_HOME: join(tmp, "home"), NP_RUNS_DIR: join(tmp, "runs") } });
    const calls: { command: string; args: readonly string[]; options: { detached?: boolean; stdio?: unknown } }[] = [];
    const fake = ((command: string, args: readonly string[], options: { detached?: boolean; stdio?: unknown }) => {
      calls.push({ command, args, options });
      return { pid: 4242, unref() {} };
    }) as unknown as typeof import("node:child_process").spawn;
    let out = "";
    const pid = launchNight({ cfg, night: NIGHT, hours: 7, cliPath: "/x/cli.ts", env: {}, spawn: fake, out: (text) => (out += text) });
    assert.equal(pid, 4242);
    assert.equal(calls[0].command, process.execPath);
    assert.deepEqual(calls[0].args, ["/x/cli.ts", "night", "--night", NIGHT, "--hours", "7"]);
    assert.equal(calls[0].options.detached, true);
    assert.equal((calls[0].options.stdio as unknown[])[0], "ignore");
    assert.equal(calls[1].command, "caffeinate");
    assert.deepEqual(calls[1].args, ["-i", "-w", "4242"]);
    assert.equal(readFileSync(join(nightDir(cfg, NIGHT), "shift.pid"), "utf8").trim(), "4242");
    assert.ok(out.includes(`${runDir(cfg, NIGHT)}/run.log`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("launch refuses a bad night id or hours before it spawns anything", () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const cfg = loadConfig({ env: { NP_HOME: join(tmp, "home"), NP_RUNS_DIR: join(tmp, "runs") } });
    let spawned = 0;
    const fake = (() => {
      spawned += 1;
      return { pid: 4242, unref() {} };
    }) as unknown as typeof import("node:child_process").spawn;
    const launch = (night: string, hours: number): number => launchNight({ cfg, night, hours, cliPath: "/x/cli.ts", env: {}, spawn: fake, out: () => {} });
    assert.throws(() => launch("2026-12-18 --hours 99", 7), /night id/);
    assert.throws(() => launch("2026-12-18", Number.NaN), /hours/);
    assert.throws(() => launch("2026-12-18", 7.5 * 2), /hours/);
    assert.equal(spawned, 0);
    assert.equal(launch(`${NIGHT}-dry`, 0.75), 4242);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

async function runCli(argv: string[], env: Record<string, string | undefined>): Promise<{ code: number; err: string }> {
  let err = "";
  const cfg = loadConfig({ env });
  const code = await main(argv, { out: () => {}, err: (text) => (err += text) }, { cfg, env });
  return { code, err };
}

test("night and launch reject a bad --hours with exit 2", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const env = { NP_HOME: tmp, NP_RUNS_DIR: join(tmp, "runs"), NP_ANTHROPIC_API_KEY: "key-value-123456" };
    for (const command of ["night", "launch"]) {
      for (const hours of ["0.1", "x", "10"]) {
        const result = await runCli([command, "--night", NIGHT, "--hours", hours], env);
        assert.equal(result.code, 2, `${command} ${hours}`);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("night and launch need the Anthropic key", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const env = { NP_HOME: tmp, NP_RUNS_DIR: join(tmp, "runs") };
    for (const command of ["night", "launch"]) {
      const result = await runCli([command, "--night", NIGHT, "--hours", "7"], env);
      assert.equal(result.code, 1, command);
      assert.match(result.err, /NP_ANTHROPIC_API_KEY is not set/);
    }
    assert.equal(existsSync(join(tmp, "runs")), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
