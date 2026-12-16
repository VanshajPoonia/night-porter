import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { ExecResult } from "../src/exec.ts";
import { observeFlaky, parseTestOutput, summarizeFlaky } from "../src/observe/flaky.ts";
import { createFakeExec, type ScriptEntry } from "./support/fake-exec.ts";

const FIXTURE = readFileSync(new URL("./fixtures/spool-test-output.txt", import.meta.url), "utf8");
const FAILING_FIXTURE = readFileSync(
  fileURLToPath(new URL("./fixtures/node-test-failing-stdout.txt", import.meta.url)),
  "utf8"
);
const FAILING_MARKER = "✖ failing tests:";
// Everything before the failure report block, which holds the summary lines.
const FAILING_HEAD = FAILING_FIXTURE.slice(0, FAILING_FIXTURE.indexOf(FAILING_MARKER));
const FAILING_BLOCK = FAILING_FIXTURE.slice(FAILING_FIXTURE.indexOf(FAILING_MARKER));
const PASSING_HEAD = FAILING_HEAD.replace(/^✖ always wrong .*$/mu, "✔ always wrong (0.5ms)");
const COMMAND = ["pnpm", "test"];

// Each run answers with the next entry: entry i matches only on call i.
function sequencedRuns(outputs: Partial<ExecResult>[]) {
  let next = 0;
  const script: ScriptEntry[] = outputs.map((result, index) => ({
    match: () => {
      if (index !== next) return false;
      next += 1;
      return true;
    },
    result
  }));
  return createFakeExec(script);
}

async function withCloneDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("parseTestOutput reads the real Spool fixture", () => {
  const outcomes = parseTestOutput(FIXTURE);
  assert.equal(outcomes.length, 32);
  assert.ok(outcomes.every((outcome) => outcome.ok));
  assert.equal(outcomes[0].name, "nothing changed, nothing reported, even days later");
});

test("parseTestOutput ignores nested spec lines and counts failing top level lines", () => {
  const text = [
    "✔ top passes (1.5ms)",
    "✖ top fails (2ms)",
    "  ✖ nested child (1ms)",
    "  ✔ nested ok (1ms)",
    "✖ suite with failing child (3ms)",
    "▶ header",
    "ℹ tests 3"
  ].join("\n");
  assert.deepEqual(parseTestOutput(text), [
    { name: "top passes", ok: true },
    { name: "top fails", ok: false },
    { name: "suite with failing child", ok: false }
  ]);
});

test("parseTestOutput reads TAP and skips SKIP, TODO and YAML blocks", () => {
  const text = [
    "ok 1 - alpha",
    "not ok 2 - beta",
    "  ---",
    "  duration_ms: 1",
    "  ...",
    "ok 3 - gamma # SKIP",
    "ok 4 - delta # TODO later",
    "ok 5 - epsilon # Subtest",
    "  ok 6 - indented"
  ].join("\n");
  assert.deepEqual(parseTestOutput(text), [
    { name: "alpha", ok: true },
    { name: "beta", ok: false },
    { name: "epsilon", ok: true }
  ]);
});

test("parseTestOutput stops at the failure report block of the spec reporter", () => {
  assert.deepEqual(parseTestOutput(FAILING_FIXTURE), [
    { name: "adds numbers", ok: true },
    { name: "always wrong", ok: false }
  ]);
});

test("parseTestOutput returns nothing for empty text or summary-only lines", () => {
  assert.deepEqual(parseTestOutput(""), []);
  assert.deepEqual(parseTestOutput("ℹ tests 32\nℹ pass 32"), []);
});

test("observeFlaky over three runs of the real fixture finds no flaky tests", async () => {
  await withCloneDir(async (dir) => {
    const fake = createFakeExec([{ match: (cmd) => cmd === "pnpm", result: { stdout: FIXTURE } }]);
    const obs = await observeFlaky(fake.exec, { cloneDir: dir, command: COMMAND, runs: 3 });
    assert.deepEqual(obs.flaky, []);
    assert.equal(obs.runsWithResults, 3);
    assert.equal(obs.totalTestRuns, 96);
    assert.equal(fake.calls.length, 3);
    assert.equal(fake.calls[0].options?.cwd, dir);
    assert.equal(summarizeFlaky(obs), "0 flaky in 96 test runs (3 runs of 32 tests)");
  });
});

test("observeFlaky lists a test that flips between runs as flaky", async () => {
  await withCloneDir(async (dir) => {
    const fake = sequencedRuns([
      { stdout: "✔ flip (1ms)\n✔ steady (1ms)", code: 0 },
      { stdout: "✖ flip (1ms)\n✔ steady (1ms)", code: 1 },
      { stdout: "✔ flip (1ms)\n✔ steady (1ms)", code: 0 }
    ]);
    const obs = await observeFlaky(fake.exec, { cloneDir: dir, command: COMMAND, runs: 3 });
    assert.deepEqual(obs.flaky, ["flip"]);
    assert.deepEqual(obs.tests.flip, { pass: 2, fail: 1 });
    assert.equal(obs.failedRuns, 1);
    assert.equal(summarizeFlaky(obs), "1 flaky test in 6 test runs: flip");
  });
});

test("observeFlaky puts a test that always fails in alwaysFailing, not flaky", async () => {
  await withCloneDir(async (dir) => {
    const fake = sequencedRuns([
      { stdout: "✖ broken (1ms)\n✔ fine (1ms)", code: 1 },
      { stdout: "✖ broken (1ms)\n✔ fine (1ms)", code: 1 }
    ]);
    const obs = await observeFlaky(fake.exec, { cloneDir: dir, command: COMMAND, runs: 2 });
    assert.deepEqual(obs.alwaysFailing, ["broken"]);
    assert.deepEqual(obs.flaky, []);
  });
});

test("observeFlaky counts a compile error run as unparsed and failed", async () => {
  await withCloneDir(async (dir) => {
    const fake = sequencedRuns([
      { stdout: "✔ a (1ms)", code: 0 },
      { stdout: "error TS2322", code: 2 }
    ]);
    const obs = await observeFlaky(fake.exec, { cloneDir: dir, command: COMMAND, runs: 2 });
    assert.equal(obs.unparsedRuns, 1);
    assert.equal(obs.failedRuns, 1);
    assert.equal(obs.runsWithResults, 1);
    assert.ok(summarizeFlaky(obs).endsWith("1 of 2 runs gave no test results."));
  });
});

test("observeFlaky keeps the parsed lines of a timed out run", async () => {
  await withCloneDir(async (dir) => {
    const fake = sequencedRuns([{ stdout: "✔ slow (1ms)\n✔ fast (1ms)", code: 124, timedOut: true }]);
    const obs = await observeFlaky(fake.exec, { cloneDir: dir, command: COMMAND, runs: 1 });
    assert.equal(obs.totalTestRuns, 2);
    assert.equal(obs.runsWithResults, 1);
    assert.equal(obs.failedRuns, 1);
  });
});

function assertAlwaysWrongFlaky(obs: Awaited<ReturnType<typeof observeFlaky>>): void {
  assert.deepEqual(obs.tests["always wrong"], { pass: 2, fail: 1 });
  assert.deepEqual(obs.flaky, ["always wrong"]);
  assert.deepEqual(obs.alwaysFailing, []);
  assert.equal(obs.tests["failing tests:"], undefined);
  assert.equal(obs.failedRuns, 1);
  assert.equal(obs.totalTestRuns, 6);
}

test("observeFlaky does not count the failure report block of a failing run", async () => {
  await withCloneDir(async (dir) => {
    const fake = sequencedRuns([
      { stdout: FAILING_FIXTURE, code: 1 },
      { stdout: PASSING_HEAD, code: 0 },
      { stdout: PASSING_HEAD, code: 0 }
    ]);
    const obs = await observeFlaky(fake.exec, { cloneDir: dir, command: COMMAND, runs: 3 });
    assertAlwaysWrongFlaky(obs);
  });
});

test("observeFlaky parses a failure report block on stderr on its own", async () => {
  await withCloneDir(async (dir) => {
    const headLines = FAILING_HEAD.split("\n").slice(0, 2).join("\n");
    const fake = sequencedRuns([
      { stdout: headLines, stderr: FAILING_BLOCK, code: 1 },
      { stdout: PASSING_HEAD, code: 0 },
      { stdout: PASSING_HEAD, code: 0 }
    ]);
    const obs = await observeFlaky(fake.exec, { cloneDir: dir, command: COMMAND, runs: 3 });
    assertAlwaysWrongFlaky(obs);
  });
});

test("observeFlaky still counts a passing line on stderr after a failure block on stdout", async () => {
  await withCloneDir(async (dir) => {
    const fake = sequencedRuns([{ stdout: FAILING_FIXTURE, stderr: "✔ from stderr (1ms)", code: 1 }]);
    const obs = await observeFlaky(fake.exec, { cloneDir: dir, command: COMMAND, runs: 1 });
    assert.deepEqual(obs.tests["from stderr"], { pass: 1, fail: 0 });
    assert.deepEqual(obs.tests["always wrong"], { pass: 0, fail: 1 });
    assert.equal(obs.totalTestRuns, 3);
  });
});

test("observeFlaky rejects an invalid run count or an empty command", async () => {
  const fake = createFakeExec([]);
  await assert.rejects(observeFlaky(fake.exec, { cloneDir: ".", command: COMMAND, runs: 0 }), Error);
  await assert.rejects(observeFlaky(fake.exec, { cloneDir: ".", command: COMMAND, runs: 1.5 }), Error);
  await assert.rejects(observeFlaky(fake.exec, { cloneDir: ".", command: [], runs: 1 }), Error);
  assert.equal(fake.calls.length, 0);
});

test("parseTestOutput stays fast on hostile spec lines", () => {
  const timed = (text: string) => {
    const started = performance.now();
    const outcomes = parseTestOutput(text);
    return { outcomes, elapsed: performance.now() - started };
  };
  const padded = timed("✔ " + " ".repeat(50000) + "x");
  assert.deepEqual(padded.outcomes, [{ name: "x", ok: true }]);
  assert.ok(padded.elapsed < 500, `took ${padded.elapsed} ms`);
  const blank = timed("✔ " + " ".repeat(50000));
  assert.deepEqual(blank.outcomes, []);
  assert.ok(blank.elapsed < 500, `took ${blank.elapsed} ms`);
  const words = timed("✔ " + "a ".repeat(25000));
  assert.equal(words.outcomes.length, 1);
  assert.ok(words.elapsed < 500, `took ${words.elapsed} ms`);
});

test("parseTestOutput cuts the timing suffix and the padding", () => {
  assert.deepEqual(parseTestOutput("✔ name (12.5ms)"), [{ name: "name", ok: true }]);
  assert.deepEqual(parseTestOutput("✔ (1ms)"), [{ name: "(1ms)", ok: true }]);
  assert.deepEqual(parseTestOutput("✖ a b  "), [{ name: "a b", ok: false }]);
  assert.deepEqual(parseTestOutput("✔   spaced (3ms)  "), [{ name: "spaced", ok: true }]);
  assert.deepEqual(parseTestOutput("✔ "), []);
  assert.deepEqual(parseTestOutput("✔   "), []);
});

test("observeFlaky lists flaky tests in code unit order", async () => {
  const fake = sequencedRuns([
    { stdout: "✔ b\n✖ a\n✔ B\n✖ [x]\n" },
    { stdout: "✖ b\n✔ a\n✖ B\n✔ [x]\n" }
  ]);
  const obs = await observeFlaky(fake.exec, { cloneDir: ".", command: COMMAND, runs: 2 });
  assert.deepEqual(obs.flaky, ["B", "[x]", "a", "b"]);
});
