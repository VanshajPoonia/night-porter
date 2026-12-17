import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { JsonObject, ModelRequest, ToolExecutionContext } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { main } from "../src/cli.ts";
import { loadCheckpoint, roundDir } from "../src/checkpoint.ts";
import { runDir, shiftLockPath } from "../src/config.ts";
import { planPath } from "../src/jobs/runJob.ts";
import type { RoundPlan } from "../src/jobs/runJob.ts";
import { latestByJob, readJobs, readRounds } from "../src/journal.ts";
import type { RoundRecord } from "../src/journal.ts";
import { acquireLock } from "../src/lock.ts";
import type { Observers } from "../src/observe/index.ts";
import type { DocsDrift } from "../src/observe/docsDrift.ts";
import type { SonarObservation } from "../src/observe/sonar.ts";
import { createNightModel } from "../src/omega/models.ts";
import { createRoundTools, runRound } from "../src/omega/round.ts";
import type { RoundContext } from "../src/omega/round.ts";
import type { PublishResult } from "../src/publish.ts";
import { createRunLog } from "../src/runlog.ts";
import { createScrubber } from "../src/scrub.ts";
import { readJsonFile } from "../src/statefiles.ts";
import { gitIn } from "./support/git-repo.ts";
import { createJobHarness, docsCandidate, sonarCandidate } from "./support/job-harness.ts";
import type { JobHarness } from "./support/job-harness.ts";
import { createRemoteFake } from "./support/remote-fake.ts";
import type { RemoteFake } from "./support/remote-fake.ts";

const PULL_URL = "https://github.com/VanshajPoonia/spool/pull/3";
const SECRET = "sonar-secret-token-24680";

interface RigOptions {
  night?: string;
  secret?: string;
  foreman?: string;
  inspector?: string;
  failModel?: boolean;
  depsError?: string;
}

interface Rig {
  h: JobHarness;
  remote: RemoteFake;
  ctx: RoundContext;
  observers: Partial<Observers>;
}

function textOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textOf);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(textOf);
  return [];
}

function answerFor(request: ModelRequest, options: RigOptions): string {
  const text = textOf(request.messages).join("\n");
  if (!text.includes("You are the Foreman")) return options.inspector ?? '{"verdicts":[]}';
  const ids = [...text.matchAll(/^- (\S+) \| /gm)].map((match) => match[1]);
  return options.foreman ?? JSON.stringify({ jobs: ids.map((id) => ({ id, why: "small" })) });
}

function fakeObservers(night: string, depsError?: string): Partial<Observers> {
  const docs: DocsDrift = {
    routesInSource: [],
    routesInReadme: [],
    missingFromReadme: ["/board/plan"],
    notInSource: [],
    commandsInReadme: [],
    unknownCommands: [],
    undocumentedScripts: [],
    ignoredRoutes: [],
    routeFiles: { "/board/plan": "src/app/board/plan/page.tsx" }
  };
  const issue = { key: "AX-1", rule: "typescript:S1481", severity: "LOW" as const, type: "CODE_SMELL", file: "src/lib/a.ts", line: 1, message: "Remove the unused variable.", effort: null };
  const sonar: SonarObservation = {
    available: true,
    project: "spool",
    pullRequest: null,
    gate: { status: "OK", failedConditions: [] },
    issues: { total: 1, shown: 1, items: [issue], topFiles: [] }
  };
  return {
    deps: async () => {
      if (depsError !== undefined) throw new Error(depsError);
      return { safe: [], held: [] };
    },
    docsDrift: async () => docs,
    flaky: async () => ({ command: ["pnpm", "test"], runs: 1, runsWithResults: 1, failedRuns: 0, unparsedRuns: 0, tests: {}, flaky: [], alwaysFailing: [], totalTestRuns: 0 }),
    prChecks: async () => ({
      available: true,
      branch: `nightshift/${night}`,
      pr: null,
      checks: [],
      summary: { pass: 0, fail: 0, pending: 0, skipping: 0, cancel: 0, unknown: 0 },
      note: "no open PR yet"
    }),
    sonar: async () => sonar
  };
}

function queueEdits(h: JobHarness): void {
  h.tirion.queue.push(
    { edit: (dir) => appendFileSync(join(dir, "README.md"), "| `/board/plan` | The plan |\n") },
    { edit: (dir) => writeFileSync(join(dir, "src/lib/a.ts"), "export const a = 2;\n") }
  );
}

async function withRig(options: RigOptions, body: (rig: Rig) => Promise<void>): Promise<void> {
  const night = options.night ?? "2026-12-18";
  const h = await createJobHarness({ night, secret: options.secret });
  try {
    const remote = createRemoteFake(h.exec);
    remote.gh.push({ stdout: "[]" }, { stdout: `${PULL_URL}\n` });
    queueEdits(h);
    const base = functionModel({
      id: "test-model",
      honorsMaxOutputTokens: true,
      hardBudget: { estimateInputTokens: () => 1000 },
      respond: (request) => {
        if (options.failModel === true) throw new Error("model is down");
        return { content: answerFor(request, options), usage: { inputTokens: 100, outputTokens: 20 } };
      }
    });
    const model = createNightModel({ ledger: h.ledger, label: "test", base, price: { inputPerMillionUsd: 1, outputPerMillionUsd: 2 } });
    const scrubber = options.secret === undefined ? h.scrubber : createScrubber({ env: { SONAR_TOKEN: options.secret }, home: h.tmp });
    const log = options.secret === undefined ? h.log : createRunLog({ dir: runDir(h.cfg, night), scrubber });
    const env = { PATH: process.env.PATH, HOME: h.tmp };
    const observers = fakeObservers(night, options.depsError);
    const ctx: RoundContext = { cfg: h.cfg, night, exec: remote.exec, env, scrubber, log, ledger: h.ledger, model, tirion: h.tirion, observers, flakyRuns: 1 };
    await body({ h, remote, ctx, observers });
  } finally {
    h.cleanup();
  }
}

function readPlan(h: JobHarness, round = 1): RoundPlan {
  const plan = readJsonFile<RoundPlan>(planPath(h.dir, round));
  assert.ok(plan);
  return plan;
}

function readPublish(h: JobHarness): PublishResult {
  const published = readJsonFile<PublishResult>(join(roundDir(h.dir, 1), "publish.json"));
  assert.ok(published);
  return published;
}

function onlyRecord(h: JobHarness): RoundRecord {
  const rounds = readRounds(h.dir);
  assert.equal(rounds.length, 1);
  return rounds[0] as RoundRecord;
}

function branchMessages(h: JobHarness): string {
  return gitIn(h.fixture.cloneDir, "log", "--format=%B", `${h.fixture.baseSha}..HEAD`);
}

function remoteCalls(remote: RemoteFake) {
  return remote.calls.filter((call) => call.cmd === "gh" || call.args.includes("push") || call.args.includes("ls-remote"));
}

function runLogText(h: JobHarness): string {
  return readFileSync(h.log.paths.log, "utf8");
}

const DOCS_ID = docsCandidate().id;
const SONAR_ID = sonarCandidate().id;

test("a round plans, runs, inspects, publishes and records", async () => {
  await withRig({}, async ({ h, remote, ctx }) => {
    const outcome = await runRound(ctx);
    assert.equal(outcome.status, "succeeded");
    assert.equal(outcome.resumed, false);
    const plan = readPlan(h);
    assert.equal(plan.source, "foreman");
    assert.deepEqual(plan.jobs.map((job) => job.id), [DOCS_ID, SONAR_ID]);
    const messages = branchMessages(h);
    assert.ok(messages.includes(`Nightshift-Job: ${DOCS_ID}`));
    assert.ok(messages.includes(`Nightshift-Job: ${SONAR_ID}`));
    assert.equal(loadCheckpoint(roundDir(h.dir, 1))?.checkpoint.phase, "finished");
    const record = onlyRecord(h);
    assert.deepEqual(record.jobs, [{ id: DOCS_ID, status: "committed" }, { id: SONAR_ID, status: "committed" }]);
    assert.equal(record.pushed, true);
    assert.equal(record.prNumber, 3);
    assert.deepEqual(outcome.record, record);
    assert.equal(remote.calls.filter((call) => call.args.includes("push")).length, 1);
    assert.equal(remote.calls.filter((call) => call.cmd === "gh" && call.args[1] === "create").length, 1);
    const log = runLogText(h);
    assert.match(log, /round 1 started/);
    assert.match(log, /plan: foreman/);
    assert.match(log, /round 1 done: 2 committed/);
    assert.equal(h.ledger.entries().filter((entry) => entry.source === "omega").length, 2);
  });
});

test("a committed job carries the configured commit identity", async () => {
  const keys = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"];
  const saved = keys.map((key) => [key, process.env[key]] as const);
  for (const key of keys) delete process.env[key];
  try {
    await withRig({}, async ({ h, ctx }) => {
      ctx.identity = { name: "Night Porter", email: "night-porter@example.invalid" };
      const outcome = await runRound(ctx);
      assert.equal(outcome.status, "succeeded");
      assert.equal(gitIn(h.fixture.cloneDir, "log", "-1", "--format=%an").trim(), "Night Porter");
    });
  } finally {
    for (const [key, value] of saved) if (value !== undefined) process.env[key] = value;
  }
});

test("a garbage Foreman answer falls back to code order", async () => {
  await withRig({ foreman: "I think we should..." }, async ({ h, ctx }) => {
    const outcome = await runRound(ctx);
    assert.equal(outcome.status, "succeeded");
    const plan = readPlan(h);
    assert.equal(plan.source, "fallback");
    assert.match(plan.note ?? "", /^Foreman answer rejected/);
    assert.equal(plan.jobs[0]?.id, DOCS_ID);
  });
});

test("a failing model still finishes the round", async () => {
  await withRig({ failModel: true }, async ({ h, ctx }) => {
    const outcome = await runRound(ctx);
    assert.equal(outcome.status, "succeeded");
    assert.equal(readPlan(h).source, "fallback");
    assert.equal(readPublish(h).inspector, "fallback");
    assert.deepEqual(onlyRecord(h).jobs, [{ id: DOCS_ID, status: "committed" }, { id: SONAR_ID, status: "committed" }]);
  });
});

test("the Inspector's drop leaves one commit", async () => {
  const inspector = JSON.stringify({ verdicts: [{ id: SONAR_ID, keep: false, reason: "unrelated" }, { id: DOCS_ID, keep: true, reason: "fine" }] });
  await withRig({ inspector }, async ({ h, ctx }) => {
    const outcome = await runRound(ctx);
    assert.equal(outcome.status, "succeeded");
    const messages = branchMessages(h);
    assert.ok(messages.includes(`Nightshift-Job: ${DOCS_ID}`));
    assert.ok(!messages.includes(`Nightshift-Job: ${SONAR_ID}`));
    assert.equal(latestByJob(readJobs(h.dir)).get(SONAR_ID)?.status, "dropped");
    assert.deepEqual(onlyRecord(h).jobs, [{ id: DOCS_ID, status: "committed" }, { id: SONAR_ID, status: "dropped" }]);
  });
});

test("no secret and no home path is saved", async () => {
  const savedHome = process.env.HOME;
  try {
    await withRig({ secret: SECRET, depsError: `reason with ${SECRET}` }, async ({ h, ctx }) => {
      process.env.HOME = h.tmp;
      h.tirion.queue[0] = { ...h.tirion.queue[0], outcome: { finalText: `done ${SECRET} in ${h.tmp}/work` } };
      const outcome = await runRound(ctx);
      assert.equal(outcome.status, "succeeded");
      const round = roundDir(h.dir, 1);
      const files = [
        join(round, "checkpoint.json"),
        join(round, "plan.json"),
        join(round, "candidates.json"),
        join(round, "publish.json"),
        join(h.dir, "jobs.jsonl"),
        ctx.log.paths.log,
        ctx.log.paths.events
      ];
      for (const file of files) {
        const text = readFileSync(file, "utf8");
        assert.ok(!text.includes(SECRET), `${file} holds the secret`);
        assert.ok(!text.includes(h.tmp), `${file} holds the home folder`);
      }
    });
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
  }
});

test("a dry night never publishes", async () => {
  await withRig({ night: "2026-12-18-dry" }, async ({ h, remote, ctx }) => {
    const outcome = await runRound(ctx);
    assert.equal(outcome.status, "succeeded");
    assert.equal(remoteCalls(remote).length, 0);
    assert.match(runLogText(h), /dry run: publish skipped/);
  });
});

test("vet does not plan twice", async () => {
  await withRig({}, async ({ h, ctx }) => {
    const tools = createRoundTools(ctx, 1);
    const run = (name: string, args: JsonObject): Promise<unknown> => {
      const found = tools.find((entry) => entry.name === name);
      assert.ok(found);
      return Promise.resolve(found.execute(args, {} as ToolExecutionContext));
    };
    await run("observe_round", { night: h.night, round: "1" });
    const first = await run("vet_plan", { night: h.night, round: "1", answer: JSON.stringify({ jobs: [{ id: DOCS_ID, why: "small" }] }) });
    const saved = readFileSync(planPath(h.dir, 1), "utf8");
    const second = await run("vet_plan", { night: h.night, round: "1", answer: "garbage" });
    assert.deepEqual(second, first);
    assert.equal(readFileSync(planPath(h.dir, 1), "utf8"), saved);
    assert.equal(readPlan(h).source, "foreman");
  });
});

test("the CLI runs a full round and honors the shift lock", async () => {
  await withRig({}, async ({ h, remote, ctx, observers }) => {
    const deps = { cfg: h.cfg, exec: remote.exec, env: ctx.env, model: ctx.model, tirion: h.tirion, observers, flakyRuns: 1 };
    const io = { out: (text: string) => void (out += text), err: (text: string) => void (err += text) };
    let out = "";
    let err = "";
    const held = acquireLock(shiftLockPath(h.cfg), { night: "other" });
    try {
      assert.equal(await main(["round", "--night", h.night], io, deps), 3, err);
    } finally {
      held.release();
    }
    assert.equal(existsSync(roundDir(h.dir, 1)), false);
    assert.equal(await main(["round", "--night", h.night], io, deps), 0, err);
    assert.match(out, /^round 1 succeeded\n/);
    assert.match(out, /round 1 done: 2 committed, 0 failed, 0 skipped, 0 dropped, pushed yes/);
  });
});
