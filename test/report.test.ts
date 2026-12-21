import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import { nightDir, runDir } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { appendJob, appendRound, readRounds } from "../src/journal.ts";
import type { RoundRecord } from "../src/journal.ts";
import { planPath } from "../src/jobs/runJob.ts";
import { formatUsd } from "../src/ledger.ts";
import { writeReport } from "../src/report/deliver.ts";
import { buildFacts, mergeModels } from "../src/report/facts.ts";
import { assertEveryFailureListed, collapseNotes, hintFor, plainProse, renderReport } from "../src/report/render.ts";
import { HOME, NIGHT, PLAIN, SCRUBBER, SECRET, job, withNight } from "./support/report-state.ts";

const HEADINGS = ["## Didn't make it", "## Ready for you", "## Left for a person", "## Flake watch", "## Interruptions", "## Shift stats", "## Tomorrow"];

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
    assert.ok(text.includes("| bump zod (`job_1`) | 2 | 14 | lint ok, typecheck ok, test ok | yes |"));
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

test("Shift stats state the asleep time from the gaps", () => {
  withNight((cfg) => {
    assert.ok(render(cfg).includes("Asleep for 30m of that (gaps over 25 minutes in the run log), awake for 10m."));
  });
});

test("a wake line in the run log shows under Interruptions", () => {
  withNight((cfg) => {
    appendFileSync(
      join(runDir(cfg, NIGHT), "run.log"),
      "2026-12-19T01:40:30+05:30 [shift] woke after 30m without a heartbeat, last beat at 2026-12-19T01:10:00+05:30\n"
    );
    const text = render(cfg);
    assert.ok(text.includes("- Woke: woke after 30m"));
  });
});

test("an empty night has no Asleep line", () => {
  withNight((cfg) => {
    assert.ok(!render(cfg).includes("Asleep for"));
  }, false);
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

function unpushedRound2(): RoundRecord {
  return {
    night: NIGHT,
    round: 2,
    at: "2026-12-18T22:00:00Z",
    planSource: "foreman",
    planNote: null,
    inspector: "ok",
    inspectorNote: null,
    jobs: [],
    pushed: false,
    pushNote: null,
    prNumber: 12
  };
}

test("a committed job after the last push waits on the local branch", () => {
  withNight((cfg) => {
    const dir = nightDir(cfg, NIGHT);
    appendRound(dir, unpushedRound2(), PLAIN);
    appendJob(dir, job({ round: 2, id: "job_9", title: "later bump", status: "committed" }), PLAIN);
    const facts = buildFacts(cfg, NIGHT);
    assert.deepEqual(facts.landed, { committed: 2, pushed: 1, waiting: 1, pushedIds: ["job_1"] });
    const text = render(cfg);
    assert.ok(text.includes("Committed tonight: 2. On the pull request: 1. Waiting on the local branch: 1."));
    const row = text.split("\n").find((line) => line.includes("(`job_9`)"));
    assert.ok(row?.endsWith("| no |"), row);
    assert.ok(text.includes("2 of 6 jobs made it. 1 are on the pull request, 1 wait on the local branch."));
  });
});

test("with every round unpushed nothing is on the pull request", () => {
  withNight((cfg) => {
    const path = join(nightDir(cfg, NIGHT), "rounds.jsonl");
    const unpushed = readRounds(nightDir(cfg, NIGHT)).map((record) => ({ ...record, pushed: false }));
    writeFileSync(path, `${unpushed.map((record) => JSON.stringify(record)).join("\n")}\n`);
    const { landed } = buildFacts(cfg, NIGHT);
    assert.equal(landed.pushed, 0);
    assert.equal(landed.waiting, landed.committed);
    assert.deepEqual(landed.pushedIds, []);
  });
});

test("with no waiting jobs the plain headline is unchanged", () => {
  withNight((cfg) => {
    const facts = buildFacts(cfg, NIGHT);
    assert.equal(facts.landed.waiting, 0);
    assert.equal(plainProse(facts).headline, "1 of 5 jobs made it. 4 did not, see below.");
  });
});

function writePlan(dir: string, round: number, skipped: { id: string; why: string }[]): void {
  const file = planPath(dir, round);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ night: NIGHT, round, source: "foreman", jobs: [], skipped, baseTip: "b", createdAt: "2026-12-18T20:00:00Z" }));
}

test("Left for a person drops a skip that a later round did and lists a repeat once", () => {
  withNight((cfg) => {
    const dir = nightDir(cfg, NIGHT);
    writePlan(dir, 1, [{ id: "sonar-fix/a", why: "first" }, { id: "sonar-fix/b", why: "first" }]);
    writePlan(dir, 2, [{ id: "sonar-fix/b", why: "later" }]);
    appendJob(dir, job({ round: 2, slot: 3, id: "sonar-fix/a", status: "committed" }), PLAIN);
    const { left } = buildFacts(cfg, NIGHT);
    assert.equal(left.filter((item) => item.what === "sonar-fix/a").length, 0);
    const b = left.filter((item) => item.what === "sonar-fix/b");
    assert.equal(b.length, 1);
    assert.equal(b[0].why, "the Foreman skipped it: later");
  });
});

test("Left for a person leaves out a skipped id whose job failed", () => {
  withNight((cfg) => {
    const dir = nightDir(cfg, NIGHT);
    writePlan(dir, 1, [{ id: "sonar-fix/c", why: "first" }]);
    appendJob(dir, job({ round: 1, slot: 3, id: "sonar-fix/c", status: "failed", reason: "check lint is red" }), PLAIN);
    assert.equal(buildFacts(cfg, NIGHT).left.some((item) => item.what === "sonar-fix/c"), false);
  });
});

test("Left for a person keeps a candidate with no job record", () => {
  withNight((cfg) => {
    const dir = nightDir(cfg, NIGHT);
    mkdirSync(join(dir, "round-01"), { recursive: true });
    writeFileSync(join(dir, "round-01", "candidates.json"), JSON.stringify({ candidates: [], left: [{ what: "src/field.ts", why: "too big" }] }));
    assert.deepEqual(buildFacts(cfg, NIGHT).left, [{ what: "src/field.ts", why: "too big" }]);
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

const CAP_NOTE = "push cap of 3 reached, commits wait for the morning";

test("collapseNotes joins a run of the same note on consecutive rounds", () => {
  const notes = Array.from({ length: 12 }, (_, i) => ({ round: i + 4, note: CAP_NOTE }));
  assert.deepEqual(collapseNotes(notes), [`- Rounds 4 to 15: ${CAP_NOTE}`]);
});

test("collapseNotes keeps a gap or a different note apart", () => {
  assert.equal(collapseNotes([{ round: 4, note: CAP_NOTE }, { round: 6, note: CAP_NOTE }]).length, 2);
  assert.deepEqual(collapseNotes([{ round: 4, note: "a" }, { round: 5, note: "b" }]), ["- Round 4: a", "- Round 5: b"]);
});

test("mergeModels folds a prefixed and a bare model name into one row", () => {
  const rows = [
    { model: "anthropic:claude-haiku-5-5", micros: 9_200, inputTokens: 39_026, outputTokens: 10_634, calls: 31 },
    { model: "claude-haiku-5-5", micros: 66_200, inputTokens: 1_357_619, outputTokens: 28_028, calls: 21 }
  ];
  assert.deepEqual(mergeModels(rows), [{ model: "claude-haiku-5-5", micros: 75_400, inputTokens: 1_396_645, outputTokens: 38_662, calls: 52 }]);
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
