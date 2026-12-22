import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("../scripts/plug-test.sh", import.meta.url));
const NIGHT = "2026-12-18-dry";
const FIRST_RUN_LINES = ["[round 1] job_1 doc-fix committed", "[round 1] job_2 dep-bump started"];
const SECOND_RUN_LINES = [
  "[round 1] resuming round 1 from checkpoint: done [input, observe, plan, job_1], next [job_2]",
  "[round 1] job_1 already done (sha abc1234), skipped"
];

interface Fixture {
  dir: string;
  runs: string;
  state: string;
  clone: string;
  counter: string;
  fake: string;
}

interface Outcome {
  status: number | null;
  stdout: string;
}

function git(clone: string, ...args: string[]): void {
  execFileSync("git", ["-C", clone, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { stdio: "ignore" });
}

function makeClone(dir: string, trailers: string[]): string {
  const clone = join(dir, "clone");
  mkdirSync(clone);
  execFileSync("git", ["-C", clone, "init", "-q"], { stdio: "ignore" });
  trailers.forEach((trailer, index) => {
    writeFileSync(join(clone, `file${index}.txt`), `${index}\n`);
    git(clone, "add", ".");
    git(clone, "commit", "-q", "-m", `change ${index}\n\nNightshift-Job: ${trailer}`);
  });
  return clone;
}

function appendLines(runs: string, lines: string[]): string {
  const target = join(runs, NIGHT, "run.log");
  const body = lines.map((line) => `echo '2026-12-18T01:00:00+05:30 ${line}' >> "${target}"`);
  return [`mkdir -p "${join(runs, NIGHT)}"`, ...body].join("\n");
}

function makeFixture(options: { trailers?: string[]; neverLogJob2?: boolean; secondLines?: string[] } = {}): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "plug-test-"));
  const runs = join(dir, "runs");
  const state = join(dir, "work", "state");
  mkdirSync(runs);
  mkdirSync(join(dir, "work"));
  const counter = join(dir, "counter");
  const fake = join(dir, "fake-np.sh");
  const first = options.neverLogJob2 === true ? appendLines(runs, ["[round 1] job_1 doc-fix committed"]) : `${appendLines(runs, FIRST_RUN_LINES)}\nsleep 60`;
  const body = [
    "#!/bin/bash",
    `if [ ! -e "${counter}" ]; then`,
    `  echo 1 > "${counter}"`,
    first,
    "else",
    appendLines(runs, options.secondLines ?? SECOND_RUN_LINES),
    "fi",
    "exit 0",
    ""
  ].join("\n");
  writeFileSync(fake, body);
  chmodSync(fake, 0o755);
  const clone = makeClone(dir, options.trailers ?? ["job_1", "job_2"]);
  return { dir, runs, state, clone, counter, fake };
}

function runScript(fixture: Fixture, id: string): Outcome {
  const result = spawnSync("bash", [script, id], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      NP_CMD: fixture.fake,
      NP_RUNS: fixture.runs,
      NP_STATE: fixture.state,
      NP_CLONE: fixture.clone,
      PLUG_WAIT: "20"
    }
  });
  return { status: result.status, stdout: result.stdout };
}

function leftovers(fixture: Fixture): string {
  const result = spawnSync("pgrep", ["-f", fixture.fake], { encoding: "utf8" });
  return result.stdout.trim();
}

function withFixture(options: { trailers?: string[]; neverLogJob2?: boolean; secondLines?: string[] }, body: (fixture: Fixture) => void): void {
  const fixture = makeFixture(options);
  try {
    body(fixture);
    assert.equal(leftovers(fixture), "");
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
}

test("the plug is pulled during job_2 and the night resumes", { timeout: 90_000 }, () => {
  withFixture({}, (fixture) => {
    const outcome = runScript(fixture, NIGHT);
    assert.equal(outcome.status, 0, outcome.stdout);
    assert.match(outcome.stdout, /plug pulled during job_2/);
    assert.match(outcome.stdout, /survivors in the group: 0/);
    assert.match(outcome.stdout, /plug test ok/);
  });
});

test("an id without -dry is refused and starts nothing", { timeout: 30_000 }, () => {
  withFixture({}, (fixture) => {
    const outcome = runScript(fixture, "2026-12-18");
    assert.equal(outcome.status, 2);
    assert.equal(existsSync(fixture.counter), false);
  });
});

test("a night that already has state is refused", { timeout: 30_000 }, () => {
  withFixture({}, (fixture) => {
    mkdirSync(join(fixture.state, NIGHT), { recursive: true });
    const outcome = runScript(fixture, NIGHT);
    assert.equal(outcome.status, 2);
    assert.equal(existsSync(fixture.counter), false);
  });
});

test("a shift.lock next to the state folder stops the script", { timeout: 30_000 }, () => {
  withFixture({}, (fixture) => {
    writeFileSync(join(fixture.state, "..", "shift.lock"), "{}");
    const outcome = runScript(fixture, NIGHT);
    assert.equal(outcome.status, 4);
    assert.equal(existsSync(fixture.counter), false);
  });
});

test("a round that finishes before job_2 starts exits 3", { timeout: 60_000 }, () => {
  withFixture({ neverLogJob2: true }, (fixture) => {
    const outcome = runScript(fixture, NIGHT);
    assert.equal(outcome.status, 3, outcome.stdout);
    assert.match(outcome.stdout, /nothing to pull/);
  });
});

test("a Nightshift-Job trailer that appears twice fails the check", { timeout: 90_000 }, () => {
  withFixture({ trailers: ["job_1", "job_1"] }, (fixture) => {
    const outcome = runScript(fixture, NIGHT);
    assert.equal(outcome.status, 1, outcome.stdout);
    assert.match(outcome.stdout, /plug test FAILED/);
  });
});

test("a resume that shows job_1 done passes without an already done line", { timeout: 90_000 }, () => {
  const secondLines = [SECOND_RUN_LINES[0] ?? ""];
  withFixture({ secondLines }, (fixture) => {
    const outcome = runScript(fixture, NIGHT);
    assert.equal(outcome.status, 0, outcome.stdout);
    assert.match(outcome.stdout, /plug test ok/);
  });
});

test("a resume that does not list job_1 as done fails the check", { timeout: 90_000 }, () => {
  const secondLines = ["[round 1] resuming round 1 from checkpoint: done [input, observe], next [job_1]"];
  withFixture({ secondLines }, (fixture) => {
    const outcome = runScript(fixture, NIGHT);
    assert.equal(outcome.status, 1, outcome.stdout);
    assert.match(outcome.stdout, /plug test FAILED/);
  });
});
