import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import { formatIst } from "../src/runlog.ts";
import { formatDuration, formatVerdict, verifyLog } from "../src/verifyLog.ts";

const START = new Date("2026-12-17T00:00:00+05:30");

function line(minutes: number, text: string, round?: number): string {
  const ts = new Date(START.getTime() + minutes * 60_000);
  const tag = round === undefined ? "[shift]" : `[round ${round}]`;
  return `${formatIst(ts)} ${tag} ${text}`;
}

function heartbeats(offsets: number[]): string {
  return `${offsets.map((minutes) => line(minutes, "heartbeat")).join("\n")}\n`;
}

function range(from: number, to: number, step = 10): number[] {
  const out: number[] = [];
  for (let minutes = from; minutes <= to; minutes += step) out.push(minutes);
  return out;
}

test("exactly 6 hours with heartbeats 10 minutes apart is ok", () => {
  const verdict = verifyLog(heartbeats(range(0, 360)));
  assert.equal(verdict.ok, true, verdict.reasons.join("; "));
  assert.equal(verdict.lines, 37);
  const text = formatVerdict(verdict);
  assert.match(text, /^span: 6h00m$/m);
  assert.match(text, /^longest gap: 10m \(/m);
  assert.match(text, /^verdict: ok$/m);
});

test("5 hours 59 minutes is not ok", () => {
  const text = formatVerdict(verifyLog(heartbeats([...range(0, 350), 359])));
  assert.match(text, /^verdict: not ok: span 5h59m is under 6h00m$/m);
});

test("a 26 minute gap in a 7 hour log is not ok", () => {
  const offsets = [...range(0, 200), 226, ...range(236, 426)];
  const text = formatVerdict(verifyLog(heartbeats(offsets)));
  assert.match(text, /^verdict: not ok: longest gap 26m is over 25m \(/m);
});

test("a 25 minute gap in a 7 hour log is ok", () => {
  const offsets = [...range(0, 200), 225, ...range(235, 425)];
  const verdict = verifyLog(heartbeats(offsets));
  assert.equal(verdict.ok, true, verdict.reasons.join("; "));
  assert.equal(verdict.longestGapMs, 25 * 60_000);
});

test("resume lines are counted", () => {
  const resume = "resuming round 4 from checkpoint: done [input], next [observe]";
  const text = heartbeats(range(0, 60)) + `${line(65, resume, 4)}\n${line(70, resume, 4)}\n`;
  assert.equal(verifyLog(text).resumes, 2);
});

test("woke after lines are counted", () => {
  const text = heartbeats(range(0, 60)) + `${line(65, "woke after 5m")}\n${line(70, "woke after 5m")}\n`;
  const verdict = verifyLog(text);
  assert.equal(verdict.wakes, 2);
  assert.match(formatVerdict(verdict), /^wakes: 2$/m);
});

test("a log with no woke after lines has zero wakes", () => {
  const verdict = verifyLog(heartbeats(range(0, 60)));
  assert.equal(verdict.wakes, 0);
  assert.match(formatVerdict(verdict), /^wakes: 0$/m);
});

test("wakes is printed right after resumes", () => {
  const text = formatVerdict(verifyLog(heartbeats(range(0, 60)))).split("\n");
  const at = text.indexOf("resumes: 0");
  assert.equal(text[at + 1], "wakes: 0");
});

test("a garbage line and a UTC line are ignored and do not break the result", () => {
  const text = `${heartbeats(range(0, 360))}garbage line\n2026-12-17T01:00:00Z [shift] utc line\n`;
  const verdict = verifyLog(text);
  assert.equal(verdict.ignored, 2);
  assert.equal(verdict.ok, true, verdict.reasons.join("; "));
});

test("empty text is not ok and shows none for the first line", () => {
  const verdict = verifyLog("");
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.reasons, ["fewer than two log lines"]);
  const text = formatVerdict(verdict);
  assert.match(text, /^first: none$/m);
  assert.match(text, /^longest gap: none$/m);
});

test("formatDuration renders whole minutes", () => {
  assert.equal(formatDuration(0), "0m");
  assert.equal(formatDuration(12 * 60_000 + 59_000), "12m");
  assert.equal(formatDuration(7 * 3_600_000 + 2 * 60_000), "7h02m");
});

test("verify-log exits 0 for a qualifying log", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const path = join(tmp, "run.log");
    writeFileSync(path, heartbeats(range(0, 360)));
    let out = "";
    let err = "";
    const code = await main(["verify-log", path], { out: (t) => (out += t), err: (t) => (err += t) });
    assert.equal(code, 0, err);
    assert.match(out, /verdict: ok\n$/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("verify-log exits 1 for a short log", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const path = join(tmp, "run.log");
    writeFileSync(path, heartbeats(range(0, 60)));
    let out = "";
    const code = await main(["verify-log", path], { out: (t) => (out += t), err: () => {} });
    assert.equal(code, 1);
    assert.match(out, /verdict: not ok: span/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("verify-log exits 1 with cannot read for a missing file", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const path = join(tmp, "missing.log");
    let err = "";
    const code = await main(["verify-log", path], { out: () => {}, err: (t) => (err += t) });
    assert.equal(code, 1);
    assert.match(err, /cannot read /);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("verify-log with no path exits 2", async () => {
  let err = "";
  const code = await main(["verify-log"], { out: () => {}, err: (t) => (err += t) });
  assert.equal(code, 2);
  assert.match(err, /verify-log needs one <run.log> path/);
});
