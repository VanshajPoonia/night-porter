import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createScrubber } from "../src/scrub.ts";
import {
  appendJob,
  appendRound,
  finishedSubjects,
  finishedTonight,
  jobsPath,
  latestByJob,
  readJobs,
  readNightInfo,
  readRounds,
  readTip,
  writeNightInfo,
  writeTip,
  type JobRecord,
  type RoundRecord
} from "../src/journal.ts";

const SECRET = "planted-secret-123456";
const HOME = "/home/fake-user";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "night-porter-"));
}

function scrubber() {
  return createScrubber({ env: { SONAR_TOKEN: SECRET }, home: HOME });
}

function job(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    night: "2026-12-18",
    round: 1,
    slot: 1,
    id: "job_1",
    kind: "dep-bump",
    title: "bump a package",
    subjects: ["package.json"],
    status: "committed",
    reason: null,
    sha: "abc1234",
    checks: [],
    diff: null,
    tirion: null,
    why: null,
    startedAt: "2026-12-18T20:00:00Z",
    endedAt: "2026-12-18T20:05:00Z",
    ...overrides
  };
}

function round(overrides: Partial<RoundRecord> = {}): RoundRecord {
  return {
    night: "2026-12-18",
    round: 1,
    at: "2026-12-18T20:00:00Z",
    planSource: "foreman",
    planNote: null,
    inspector: "ok",
    inspectorNote: null,
    jobs: [{ id: "job_1", status: "committed" }],
    pushed: false,
    pushNote: null,
    prNumber: null,
    ...overrides
  };
}

test("appendJob twice then readJobs round trips both and masks a secret on disk", () => {
  const dir = tempDir();
  try {
    const first = job({ id: "job_1" });
    const second = job({ id: "job_2", status: "failed", reason: `boom ${SECRET} in ${HOME}/x` });
    appendJob(dir, first, scrubber());
    appendJob(dir, second, scrubber());
    const back = readJobs(dir);
    assert.equal(back.length, 2);
    assert.deepEqual(back[0], first);
    assert.equal(back[1].reason, "boom [secret] in ~/x");
    assert.ok(!readFileSync(jobsPath(dir), "utf8").includes(SECRET));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("latestByJob keeps the second record for a repeated id", () => {
  const latest = latestByJob([job({ id: "job_1", status: "failed" }), job({ id: "job_1", status: "committed" })]);
  assert.equal(latest.size, 1);
  assert.equal(latest.get("job_1")?.status, "committed");
});

test("finishedTonight and finishedSubjects count only committed, failed or dropped jobs", () => {
  const records = [
    job({ id: "job_1", status: "committed", subjects: ["a"] }),
    job({ id: "job_2", status: "failed", subjects: ["b", "c"] }),
    job({ id: "job_3", status: "dropped", subjects: ["c"] }),
    job({ id: "job_4", status: "skipped", subjects: ["d"] })
  ];
  assert.deepEqual([...finishedTonight(records)].sort(), ["job_1", "job_2", "job_3"]);
  assert.equal(finishedTonight(records).has("job_4"), false);
  assert.deepEqual([...finishedSubjects(records)].sort(), ["a", "b", "c"]);
});

test("appendRound and readRounds round trip", () => {
  const dir = tempDir();
  try {
    const record = round({ pushed: true, prNumber: 7, jobs: [{ id: "job_1", status: "empty" }] });
    appendRound(dir, record, scrubber());
    assert.deepEqual(readRounds(dir), [record]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readTip is null before writeTip, then returns the sha and writeTip rejects a bad sha", () => {
  const dir = tempDir();
  try {
    assert.equal(readTip(dir), null);
    writeTip(dir, "a".repeat(40));
    assert.equal(readTip(dir), "a".repeat(40));
    assert.throws(() => writeTip(dir, "abc"), Error);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeNightInfo and readNightInfo round trip, and readNightInfo is null on an empty folder", () => {
  const dir = tempDir();
  try {
    assert.equal(readNightInfo(dir), null);
    const info = { night: "2026-12-18", branch: "nightshift/2026-12-18", baseSha: "b".repeat(40), startedAt: "2026-12-18T20:00:00Z" };
    writeNightInfo(dir, info);
    assert.deepEqual(readNightInfo(dir), info);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
