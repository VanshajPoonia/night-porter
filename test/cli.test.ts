import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import type { CliDeps } from "../src/cli.ts";
import { loadConfig, shiftLockPath } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { acquireLock } from "../src/lock.ts";
import type { Observers } from "../src/observe/index.ts";
import type { DepsObservation } from "../src/observe/deps.ts";
import type { DocsDrift } from "../src/observe/docsDrift.ts";
import type { FlakyObservation } from "../src/observe/flaky.ts";
import type { PrChecksObservation } from "../src/observe/prChecks.ts";
import type { SonarObservation } from "../src/observe/sonar.ts";
import { createFakeExec } from "./support/fake-exec.ts";
import type { ExecCall } from "./support/fake-exec.ts";

const NIGHT = "2026-12-17-dry";
const SECRET = "sonar-secret-token-98765";

function plainObservers(): Observers {
  const deps: DepsObservation = { safe: [], held: [] } as unknown as DepsObservation;
  const docs: DocsDrift = { missingFromReadme: [], notInSource: [], unknownCommands: [] } as unknown as DocsDrift;
  const flaky: FlakyObservation = {
    command: ["pnpm", "test"],
    runs: 3,
    runsWithResults: 3,
    failedRuns: 0,
    unparsedRuns: 0,
    tests: {},
    flaky: [],
    alwaysFailing: [],
    totalTestRuns: 0
  };
  const prChecks: PrChecksObservation = {
    available: true,
    branch: `nightshift/${NIGHT}`,
    pr: null,
    checks: [],
    summary: { pass: 0, fail: 0, pending: 0, skipping: 0, cancel: 0, unknown: 0 },
    note: "no open PR yet"
  };
  const sonar = {
    available: true,
    gate: { status: "OK", failedConditions: [] },
    issues: { total: 0, topFiles: [] }
  } as unknown as SonarObservation;
  return {
    deps: async () => deps,
    docsDrift: async () => docs,
    flaky: async () => flaky,
    prChecks: async () => prChecks,
    sonar: async () => sonar
  };
}

interface Run {
  code: number;
  out: string;
  err: string;
  cfg: Config;
  calls: ExecCall[];
}

interface Harness {
  tmp: string;
  cfg: Config;
  calls: ExecCall[];
  deps: CliDeps;
  run(argv: string[]): Promise<Run>;
}

function harness(tmp: string, extra: CliDeps = {}): Harness {
  const cfg = loadConfig({ env: { NP_HOME: tmp } });
  const fake = createFakeExec([
    { match: (cmd) => cmd === "pnpm", result: { stdout: "11.1.2\n" } },
    { match: (cmd) => cmd === "gh", result: { stdout: "Logged in\n" } },
    { match: (cmd, args) => cmd === cfg.tirionBin && args[0] === "--version", result: { stdout: "tirion 0.9.1\n" } },
    { match: (cmd, args) => cmd === cfg.tirionBin && args[0] === "vortex", result: { code: 1, stdout: "Vortex is off\n" } },
    { match: (cmd) => cmd === "pmset", result: { stdout: "Now drawing from 'AC Power'\n" } },
    { match: (cmd) => cmd === "ioreg", result: { stdout: '| |   "AppleClamshellState" = No\n' } }
  ]);
  const deps: CliDeps = {
    cfg,
    exec: fake.exec,
    env: { NP_HOME: tmp, NP_ANTHROPIC_API_KEY: "key-value-123456" },
    fetch: (async () => new Response('{"status":"UP"}')) as typeof fetch,
    nodeVersion: "v26.11.1",
    observers: plainObservers(),
    flakyRuns: 1,
    now: () => new Date("2026-12-17T20:00:00Z"),
    ...extra
  };
  return {
    tmp,
    cfg,
    calls: fake.calls,
    deps,
    async run(argv) {
      let out = "";
      let err = "";
      const code = await main(argv, { out: (t) => (out += t), err: (t) => (err += t) }, deps);
      return { code, out, err, cfg, calls: fake.calls };
    }
  };
}

async function withHarness(body: (h: Harness) => Promise<void>, extra: CliDeps = {}): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    await body(harness(tmp, extra));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const stateDir = (h: Harness): string => join(h.cfg.stateDir, NIGHT);

test("doctor prints the lines and returns 0 with only a todo item", async () => {
  await withHarness(async (h) => {
    mkdirSync(h.cfg.cloneDir, { recursive: true });
    const git = createFakeExec([
      { match: (cmd, args) => cmd === "git" && args.includes("--abbrev-ref"), result: { stdout: "main\n" } },
      { match: (cmd, args) => cmd === "git" && args.includes("--short"), result: { stdout: "abc1234\n" } },
      { match: (cmd) => cmd === "git", result: { stdout: "" } },
      { match: () => true, result: {} }
    ]);
    const base = h.deps.exec;
    assert.ok(base);
    h.deps.exec = {
      run: (cmd, args, options) => (cmd === "git" ? git.exec.run(cmd, args, options) : base.run(cmd, args, options))
    };
    const result = await h.run(["doctor"]);
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /^ok {4}node: v26\.11\.1$/m);
    assert.match(result.out, /^todo {2}vortex: not connected: Vortex is off$/m);
    assert.match(result.out, /, 0 fail\n$/);
  });
});

test("doctor returns 1 when a check fails", async () => {
  await withHarness(async (h) => {
    const result = await h.run(["doctor"]);
    assert.equal(result.code, 1);
    assert.match(result.out, /^fail {2}clone: missing$/m);
  });
});

test("dry round prints the brief, writes the files and skips the publish", async () => {
  await withHarness(async (h) => {
    const result = await h.run(["round", "--night", NIGHT, "--dry-run"]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /Night 2026-12-17-dry round 1/);
    assert.match(result.out, /observations: .*observations-01\.json/);
    assert.ok(result.out.trimEnd().endsWith("\ndry run: publish skipped"));
    assert.ok(existsSync(join(stateDir(h), "observations-01.json")));
    const saved = JSON.parse(readFileSync(join(stateDir(h), "round-01", "checkpoint.json"), "utf8"));
    assert.equal(saved.checkpoint.phase, "finished");
    const log = readFileSync(join(stateDir(h), "run.log"), "utf8");
    assert.match(log, /\[round 1\] dry run started: night 2026-12-17-dry round 1/);
    assert.match(log, /dry run: publish skipped/);
    assert.equal(h.calls.filter((call) => call.cmd === "git" || call.cmd === "gh").length, 0);

    const second = await h.run(["round", "--night", NIGHT, "--dry-run"]);
    assert.equal(second.code, 0, second.err);
    assert.ok(existsSync(join(stateDir(h), "observations-02.json")));
  });
});

test("dry round takes --round and prints JSON with --json", async () => {
  await withHarness(async (h) => {
    const result = await h.run(["round", "--night", NIGHT, "--dry-run", "--round", "5", "--json"]);
    assert.equal(result.code, 0, result.err);
    assert.ok(existsSync(join(stateDir(h), "observations-05.json")));
    const jsonText = result.out.slice(0, result.out.indexOf("\nobservations: "));
    const parsed = JSON.parse(jsonText);
    assert.equal(parsed.round, 5);
    assert.ok("deps" in parsed);
    assert.ok(result.out.trimEnd().endsWith("dry run: publish skipped"));
  });
});

test("an observer that throws shows as unavailable and the exit is 0", async () => {
  const observers = {
    ...plainObservers(),
    deps: async (): Promise<DepsObservation> => {
      throw new Error("pnpm exploded");
    }
  };
  await withHarness(
    async (h) => {
      const result = await h.run(["round", "--night", NIGHT, "--dry-run"]);
      assert.equal(result.code, 0, result.err);
      assert.match(result.out, /unavailable: pnpm exploded/);
    },
    { observers }
  );
});

test("the saved checkpoint holds no secret and no home path", async () => {
  const observers = {
    ...plainObservers(),
    deps: async (): Promise<DepsObservation> => {
      throw new Error(`reason with ${SECRET}`);
    }
  };
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  const savedHome = process.env.HOME;
  // os.homedir() reads HOME, so the temp folder stands in for the home folder.
  process.env.HOME = tmp;
  const fakeHome = homedir();
  try {
    const h = harness(tmp, { observers });
    h.deps.env = { ...h.deps.env, SONAR_TOKEN: SECRET };
    const result = await h.run(["round", "--night", NIGHT, "--dry-run"]);
    assert.equal(result.code, 0, result.err);
    const checkpoint = readFileSync(join(stateDir(h), "round-01", "checkpoint.json"), "utf8");
    assert.ok(!checkpoint.includes(SECRET));
    assert.ok(!checkpoint.includes(fakeHome));
    assert.ok(checkpoint.includes("~"));
    assert.ok(result.out.includes(`observations: ${join(stateDir(h), "observations-01.json")}\n`));
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("usage errors exit 2", async () => {
  await withHarness(async (h) => {
    const none = await h.run([]);
    assert.equal(none.code, 2);
    assert.match(none.out, /usage:/);
    const unknown = await h.run(["bogus"]);
    assert.equal(unknown.code, 2);
    assert.match(unknown.err, /unknown command bogus/);
    assert.match(unknown.err, /usage:/);
    const noDry = await h.run(["round", "--night", NIGHT]);
    assert.equal(noDry.code, 1);
    assert.match(noDry.err, /not a git clone/);
    assert.doesNotMatch(noDry.err, /only --dry-run is built so far/);
    const noNight = await h.run(["round", "--dry-run"]);
    assert.equal(noNight.code, 2);
    const badNight = await h.run(["round", "--night", "nope", "--dry-run"]);
    assert.equal(badNight.code, 2);
    assert.match(badNight.err, /night id must look like/);
    for (const bad of ["0", "-1", "x", "1.5"]) {
      const badRound = await h.run(["round", "--night", NIGHT, "--dry-run", "--round", bad]);
      assert.equal(badRound.code, 2, `--round ${bad}`);
    }
    const flag = await h.run(["round", "--night", NIGHT, "--dry-run", "--nope"]);
    assert.equal(flag.code, 2);
    assert.ok(!existsSync(stateDir(h)));
  });
});

test("commands that are not built yet exit 2", async () => {
  await withHarness(async (h) => {
    for (const name of ["status"]) {
      const result = await h.run([name]);
      assert.equal(result.code, 2, name);
      assert.match(result.err, new RegExp(`${name}: not built yet`));
    }
  });
});

test("--help and -h print usage and exit 0", async () => {
  await withHarness(async (h) => {
    for (const flag of ["--help", "-h"]) {
      const result = await h.run([flag]);
      assert.equal(result.code, 0);
      assert.match(result.out, /usage:/);
      assert.equal(result.err, "");
    }
  });
});

test("a secret in a failing doctor check is not printed", async () => {
  await withHarness(async (h) => {
    h.deps.env = { ...h.deps.env, SONAR_TOKEN: SECRET };
    h.deps.exec = {
      run: async () => {
        throw new Error(`boom with ${SECRET}`);
      }
    };
    const result = await h.run(["doctor"]);
    assert.equal(result.code, 1);
    assert.match(result.out, /boom with \[secret\]/);
    assert.ok(!result.out.includes(SECRET));
    assert.ok(!result.err.includes(SECRET));
  });
});

test("an error outside observe is printed as error: with the secret masked", async () => {
  await withHarness(async (h) => {
    h.deps.env = { ...h.deps.env, SONAR_TOKEN: SECRET };
    h.deps.cfg = {
      ...h.cfg,
      get stateDir(): string {
        throw new Error(`state failed ${SECRET}`);
      }
    };
    const result = await h.run(["round", "--night", NIGHT, "--dry-run"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /^error: state failed \[secret\]\n$/);
    assert.ok(!result.err.includes(SECRET));
  });
});

test("a dry run while the shift lock is held exits 3 and writes nothing", async () => {
  await withHarness(async (h) => {
    const held = acquireLock(shiftLockPath(h.cfg), { night: "other" });
    try {
      const blocked = await h.run(["round", "--night", NIGHT, "--dry-run"]);
      assert.equal(blocked.code, 3);
      assert.match(blocked.err, /^shift already running \(pid \d+ since .+\)\n$/);
      assert.ok(!existsSync(stateDir(h)));
    } finally {
      held.release();
    }
    const result = await h.run(["round", "--night", NIGHT, "--dry-run"]);
    assert.equal(result.code, 0, result.err);
    assert.ok(!existsSync(shiftLockPath(h.cfg)));
  });
});

test("a stale lock is taken over and the dry run logs it", async () => {
  await withHarness(async (h) => {
    const pid = spawnSync(process.execPath, ["-e", ""]).pid;
    assert.ok(pid !== undefined);
    writeFileSync(shiftLockPath(h.cfg), JSON.stringify({ pid, startedAt: new Date().toISOString(), night: "old" }));
    const result = await h.run(["round", "--night", NIGHT, "--dry-run"]);
    assert.equal(result.code, 0, result.err);
    const log = readFileSync(join(stateDir(h), "run.log"), "utf8");
    assert.ok(log.includes(`stale lock from pid ${pid}`));
  });
});
