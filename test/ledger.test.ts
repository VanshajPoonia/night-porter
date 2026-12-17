import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runJob } from "../src/jobs/runJob.ts";
import { formatUsd, NightLedger, omegaSpend, tirionSpend } from "../src/ledger.ts";
import { createJobHarness, docsCandidate } from "./support/job-harness.ts";

const CHILD = fileURLToPath(new URL("./support/ledger-child.ts", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/tirion-result.json", import.meta.url));
const NIGHT = "2026-01-02";
const fixedNow = () => new Date("2026-01-02T03:00:00.000Z");

function withTempDir(fn: (dir: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
    try {
      await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test("tirionSpend reads the real fixture", () => {
  const result: unknown = JSON.parse(readFileSync(FIXTURE, "utf8"));
  const entry = tirionSpend(result, "readme", fixedNow);
  assert.equal(entry.source, "tirion");
  assert.equal(entry.micros, 3618);
  assert.equal(entry.sessionId, "sess_2330d6c507f975a2");
  assert.equal(entry.inputTokens, 62794);
  assert.equal(entry.outputTokens, 569);
  assert.equal(entry.model, "claude-haiku-5-5");
  assert.equal(entry.label, "readme");
  assert.equal(entry.at, "2026-01-02T03:00:00.000Z");
});

test("tirionSpend gives unknown cost on odd input without throwing", () => {
  for (const odd of [{}, null, undefined, "text", 42, [], { usage: null }, { usage: {} }, { usage: { session: "x" } }, { usage: { session: { estimated_usd_micros: "3" } } }]) {
    const entry = tirionSpend(odd, "odd", fixedNow);
    assert.equal(entry.micros, null);
  }
  const kept = tirionSpend({ session_id: "sess_1" }, "odd", fixedNow);
  assert.equal(kept.micros, null);
  assert.equal(kept.sessionId, "sess_1");
});

test("omegaSpend rounds to whole micros", () => {
  const entry = omegaSpend(0.0000014, "plan", "m1", { input: 3, output: 4 }, fixedNow);
  assert.equal(entry.micros, 1);
  assert.equal(entry.source, "omega");
  assert.equal(entry.inputTokens, 3);
  assert.equal(omegaSpend(0.1, "plan", "m1").inputTokens, null);
});

test("formatUsd shows four decimals", () => {
  assert.equal(formatUsd(1_500_000), "$1.5000");
  assert.equal(formatUsd(3618), "$0.0036");
});

test(
  "spend survives a killed process and the cap holds on resume",
  withTempDir(async (dir) => {
    const path = join(dir, "night", "ledger.json");
    const child = spawn(process.execPath, [CHILD, path, NIGHT, "2", "1.5"], { stdio: ["ignore", "pipe", "inherit"] });
    const exited = new Promise<NodeJS.Signals | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (_code, signal) => resolve(signal));
    });
    await new Promise<void>((resolve, reject) => {
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        out += chunk;
        if (out.includes("recorded")) resolve();
      });
      void exited.then(() => reject(new Error(`child exited early: ${out}`)));
    });
    child.kill("SIGKILL");
    assert.equal(await exited, "SIGKILL");

    const ledger = NightLedger.open(path, { capUsd: 2, night: NIGHT });
    assert.equal(ledger.spentMicros(), 1_500_000);
    assert.equal(ledger.remainingMicros(), 500_000);
    assert.equal(ledger.canAfford(0.4), true);
    assert.equal(ledger.canAfford(0.6), false);
  })
);

async function killAfterRecorded(path: string): Promise<void> {
  const child = spawn(process.execPath, [CHILD, path, NIGHT, "2", "1.5"], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = new Promise<NodeJS.Signals | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (_code, signal) => resolve(signal));
  });
  await new Promise<void>((resolve, reject) => {
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
      if (out.includes("recorded")) resolve();
    });
    void exited.then(() => reject(new Error(`child exited early: ${out}`)));
  });
  child.kill("SIGKILL");
  assert.equal(await exited, "SIGKILL");
}

function capTo(usd: number): (json: Record<string, unknown>) => void {
  return (json) => {
    json.limits = { ...(json.limits as Record<string, unknown>), tirionCapUsd: usd };
  };
}

test("spend survives a kill and the next job sees what is left", async () => {
  const tight = await createJobHarness({ night: NIGHT, editTarget: capTo(0.6) });
  const enough = await createJobHarness({ night: NIGHT, editTarget: capTo(0.5) });
  try {
    for (const h of [tight, enough]) {
      await killAfterRecorded(join(h.dir, "ledger.json"));
      h.writePlan(1, [docsCandidate()]);
    }
    const reopened = NightLedger.open(join(tight.dir, "ledger.json"), { capUsd: 2, night: NIGHT });
    assert.equal(reopened.remainingMicros(), 500_000);
    const skipped = await runJob({ ...tight.ctx(), ledger: reopened }, 1);
    assert.equal(skipped.status, "skipped");
    assert.ok(skipped.reason?.startsWith("night spend cap: $0.5000 left"));
    assert.equal(tight.tirion.inputs.length, 0);
    const again = NightLedger.open(join(enough.dir, "ledger.json"), { capUsd: 2, night: NIGHT });
    await runJob({ ...enough.ctx(), ledger: again }, 1);
    assert.equal(enough.tirion.inputs.length, 1);
  } finally {
    tight.cleanup();
    enough.cleanup();
  }
});

test(
  "saves are atomic and a leftover tmp file is ignored",
  withTempDir((dir) => {
    const path = join(dir, "ledger.json");
    writeFileSync(`${path}.tmp`, "{ half written");
    const ledger = NightLedger.open(path, { capUsd: 2, night: NIGHT });
    assert.equal(ledger.entries().length, 0);
    ledger.record(omegaSpend(0.25, "a", "m1", undefined, fixedNow));
    assert.equal(existsSync(`${path}.tmp`), false);
    const saved: unknown = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(saved, { night: NIGHT, capMicros: 2_000_000, entries: ledger.entries() });
    assert.equal(NightLedger.open(path, { capUsd: 2, night: NIGHT }).spentMicros(), 250_000);
  })
);

test(
  "a ledger from another night is refused",
  withTempDir((dir) => {
    const path = join(dir, "ledger.json");
    NightLedger.open(path, { capUsd: 2, night: NIGHT }).record(omegaSpend(0.1, "a", "m1"));
    assert.throws(() => NightLedger.open(path, { capUsd: 2, night: "2026-01-03" }), /2026-01-02/);
  })
);

test(
  "a corrupt ledger throws and is left untouched",
  withTempDir((dir) => {
    const path = join(dir, "ledger.json");
    for (const content of ["{ not json", "[]", JSON.stringify({ night: NIGHT, entries: [{ micros: "x" }] })]) {
      writeFileSync(path, content);
      assert.throws(() => NightLedger.open(path, { capUsd: 2, night: NIGHT }), (error: unknown) => error instanceof Error && error.message.includes(path));
      assert.equal(readFileSync(path, "utf8"), content);
    }
  })
);

test(
  "unknown costs are counted and the margin makes canAfford stricter",
  withTempDir((dir) => {
    const ledger = NightLedger.open(join(dir, "ledger.json"), { capUsd: 2, night: NIGHT });
    ledger.record(omegaSpend(1, "a", "m1"));
    ledger.record(tirionSpend({}, "b", fixedNow));
    ledger.record(tirionSpend(null, "c", fixedNow));
    assert.equal(ledger.unknownCount(), 2);
    assert.equal(ledger.spentMicros(), 1_000_000);
    assert.equal(ledger.canAfford(0.9), true);
    assert.equal(ledger.canAfford(0.9, 0.05), true);
    assert.equal(ledger.canAfford(0.9, 0.1), false);
    assert.equal(ledger.canAfford(0.5, 0.3), false);
  })
);

test(
  "byModel and omegaInitialSpend sum entries",
  withTempDir((dir) => {
    const ledger = NightLedger.open(join(dir, "ledger.json"), { capUsd: 2, night: NIGHT });
    ledger.record(omegaSpend(0.25, "a", "m1", { input: 100, output: 10 }));
    ledger.record(omegaSpend(0.5, "b", "m1", { input: 200, output: 20 }));
    ledger.record(omegaSpend(0.125, "c", "m2", { input: 1, output: 2 }));
    ledger.record(tirionSpend(JSON.parse(readFileSync(FIXTURE, "utf8")), "t", fixedNow));
    const models = ledger.byModel();
    assert.deepEqual(models.m1, { micros: 750_000, inputTokens: 300, outputTokens: 30, calls: 2 });
    assert.deepEqual(models.m2, { micros: 125_000, inputTokens: 1, outputTokens: 2, calls: 1 });
    assert.equal(models["claude-haiku-5-5"]?.micros, 3618);
    assert.deepEqual(ledger.omegaInitialSpend(), { inputTokens: 301, outputTokens: 32, totalTokens: 333, usd: 0.875 });
  })
);

test(
  "money math is integer micros",
  withTempDir((dir) => {
    const ledger = NightLedger.open(join(dir, "ledger.json"), { capUsd: 2, night: NIGHT });
    for (let i = 0; i < 10; i += 1) ledger.record(omegaSpend(0.1, `n${i}`, "m1"));
    assert.equal(ledger.spentMicros(), 1_000_000);
    assert.equal(formatUsd(ledger.spentMicros()), "$1.0000");
    assert.equal(ledger.remainingMicros(), 1_000_000);
  })
);
