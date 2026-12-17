import { gitIn } from "./support/git-repo.ts";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readJobs, readTip } from "../src/journal.ts";
import type { JobRecord } from "../src/journal.ts";
import { tirionSpend } from "../src/ledger.ts";
import { applyBumps } from "../src/jobs/depBump.ts";
import { runJob } from "../src/jobs/runJob.ts";
import { createJobHarness, depBump, depCandidate, docsCandidate, sonarCandidate } from "./support/job-harness.ts";
import type { JobHarness } from "./support/job-harness.ts";

async function withHarness(body: (h: JobHarness) => Promise<void>, options?: Parameters<typeof createJobHarness>[0]): Promise<void> {
  const h = await createJobHarness(options);
  try {
    await body(h);
  } finally {
    h.cleanup();
  }
}

function appendReadme(cloneDir: string): void {
  appendFileSync(join(cloneDir, "README.md"), "| `/board/plan` | The plan page |\n");
}

function writeClone(cloneDir: string, path: string, text: string): void {
  const full = join(cloneDir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

function head(h: JobHarness): string {
  return gitIn(h.fixture.cloneDir, "rev-parse", "HEAD").trim();
}

function status(h: JobHarness): string {
  return gitIn(h.fixture.cloneDir, "status", "--porcelain").trim();
}

function latest(h: JobHarness): JobRecord {
  const records = readJobs(h.dir);
  const last = records[records.length - 1];
  assert.ok(last, "a journal record");
  return last;
}

function runLog(h: JobHarness): string {
  return readFileSync(h.log.paths.log, "utf8");
}

test("a failed Tirion session resets the clone, records the failure and still counts its spend", async () => {
  await withHarness(async (h) => {
    const job = docsCandidate();
    h.writePlan(1, [job]);
    const usage = { session: { estimated_usd_micros: 120_000, input_tokens: 10, output_tokens: 10 } };
    h.tirion.queue.push({
      edit: (dir) => appendReadme(dir),
      outcome: { status: "failed", exitCode: 1, classification: "failure", spends: [tirionSpend({ usage }, "x")] }
    });
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "failed");
    assert.equal(head(h), h.fixture.baseSha);
    assert.equal(status(h), "");
    const record = latest(h);
    assert.equal(record.status, "failed");
    assert.ok(record.reason?.startsWith("Tirion failed (exit 1"));
    assert.equal(h.ledger.spentMicros(), 120_000);
    assert.ok(!h.calls.some((call) => call.args.includes("push") || call.cmd === "gh"));
    assert.ok(runLog(h).includes(`job_1 ${job.id} failed:`));
  });
});

test("a green docs job is committed with its trailer", async () => {
  await withHarness(async (h) => {
    const job = docsCandidate();
    h.writePlan(1, [job]);
    h.tirion.queue.push({ edit: (dir) => appendReadme(dir) });
    const result = await runJob(h.ctx(), 1);
    const record = latest(h);
    assert.equal(record.status, "committed");
    assert.equal(record.sha, head(h));
    assert.equal(result.sha, record.sha);
    assert.equal(readTip(h.dir), record.sha);
    assert.equal(record.diff?.fileCount, 1);
    const message = gitIn(h.fixture.cloneDir, "log", "-1", "--format=%B").trim();
    assert.ok(message.endsWith(`Nightshift-Job: ${job.id}`));
    assert.ok(result.inspectBrief.includes("Committed jobs to judge: " + job.id));
  });
});

test("a finished job is not run twice", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [docsCandidate()]);
    h.tirion.queue.push({ edit: (dir) => appendReadme(dir) });
    const first = await runJob(h.ctx(), 1);
    const second = await runJob(h.ctx(), 1);
    assert.equal(h.tirion.inputs.length, 1);
    assert.equal(second.status, "committed");
    assert.equal(second.sha, first.sha);
  });
});

test("a job whose commit exists but was never journaled is found by its trailer", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [docsCandidate()]);
    h.tirion.queue.push({ edit: (dir) => appendReadme(dir) });
    const first = await runJob(h.ctx(), 1);
    unlinkSync(join(h.dir, "jobs.jsonl"));
    const second = await runJob(h.ctx(), 1);
    assert.equal(h.tirion.inputs.length, 1);
    assert.equal(second.sha, first.sha);
    const record = latest(h);
    assert.equal(record.status, "committed");
    assert.equal(record.reason, "found its commit after a restart");
    assert.ok(runLog(h).includes(`job_1 already done (sha ${String(first.sha).slice(0, 7)}), skipped`));
  });
});

test("a red check resets the clone", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [docsCandidate()]);
    h.checkQueue.lint = [{ code: 1, stdout: "src/x.ts: error" }];
    h.tirion.queue.push({ edit: (dir) => appendReadme(dir) });
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "check lint is red");
    const lint = latest(h).checks.find((check) => check.name === "lint");
    assert.equal(lint?.status, "red");
    assert.equal(lint?.tail, "src/x.ts: error");
    assert.equal(head(h), h.fixture.baseSha);
    assert.equal(status(h), "");
  });
});

test("a forbidden path or too many files breaks the diff limits", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [docsCandidate(), sonarCandidate()]);
    h.tirion.queue.push({ edit: (dir) => writeClone(dir, ".github/workflows/x.yml", "on: push\n") });
    h.tirion.queue.push({
      edit: (dir) => {
        for (let i = 0; i < 13; i += 1) writeClone(dir, `src/new/f${i}.ts`, `export const n = ${i};\n`);
      }
    });
    const forbidden = await runJob(h.ctx(), 1);
    assert.equal(forbidden.status, "failed");
    assert.ok(forbidden.reason?.startsWith("touches a forbidden path"));
    assert.equal(status(h), "");
    const many = await runJob(h.ctx(), 2);
    assert.equal(many.reason, "changes 13 files, the limit is 12");
    assert.equal(head(h), h.fixture.baseSha);
    assert.equal(status(h), "");
  });
});

test("no change fails the job", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [docsCandidate()]);
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "no change");
  });
});

test("the spend cap skips a Tirion job without touching the clone", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [docsCandidate()]);
    const usage = { session: { estimated_usd_micros: 1_600_000, input_tokens: 10, output_tokens: 10 } };
    h.ledger.record(tirionSpend({ usage }, "earlier"));
    const before = h.calls.length;
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "skipped");
    assert.ok(result.reason?.startsWith("night spend cap"));
    assert.equal(h.tirion.inputs.length, 0);
    assert.ok(!h.calls.slice(before).some((call) => call.cmd === "git" && call.args.includes("reset")));
  });
});

test("an empty slot returns empty and the brief says so", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [docsCandidate()]);
    const result = await runJob(h.ctx(), 2);
    assert.equal(result.status, "empty");
    assert.equal(result.id, null);
    assert.ok(result.inspectBrief.includes("slot 2: no job"));
    assert.ok(runLog(h).includes("job_2 empty: no job planned"));
  });
});

const CHECK_ARGS = ["lint", "typecheck", "test", "build"];

function nextBumps() {
  return [depBump("next", "16.4.6", "16.5.2"), depBump("eslint-config-next", "16.4.6", "16.5.2", "devDependencies")];
}

function packageText(h: JobHarness): string {
  return readFileSync(join(h.fixture.cloneDir, "package.json"), "utf8");
}

function checkCalls(h: JobHarness, from: number): string[] {
  return h.calls
    .slice(from)
    .filter((call) => call.cmd === "pnpm" && CHECK_ARGS.includes(call.args[0] ?? ""))
    .map((call) => call.args[0] ?? "");
}

test("a green bump edits only the specifiers and commits", async () => {
  await withHarness(async (h) => {
    const job = depCandidate(nextBumps());
    h.writePlan(1, [job]);
    const original = packageText(h);
    const before = h.calls.length;
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "committed", String(result.reason));
    const after = packageText(h);
    assert.ok(after.includes('"next": "16.5.2"'));
    assert.ok(after.includes('"eslint-config-next": "16.5.2"'));
    const oldLines = original.split("\n");
    const changed = after.split("\n").filter((line, index) => line !== oldLines[index]);
    assert.equal(changed.length, 2);
    const installAt = h.calls.findIndex((call, index) => index >= before && call.args.includes("--no-frozen-lockfile"));
    const firstCheckAt = h.calls.findIndex((call, index) => index >= before && call.cmd === "pnpm" && call.args[0] === "lint");
    assert.ok(installAt >= 0 && installAt < firstCheckAt);
    assert.deepEqual(checkCalls(h, before), CHECK_ARGS);
    const message = gitIn(h.fixture.cloneDir, "log", "-1", "--format=%B");
    assert.ok(message.includes("Bumps: next 16.4.6 to 16.5.2, eslint-config-next 16.4.6 to 16.5.2"));
    assert.ok(message.includes("Made by Night Porter"));
    assert.ok(message.trim().endsWith(`Nightshift-Job: ${job.id}`));
    assert.equal(h.tirion.inputs.length, 0);
  });
});

test("a caret specifier keeps its caret", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [depCandidate([depBump("@types/react", "19", "19.3.4", "devDependencies", "caret")])]);
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "committed", String(result.reason));
    assert.ok(packageText(h).includes('"@types/react": "^19.3.4"'));
  });
});

test("a red check gets one Tirion repair", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [depCandidate(nextBumps())]);
    h.checkQueue.typecheck = [{ code: 1, stdout: "TS2322 bad type" }, {}];
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "committed", String(result.reason));
    assert.equal(h.tirion.inputs.length, 1);
    const task = h.tirion.inputs[0]?.task ?? "";
    assert.ok(task.includes("pnpm typecheck"));
    assert.ok(task.includes("TS2322 bad type"));
    assert.equal(h.ledger.spentMicros(), 50_000);
  });
});

test("a failed repair resets the bump", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [depCandidate(nextBumps())]);
    const original = packageText(h);
    h.checkQueue.typecheck = [{ code: 1, stdout: "TS2322 bad type" }];
    h.tirion.queue.push({ outcome: { status: "failed", exitCode: 1, classification: "failure" } });
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "failed");
    assert.ok(result.reason?.includes("and Tirion could not fix it"));
    assert.equal(packageText(h), original);
    assert.ok(h.ledger.spentMicros() > 0);
  });
});

test("no budget means no repair", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [depCandidate(nextBumps())]);
    const usage = { session: { estimated_usd_micros: 1_700_000, input_tokens: 10, output_tokens: 10 } };
    h.ledger.record(tirionSpend({ usage }, "earlier"));
    h.checkQueue.typecheck = [{ code: 1, stdout: "TS2322 bad type" }];
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "check typecheck is red after the bump");
    assert.equal(h.tirion.inputs.length, 0);
  });
});

test("a failed install resets the clone", async () => {
  await withHarness(async (h) => {
    h.writePlan(1, [depCandidate(nextBumps())]);
    const original = packageText(h);
    // The first install is the frozen one from the clone reset, the second is the bump install.
    h.installResults.push({}, { code: 1, stderr: "ERR_PNPM boom" });
    const result = await runJob(h.ctx(), 1);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "pnpm install failed");
    assert.ok(latest(h).checks[0]?.tail.includes("boom"));
    assert.equal(packageText(h), original);
  });
});

test("applyBumps refuses a specifier that is not unique in the text", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const pkg = { dependencies: { next: "16.4.6" }, devDependencies: { next: "16.4.6" } };
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
    assert.throws(() => applyBumps(dir, [depBump("next", "16.4.6", "16.5.2")]), /cannot edit package.json for next/);
    assert.throws(() => applyBumps(dir, [depBump("gsap", "3.0.0", "3.1.0")]), /cannot edit package.json for gsap/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("secrets never reach the journal or the brief", async () => {
  const secret = "planted-secret-987654";
  await withHarness(
    async (h) => {
      h.writePlan(1, [docsCandidate()]);
      h.tirion.queue.push({ edit: (dir) => appendReadme(dir), outcome: { finalText: `the token is ${secret}` } });
      const result = await runJob(h.ctx(), 1);
      assert.ok(!readFileSync(join(h.dir, "jobs.jsonl"), "utf8").includes(secret));
      assert.ok(!result.inspectBrief.includes(secret));
      assert.ok(!JSON.stringify(result).includes(secret));
    },
    { secret }
  );
});
