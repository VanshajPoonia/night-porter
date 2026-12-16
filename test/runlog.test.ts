import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createScrubber } from "../src/scrub.ts";
import { createRunLog, formatIst, parseRunLogLine } from "../src/runlog.ts";

const HOME = "/home/porter-tester";
const SECRET = "fake-sonar-token-0002";
const FAKE_NOW = new Date("2026-12-18T20:10:03Z");

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "night-porter-"));
}

test("formatIst renders the IST wall clock with a +05:30 offset", () => {
  assert.equal(formatIst(new Date("1970-01-01T00:00:00Z")), "1970-01-01T05:30:00+05:30");
  assert.equal(formatIst(new Date("2026-12-18T20:10:03Z")), "2026-12-19T01:40:03+05:30");
  assert.equal(formatIst(new Date("2026-12-18T18:29:59Z")), "2026-12-18T23:59:59+05:30");
  assert.equal(formatIst(new Date("2026-12-18T18:30:00Z")), "2026-12-19T00:00:00+05:30");
});

test("line writes the exact format with round or shift", () => {
  const dir = tempDir();
  try {
    const runLog = createRunLog({ dir, scrubber: createScrubber({ env: {}, home: HOME }), now: () => FAKE_NOW });
    runLog.line("job_2 sonar-fix started: 3 issues", 4);
    runLog.line("night begins");
    assert.equal(
      readFileSync(runLog.paths.log, "utf8"),
      "2026-12-19T01:40:03+05:30 [round 4] job_2 sonar-fix started: 3 issues\n" +
        "2026-12-19T01:40:03+05:30 [shift] night begins\n"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fake secret and the home path never reach run.log or events.jsonl", () => {
  const dir = tempDir();
  try {
    const scrubber = createScrubber({ env: { SONAR_TOKEN: SECRET }, home: HOME });
    const runLog = createRunLog({ dir, scrubber, now: () => FAKE_NOW });
    runLog.line(`using ${SECRET} from ${HOME}/night-porter`, 1);
    runLog.event({ kind: "start", token: SECRET, cwd: `${HOME}/repo` });
    const log = readFileSync(runLog.paths.log, "utf8");
    const events = readFileSync(runLog.paths.events, "utf8");
    for (const out of [log, events]) {
      assert.ok(!out.includes(SECRET));
      assert.ok(!out.includes(HOME));
    }
    assert.ok(log.includes("using [secret] from ~/night-porter"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("newlines inside a line text collapse to single spaces", () => {
  const dir = tempDir();
  try {
    const runLog = createRunLog({ dir, scrubber: createScrubber({ env: {}, home: HOME }), now: () => FAKE_NOW });
    runLog.line("one two\nthree\r\nfour\rfive", 2);
    const lines = readFileSync(runLog.paths.log, "utf8").split("\n");
    assert.equal(lines.length, 2);
    assert.equal(lines[0], "2026-12-19T01:40:03+05:30 [round 2] one two three four five");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("event lines are valid JSON, one per line, with an ist ts first", () => {
  const dir = tempDir();
  try {
    const runLog = createRunLog({ dir, scrubber: createScrubber({ env: {}, home: HOME }), now: () => FAKE_NOW });
    runLog.event({ kind: "start", n: 1 });
    runLog.event({ kind: "stop", n: 2 });
    const lines = readFileSync(runLog.paths.events, "utf8").split("\n");
    assert.equal(lines.length, 3);
    assert.equal(lines[2], "");
    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.deepEqual(first, { ts: "2026-12-19T01:40:03+05:30", kind: "start", n: 1 });
    assert.deepEqual(JSON.parse(lines[1]!), { ts: "2026-12-19T01:40:03+05:30", kind: "stop", n: 2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two createRunLog calls on the same dir append and do not truncate", () => {
  const dir = tempDir();
  try {
    const scrubber = createScrubber({ env: {}, home: HOME });
    createRunLog({ dir, scrubber, now: () => FAKE_NOW }).line("first", 1);
    createRunLog({ dir, scrubber, now: () => FAKE_NOW }).line("second", 1);
    const lines = readFileSync(join(dir, "run.log"), "utf8").trimEnd().split("\n");
    assert.deepEqual(lines, [
      "2026-12-19T01:40:03+05:30 [round 1] first",
      "2026-12-19T01:40:03+05:30 [round 1] second"
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseRunLogLine round trips lines written by line", () => {
  const dir = tempDir();
  try {
    const runLog = createRunLog({ dir, scrubber: createScrubber({ env: {}, home: HOME }), now: () => FAKE_NOW });
    runLog.line("job_2 sonar-fix started", 4);
    runLog.line("night begins");
    const [roundLine, shiftLine] = readFileSync(runLog.paths.log, "utf8").trimEnd().split("\n");
    assert.deepEqual(parseRunLogLine(roundLine!), {
      ts: FAKE_NOW,
      round: 4,
      text: "job_2 sonar-fix started"
    });
    assert.deepEqual(parseRunLogLine(shiftLine!), { ts: FAKE_NOW, round: null, text: "night begins" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseRunLogLine returns null for junk", () => {
  assert.equal(parseRunLogLine(""), null);
  assert.equal(parseRunLogLine("not a log line"), null);
  assert.equal(parseRunLogLine("2026-12-19T01:40:03+05:30 round 4 text"), null);
  assert.equal(parseRunLogLine("2026-12-19T01:40:03Z [shift] text"), null);
});
