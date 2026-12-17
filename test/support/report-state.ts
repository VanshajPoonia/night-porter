import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, nightDir, runDir } from "../../src/config.ts";
import type { Config } from "../../src/config.ts";
import { appendJob, appendRound } from "../../src/journal.ts";
import type { JobRecord, RoundRecord } from "../../src/journal.ts";
import { NightLedger, omegaSpend, tirionSpend } from "../../src/ledger.ts";
import { createScrubber } from "../../src/scrub.ts";
import { writeJsonAtomic } from "../../src/statefiles.ts";

export const NIGHT = "2026-12-18";
export const SECRET = "planted-secret-123456";
export const HOME = "/home/fake-user";
export const PLAIN = createScrubber({ env: {}, home: "/nowhere" });
export const SCRUBBER = createScrubber({ env: { SONAR_TOKEN: SECRET }, home: HOME });

export function job(overrides: Partial<JobRecord>): JobRecord {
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

function writeJobs(cfg: Config): void {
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
}

function writeRest(cfg: Config): void {
  const dir = nightDir(cfg, NIGHT);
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

export function stateFor(cfg: Config): void {
  writeJobs(cfg);
  writeRest(cfg);
}

export function withNight(body: (cfg: Config, tmp: string) => void | Promise<void>, build = true): Promise<void> | void {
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
