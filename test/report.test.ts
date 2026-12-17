import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import { loadConfig, nightDir, runDir } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { appendJob, appendRound } from "../src/journal.ts";
import type { JobRecord, RoundRecord } from "../src/journal.ts";
import { NightLedger, formatUsd, omegaSpend, tirionSpend } from "../src/ledger.ts";
import { writeReport } from "../src/report/deliver.ts";
import { buildFacts } from "../src/report/facts.ts";
import { assertEveryFailureListed, hintFor, plainProse, renderReport } from "../src/report/render.ts";
import { createScrubber } from "../src/scrub.ts";
import { writeJsonAtomic } from "../src/statefiles.ts";

const NIGHT = "2026-12-18";
const SECRET = "planted-secret-123456";
const HOME = "/home/fake-user";
const PLAIN = createScrubber({ env: {}, home: "/nowhere" });
const SCRUBBER = createScrubber({ env: { SONAR_TOKEN: SECRET }, home: HOME });
const HEADINGS = ["## Didn't make it", "## Ready for you", "## Left for a person", "## Flake watch", "## Interruptions", "## Shift stats", "## Tomorrow"];

function job(overrides: Partial<JobRecord>): JobRecord {
  return {
    night: NIGHT,
    round: 1,
    slot: 1,
    id: "job_1",
    kind: "dep-bump",
    title: "bump a package",
    subjects: [],
    status: "committed",
    reason: null,
    sha: null,
    checks: [],
    diff: null,
    tirion: null,
    why: null,
    startedAt: "2026-12-18T20:00:00Z",
    endedAt: "2026-12-18T20:05:00Z",
    ...overrides
  };
}

function roundRecord(overrides: Partial<RoundRecord>): RoundRecord {
  return {
    night: NIGHT,
    round: 1,
    at: "2026-12-18T20:00:00Z",
    planSource: "foreman",
    planNote: null,
    inspector: "ok",
    inspectorNote: null,
    jobs: [],
    pushed: true,
    pushNote: null,
    prNumber: 12,
    ...overrides
  };
}

function observation(round: number): unknown {
  const flaky = { available: true, command: ["pnpm", "test"], runs: 3, runsWithResults: 3, failedRuns: 0, unparsedRuns: 0, tests: {}, flaky: [], alwaysFailing: [], totalTestRuns: 96 };
  return { night: NIGHT, round, at: "2026-12-18T20:00:00Z", flaky, sonarPr: null, prChecks: { available: false, reason: "none" } };
}

function stateFor(cfg: Config): void {
  const dir = nightDir(cfg, NIGHT);
  const redLint = { name: "lint", status: "red" as const, code: 1, ms: 10, tail: "line one\nline two\nline three" };
  const diff = { files: [], fileCount: 2, changedLines: 14 };
  appendJob(dir, job({ title: "bump zod", status: "committed", diff, checks: ["lint", "typecheck", "test"].map((name) => ({ name, status: "ok" as const, code: 0, ms: 1, tail: "" })) }), PLAIN);
  appendJob(dir, job({ slot: 2, id: "job_2", title: "fix lint", status: "failed", reason: "check lint is red", checks: [redLint] }), PLAIN);
  const tirion = { sessionId: null, status: "failed", exitCode: 1, classification: "failure", micros: null, finalText: `final ${SECRET} at ${HOME}/x`, runs: 1 };
  const failedTirion = { slot: 3, id: "job_3", kind: "sonar-fix" as const, title: "sonar fix", status: "failed" as const, tirion };
  appendJob(dir, job({ ...failedTirion, reason: `Tirion failed (exit 1, failure): boom ${SECRET} in ${HOME}/repo` }), PLAIN);
  appendJob(dir, job({ round: 2, id: "job_4", title: "docs", status: "skipped", reason: "night spend cap: $0.1000 left, a Tirion session may cost up to $1.0000" }), PLAIN);
  appendJob(dir, job({ round: 2, slot: 2, id: "job_5", title: "late bump", status: "dropped", reason: "Inspector: unrelated change" }), PLAIN);
  appendRound(dir, roundRecord({ planSource: "fallback", planNote: "the Foreman answer was not usable" }), PLAIN);
  writeJsonAtomic(join(dir, "pr.json"), { number: 12, url: "https://github.com/VanshajPoonia/spool/pull/12" });
  writeJsonAtomic(join(dir, "pushes.json"), [{ sha: "a".repeat(40), at: "2026-12-18T21:00:00Z" }]);
  for (const round of [1, 2]) writeJsonAtomic(join(dir, `observations-0${round}.json`), observation(round));
  const ledger = NightLedger.open(join(dir, "ledger.json"), { capUsd: cfg.target.limits.nightCapUsd, night: NIGHT });
  ledger.record(tirionSpend({ effective_model: "tirion-model", usage: { session: { estimated_usd_micros: 1_500_000, input_tokens: 10, output_tokens: 5 } } }, "job"));
  ledger.record(omegaSpend(0.25, "plan", "omega-model", { input: 100, output: 20 }));
  const log = [
    "2026-12-19T01:00:00+05:30 [shift] night starts",
    "2026-12-19T01:10:00+05:30 [round 1] resuming round 1 from its checkpoint",
    "2026-12-19T01:40:00+05:30 [round 1] round 1 done"
  ];
  mkdirSync(runDir(cfg, NIGHT), { recursive: true });
  writeFileSync(join(runDir(cfg, NIGHT), "run.log"), `${log.join("\n")}\n`);
}

function withNight(body: (cfg: Config, tmp: string) => void | Promise<void>, build = true): Promise<void> | void {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  const cfg = loadConfig({ env: { NP_HOME: tmp, NP_RUNS_DIR: join(tmp, "runs") } });
  if (build) stateFor(cfg);
  const cleanup = (): void => rmSync(tmp, { recursive: true, force: true });
  try {
    const done = body(cfg, tmp);
    if (done instanceof Promise) return done.finally(cleanup);
    cleanup();
  } catch (error) {
    cleanup();
    throw error;
  }
}

function render(cfg: Config): string {
  const facts = buildFacts(cfg, NIGHT);
  return assertEveryFailureListed(renderReport(facts, plainProse(facts)), facts);
}

test("headings come in the planned order with Didn't make it first", () => {
  withNight((cfg) => {
    const text = render(cfg);
    const found = text.split("\n").filter((line) => line.startsWith("## "));
    assert.deepEqual(found, HEADINGS);
    assert.ok(text.startsWith(`# Night Porter report: ${NIGHT}\n\n1 of 5 jobs made it. 4 did not, see below.\n\n## Didn't make it`));
  });
});

test("every job that did not make it is listed with reason, hint and tail", () => {
  withNight((cfg) => {
    const text = render(cfg);
    for (const id of ["job_2", "job_3", "job_4", "job_5"]) assert.ok(text.includes(`(\`${id}\`)`), id);
    assert.ok(text.includes("check lint is red"));
    assert.ok(text.includes("What to do: Run `pnpm lint` on the branch to see the error."));
    assert.ok(text.includes("  ```\n  line one\n  line two\n  line three\n  ```"));
    assert.ok(text.includes("- **sonar fix** (`job_3`), failed: Tirion failed (exit 1, failure)"));
    assert.ok(text.includes("What to do: Tirion did not finish."));
    assert.ok(text.includes("The night ran out of budget."));
    assert.ok(text.includes("The Inspector dropped it."));
  });
});

test("Ready for you has the pull request link and the job row", () => {
  withNight((cfg) => {
    const text = render(cfg);
    assert.ok(text.includes("Draft pull request: [#12](https://github.com/VanshajPoonia/spool/pull/12) on `nightshift/2026-12-18`."));
    assert.ok(text.includes("| bump zod (`job_1`) | 2 | 14 | lint ok, typecheck ok, test ok |"));
    assert.ok(text.includes("SonarQube gate on the pull request: not computed yet."));
  });
});

test("Flake watch sums the samples", () => {
  withNight((cfg) => {
    assert.ok(render(cfg).includes("0 flaky in 192 test runs over 2 samples."));
  });
});

test("Interruptions list the resume, the gap and the plan note", () => {
  withNight((cfg) => {
    const text = render(cfg);
    assert.ok(text.includes("- Resumed: resuming round 1 from its checkpoint"));
    assert.ok(text.includes("- Gap of 30 min from 2026-12-19T01:10:00+05:30 to 2026-12-19T01:40:00+05:30."));
    assert.ok(text.includes("- Round 1: the Foreman answer was not usable"));
  });
});

test("Shift stats show the spend and one row per model", () => {
  withNight((cfg) => {
    const text = render(cfg);
    assert.ok(text.includes("On duty from 2026-12-19T01:00:00+05:30 to 2026-12-19T01:40:00+05:30 (40m), 1 rounds, 1 Tirion sessions."));
    assert.ok(text.includes(`Spend: ${formatUsd(1_750_000)} of the ${formatUsd(cfg.target.limits.nightCapUsd * 1_000_000)} night cap.`));
    assert.ok(text.includes("| omega-model | $0.2500 | 100 | 20 | 1 |"));
    assert.ok(text.includes("| tirion-model | $1.5000 | 10 | 5 | 1 |"));
  });
});

test("an empty night still renders every section", () => {
  withNight((cfg) => {
    const text = render(cfg);
    for (const line of ["Nothing failed tonight.", "No pull request yet.", "None. The shift ran straight through.", "A quiet night: no job was planned.", "Nothing waits for you."]) {
      assert.ok(text.includes(line), line);
    }
    assert.ok(!text.includes("\u2014"));
  }, false);
});

test("writeReport leaves the files, no temp file and a stable report", () => {
  withNight((cfg) => {
    const build = (): string => {
      const facts = buildFacts(cfg, NIGHT);
      const markdown = assertEveryFailureListed(renderReport(facts, plainProse(facts)), facts);
      return writeReport(cfg, NIGHT, markdown, facts, PLAIN).reportPath;
    };
    const first = readFileSync(build(), "utf8");
    assert.deepEqual(readdirSync(runDir(cfg, NIGHT)).sort(), ["report.md", "run.log", "summary.json"]);
    assert.equal(readFileSync(build(), "utf8"), first);
    assert.equal(JSON.parse(readFileSync(join(runDir(cfg, NIGHT), "summary.json"), "utf8")).night, NIGHT);
  });
});

test("secrets and home paths never reach the report or the summary", () => {
  withNight((cfg) => {
    const facts = buildFacts(cfg, NIGHT);
    const markdown = renderReport(facts, plainProse(facts));
    assert.ok(markdown.includes(SECRET));
    writeReport(cfg, NIGHT, markdown, facts, SCRUBBER);
    for (const name of ["report.md", "summary.json"]) {
      const text = readFileSync(join(runDir(cfg, NIGHT), name), "utf8");
      assert.ok(!text.includes(SECRET), name);
      assert.ok(!text.includes(HOME), name);
    }
  });
});

test("assertEveryFailureListed adds a missing id and keeps a complete report", () => {
  withNight((cfg) => {
    const facts = buildFacts(cfg, NIGHT);
    const complete = renderReport(facts, plainProse(facts));
    assert.equal(assertEveryFailureListed(complete, facts), complete);
    const handMade = "# Report\n\n## Didn't make it\nNothing failed tonight.\n\n## Tomorrow\n";
    const fixed = assertEveryFailureListed(handMade, facts);
    assert.ok(fixed.includes("## Didn't make it\n- `job_2`: missing from the report, added by the check"));
    assert.ok(fixed.includes("- `job_5`: missing from the report, added by the check"));
  });
});

test("a corrupt middle line in rounds.jsonl still gives a report", () => {
  withNight((cfg) => {
    const path = join(nightDir(cfg, NIGHT), "rounds.jsonl");
    const line = readFileSync(path, "utf8");
    writeFileSync(path, `${line}{not json\n`);
    appendFileSync(path, line);
    const text = render(cfg);
    assert.ok(text.includes("could not read rounds.jsonl"));
    assert.ok(text.includes("## Interruptions"));
  });
});

test("hintFor covers the remaining reasons", () => {
  const hint = (reason: string | null): string => hintFor(job({ reason }));
  assert.match(hint("touches a forbidden path: .github"), /Too big or too sensitive/);
  assert.match(hint("changes 40 files"), /Too big or too sensitive/);
  assert.match(hint("could not be replayed"), /Inspector dropped it/);
  assert.match(hint("no change"), /found nothing to change/);
  assert.match(hint("odd"), /Look at the run log/);
  assert.match(hint(null), /Look at the run log/);
});

test("report --no-clerk exits 0 and prints the path and headline", async () => {
  await withNight(async (cfg, tmp) => {
    let out = "";
    let err = "";
    const io = { out: (t: string) => (out += t), err: (t: string) => (err += t) };
    const code = await main(["report", "--night", "2026-12-18", "--no-clerk"], io, { cfg, env: { NP_HOME: tmp } });
    assert.equal(code, 0, err);
    assert.ok(out.startsWith(`report: ${join(runDir(cfg, NIGHT), "report.md")}\n`));
    assert.ok(out.includes("1 of 5 jobs made it. 4 did not, see below."));
    assert.ok(existsSync(join(runDir(cfg, NIGHT), "report.md")));
  });
});
