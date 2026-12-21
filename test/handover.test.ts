import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { functionModel } from "@future-agi/omega-core/testing";
import type { ScriptedModel } from "@future-agi/omega-core/testing";
import { main } from "../src/cli.ts";
import { nightDir, runDir } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { appendJob } from "../src/journal.ts";
import { buildFacts } from "../src/report/facts.ts";
import { CLERK_INSTRUCTIONS } from "../src/omega/agents.ts";
import { factsBrief, runHandover } from "../src/omega/handover.ts";
import type { HandoverResult } from "../src/omega/handover.ts";
import { createRunLog } from "../src/runlog.ts";
import type { Scrubber } from "../src/scrub.ts";
import { HOME, NIGHT, PLAIN, SCRUBBER, SECRET, job, withNight } from "./support/report-state.ts";

const HEADLINE = "Two of four jobs made it. The lint broke on one.";
const NOTE = "The lint check stayed red on one job.";
const TOMORROW = ["Fix the lint on the first job.", "Merge the draft pull request."];
const GOOD_ANSWER = JSON.stringify({ headline: HEADLINE, notes: { didntMakeIt: NOTE }, tomorrow: TOMORROW });
const PLAIN_HEADLINE = "1 of 5 jobs made it. 4 did not, see below.";
const BRIEF_LIMIT = 3000;

function clerkModel(answer: () => string): ScriptedModel {
  return functionModel({ id: "clerk-model", respond: () => ({ content: answer(), usage: { inputTokens: 10, outputTokens: 5 } }) });
}

function handover(cfg: Config, model: ScriptedModel | null, scrubber: Scrubber = PLAIN): Promise<HandoverResult> {
  const log = createRunLog({ dir: runDir(cfg, NIGHT), scrubber });
  return runHandover({ cfg, night: NIGHT, scrubber, log, model });
}

function reportOf(cfg: Config): string {
  return readFileSync(join(runDir(cfg, NIGHT), "report.md"), "utf8");
}

function cli(args: string[], deps: Parameters<typeof main>[2]): Promise<{ code: number; out: string; err: string }> {
  const seen = { out: "", err: "" };
  const io = { out: (text: string) => (seen.out += text), err: (text: string) => (seen.err += text) };
  return main(["report", "--night", NIGHT, ...args], io, deps).then((code) => ({ code, ...seen }));
}

test("the Clerk's prose goes into the report", async () => {
  await withNight(async (cfg) => {
    const result = await handover(cfg, clerkModel(() => GOOD_ANSWER));
    const text = reportOf(cfg);
    assert.equal(result.clerk, "ok");
    assert.equal(result.headline, HEADLINE);
    assert.ok(text.startsWith(`# Night Porter report: ${NIGHT}\n\n${HEADLINE}\n`));
    assert.ok(text.includes(`## Didn't make it\n*${NOTE}*`));
    for (const item of TOMORROW) assert.ok(text.includes(`- ${item}`), item);
    assert.ok(readFileSync(join(runDir(cfg, NIGHT), "run.log"), "utf8").includes("handover started"));
  });
});

test("a false claim in the Clerk's prose is dropped and the report says so", async () => {
  await withNight(async (cfg) => {
    const answer = JSON.stringify({ headline: "26 jobs landed.", notes: { interruptions: "There was one gap of 25 minutes." }, tomorrow: TOMORROW });
    const result = await handover(cfg, clerkModel(() => answer));
    const text = reportOf(cfg);
    assert.equal(result.clerk, "ok");
    assert.equal(result.headline, PLAIN_HEADLINE);
    assert.ok(text.includes(`${PLAIN_HEADLINE}\n`));
    assert.ok(!text.includes("one gap of 25 minutes"));
    assert.ok(text.includes("- The Clerk: the Clerk's headline was dropped"));
    assert.ok(text.includes("- The Clerk: the Clerk's interruptions note was dropped"));
  });
});

test("a bad Clerk answer gives the plain report", async () => {
  await withNight(async (cfg) => {
    const result = await handover(cfg, clerkModel(() => "Dear team"));
    assert.equal(result.clerk, "fallback");
    assert.equal(result.headline, PLAIN_HEADLINE);
    assert.ok(reportOf(cfg).includes("- The Clerk: the Clerk gave no usable answer"));
  });
});

test("a failing model still writes the report", async () => {
  await withNight(async (cfg) => {
    const model = clerkModel(() => {
      throw new Error("model is down");
    });
    const result = await handover(cfg, model);
    assert.equal(result.clerk, "fallback");
    assert.equal(result.headline, PLAIN_HEADLINE);
    assert.ok(existsSync(result.reportPath));
    assert.ok(reportOf(cfg).includes("The Clerk: the Clerk gave no usable answer"));
  });
});

test("no clerk means no model call", async () => {
  await withNight(async (cfg) => {
    const model = clerkModel(() => GOOD_ANSWER);
    const result = await handover(cfg, null);
    assert.equal(result.clerk, "off");
    assert.equal(result.headline, PLAIN_HEADLINE);
    assert.equal(model.calls, 0);
    assert.ok(reportOf(cfg).startsWith(`# Night Porter report: ${NIGHT}\n\n${PLAIN_HEADLINE}\n`));
  });
});

test("a Clerk table line and an em dash are cleaned", async () => {
  await withNight(async (cfg) => {
    const answer = JSON.stringify({ headline: "Two jobs made it\u2014one did not.", notes: { didntMakeIt: "Fine.\n| a | b |" }, tomorrow: ["Look."] });
    await handover(cfg, clerkModel(() => answer));
    const text = reportOf(cfg);
    assert.ok(!text.includes("| a | b |"));
    assert.ok(text.includes("Two jobs made it, one did not."));
    assert.ok(!text.includes("\u2014"));
  });
});

test("factsBrief names every failed job and stays under the limit with 200 jobs", () => {
  withNight((cfg) => {
    const dir = nightDir(cfg, NIGHT);
    for (let i = 0; i < 200; i += 1) {
      const failed = i % 10 === 0;
      appendJob(dir, job({ id: `job_${i}`, slot: i, title: `t${i}`, status: failed ? "failed" : "committed", reason: failed ? "check lint is red" : null }), PLAIN);
    }
    const facts = buildFacts(cfg, NIGHT);
    const brief = factsBrief(facts);
    assert.ok(brief.length < BRIEF_LIMIT);
    for (const record of facts.notMade) assert.ok(brief.includes(`${record.title} (failed: check lint is red)`), record.id);
    assert.equal(facts.notMade.length, 20);
  }, false);
});

test("factsBrief is cut and ends with the cut mark when it is too long", () => {
  withNight((cfg) => {
    const dir = nightDir(cfg, NIGHT);
    for (let i = 0; i < 60; i += 1) appendJob(dir, job({ id: `job_${i}`, slot: i, title: `title ${i}`, status: "failed", reason: "r".repeat(400) }), PLAIN);
    const brief = factsBrief(buildFacts(cfg, NIGHT));
    assert.ok(brief.length < BRIEF_LIMIT);
    assert.ok(brief.endsWith("[cut]"));
  }, false);
});

test("the facts brief reads as the plain lines the Clerk is told about", () => {
  withNight((cfg) => {
    const brief = factsBrief(buildFacts(cfg, NIGHT));
    assert.ok(brief.startsWith(`Night ${NIGHT} on `));
    assert.ok(brief.includes("Jobs committed: 1. On the pull request: 1. Waiting on the local branch: 0. bump zod\n"));
    assert.ok(brief.includes("Jobs that did not: 4. fix lint (failed: check lint is red); "));
    assert.ok(brief.includes("Pull request: #12. SonarQube gate on it: not computed yet."));
    assert.ok(brief.includes("Left for a person: 0 items, all of them listed in the report."));
    assert.ok(brief.includes("Flake watch: 0 flaky in 192 test runs over 2 samples."));
    assert.ok(brief.includes("Interruptions: 1 resumes, 1 model notes."));
    assert.ok(brief.endsWith("Left for a person: 0 items, all of them listed in the report."));
  });
});

test("the brief gives the whole left list, the length of each gap and no dollar amount", () => {
  withNight((cfg) => {
    const left = Array.from({ length: 19 }, (_, i) => ({ what: `left item ${i}`, why: `reason ${i}` }));
    const round = join(nightDir(cfg, NIGHT), "round-01");
    mkdirSync(round, { recursive: true });
    writeFileSync(join(round, "candidates.json"), JSON.stringify({ candidates: [], left }));
    const brief = factsBrief(buildFacts(cfg, NIGHT));
    assert.ok(brief.includes("Left for a person: 19 items, all of them listed in the report."));
    for (const item of left) assert.ok(brief.includes(item.what), item.what);
    assert.ok(brief.includes("On the pull request: "));
    assert.ok(brief.includes("Waiting on the local branch: "));
  });
});

test("the brief has the gap with its length and no dollar amount", () => {
  withNight((cfg) => {
    appendJob(nightDir(cfg, NIGHT), job({ title: "bump zod" }), PLAIN);
    const log = ["2026-12-19T01:00:00+05:30 [shift] night starts", "2026-12-19T01:10:00+05:30 [round 1] step", "2026-12-19T01:40:00+05:30 [round 1] round 1 done"];
    mkdirSync(runDir(cfg, NIGHT), { recursive: true });
    writeFileSync(join(runDir(cfg, NIGHT), "run.log"), `${log.join("\n")}\n`);
    const brief = factsBrief(buildFacts(cfg, NIGHT));
    assert.ok(brief.includes("Gap: 30 min from 2026-12-19T01:10:00+05:30 to 2026-12-19T01:40:00+05:30."));
    assert.ok(brief.includes("Spend: in the stats table only, do not quote it."));
    assert.ok(!brief.includes("$"));
  }, false);
});

test("the Clerk is told never to write a dollar amount", () => {
  assert.ok(CLERK_INSTRUCTIONS.includes("Never write a dollar amount."));
});

test("the Clerk sees only scrubbed facts", async () => {
  await withNight(async (cfg) => {
    const model = clerkModel(() => GOOD_ANSWER);
    await handover(cfg, model, SCRUBBER);
    const seen = JSON.stringify(model.requests);
    assert.ok(model.requests.length > 0);
    assert.ok(seen.includes("sonar fix"));
    assert.ok(!seen.includes(SECRET));
    assert.ok(!seen.includes(HOME));
    for (const name of ["report.md", "summary.json"]) assert.ok(!readFileSync(join(runDir(cfg, NIGHT), name), "utf8").includes(SECRET), name);
  });
});

test("report runs the Clerk when a model is given", async () => {
  await withNight(async (cfg, tmp) => {
    const run = await cli([], { cfg, env: { NP_HOME: tmp }, model: clerkModel(() => GOOD_ANSWER) });
    assert.equal(run.code, 0, run.err);
    assert.ok(run.out.startsWith(`report: ${join(runDir(cfg, NIGHT), "report.md")}\n${HEADLINE}\n`));
    assert.ok(reportOf(cfg).includes(NOTE));
  });
});

test("report without a model and without a key exits 1", async () => {
  await withNight(async (cfg, tmp) => {
    const run = await cli([], { cfg, env: { NP_HOME: tmp } });
    assert.equal(run.code, 1);
    assert.ok(run.err.includes("NP_ANTHROPIC_API_KEY is not set"));
    assert.ok(!existsSync(join(runDir(cfg, NIGHT), "report.md")));
  });
});

test("report --no-clerk needs no key", async () => {
  await withNight(async (cfg, tmp) => {
    const run = await cli(["--no-clerk"], { cfg, env: { NP_HOME: tmp } });
    assert.equal(run.code, 0, run.err);
    assert.ok(run.out.includes(PLAIN_HEADLINE));
  });
});

// A morning rebuild must not add a late line to the shift's run log, or verify-log sees a long gap.
test("report by hand logs to the state folder, not the night's run log", async () => {
  await withNight(async (cfg, tmp) => {
    const runLog = join(runDir(cfg, NIGHT), "run.log");
    const before = existsSync(runLog) ? readFileSync(runLog, "utf8") : null;
    const run = await cli(["--no-clerk"], { cfg, env: { NP_HOME: tmp } });
    assert.equal(run.code, 0, run.err);
    assert.equal(existsSync(runLog) ? readFileSync(runLog, "utf8") : null, before);
    assert.ok(readFileSync(join(nightDir(cfg, NIGHT), "report", "run.log"), "utf8").includes("report written"));
  });
});
