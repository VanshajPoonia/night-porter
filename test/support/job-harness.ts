import "./git-repo.ts";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, nightDir, runDir } from "../../src/config.ts";
import type { Config } from "../../src/config.ts";
import type { Exec, ExecResult } from "../../src/exec.ts";
import { prepareNightBranch } from "../../src/jobs/clone.ts";
import { shortHash } from "../../src/jobs/candidates.ts";
import { planPath } from "../../src/jobs/runJob.ts";
import type { JobContext, PlannedJob, RoundPlan } from "../../src/jobs/runJob.ts";
import type { CheckName } from "../../src/jobs/verify.ts";
import { readTip } from "../../src/journal.ts";
import { NightLedger, tirionSpend } from "../../src/ledger.ts";
import type { DepBump } from "../../src/observe/deps.ts";
import type { TirionOutcome, TirionRunInput, TirionRunner } from "../../src/omega/tirion.ts";
import { createRunLog } from "../../src/runlog.ts";
import type { RunLog } from "../../src/runlog.ts";
import { createScrubber } from "../../src/scrub.ts";
import type { Scrubber } from "../../src/scrub.ts";
import { writeJsonAtomic } from "../../src/statefiles.ts";
import { createCompositeExec } from "./composite-exec.ts";
import type { ExecCall, FakeExec } from "./fake-exec.ts";
import { makeCloneFixture } from "./git-repo.ts";
import type { CloneFixture } from "./git-repo.ts";

const TARGET_JSON = fileURLToPath(new URL("../../config/target.json", import.meta.url));
const DEFAULT_NIGHT = "2026-12-18";
const FAKE_SPEND_MICROS = 50_000;
const CHECK_NAMES: readonly CheckName[] = ["lint", "typecheck", "test", "build"];

export interface FakeTirionStep {
  edit?: (cloneDir: string) => void;
  outcome?: Partial<TirionOutcome>;
}

export interface FakeTirion extends TirionRunner {
  inputs: TirionRunInput[];
  queue: FakeTirionStep[];
}

export function createFakeTirion(cloneDir: string): FakeTirion {
  const fake: FakeTirion = {
    inputs: [],
    queue: [],
    async run(input) {
      fake.inputs.push(input);
      const step = fake.queue.shift() ?? {};
      step.edit?.(cloneDir);
      const usage = { session: { estimated_usd_micros: FAKE_SPEND_MICROS, input_tokens: 1000, output_tokens: 100 } };
      return {
        status: "ok",
        exitCode: 0,
        timedOut: false,
        classification: "success",
        outcomeStatus: "completed",
        sessionId: "sess_fake",
        finalText: "done",
        parsed: true,
        stderrTail: "",
        spends: [tirionSpend({ usage, session_id: "sess_fake" }, input.label)],
        runs: 1,
        ...step.outcome
      };
    }
  };
  return fake;
}

export interface JobHarness {
  tmp: string;
  cfg: Config;
  fixture: CloneFixture;
  night: string;
  dir: string;
  scrubber: Scrubber;
  log: RunLog;
  ledger: NightLedger;
  exec: Exec;
  calls: ExecCall[];
  checkQueue: Partial<Record<CheckName, Partial<ExecResult>[]>>;
  installResults: Partial<ExecResult>[];
  tirion: FakeTirion;
  ctx(round?: number): JobContext;
  writePlan(round: number, jobs: PlannedJob[]): RoundPlan;
  cleanup(): void;
}

export interface JobHarnessOptions {
  night?: string;
  secret?: string;
  editTarget?: (json: Record<string, unknown>) => void;
}

function execResult(partial: Partial<ExecResult> | undefined): ExecResult {
  return { code: 0, stdout: "ok", stderr: "", ms: 0, timedOut: false, ...partial };
}

// The last queued answer sticks, so one entry answers every later call.
function nextAnswer(queue: Partial<ExecResult>[] | undefined): Partial<ExecResult> | undefined {
  if (queue === undefined) return undefined;
  return queue.length > 1 ? queue.shift() : queue[0];
}

function createFakePnpm(
  checkQueue: JobHarness["checkQueue"],
  installResults: Partial<ExecResult>[]
): FakeExec {
  const exec: Exec = {
    async run(cmd, args) {
      if (cmd !== "pnpm") throw new Error(`fake exec has no entry for command ${cmd}`);
      if (args[0] === "install") return execResult({ stdout: "", ...installResults.shift() });
      const name = CHECK_NAMES.find((candidate) => candidate === args[0]);
      if (name === undefined) throw new Error(`fake exec has no entry for pnpm ${args.join(" ")}`);
      return execResult(nextAnswer(checkQueue[name]));
    }
  };
  return { exec, calls: [] };
}

function loadTargetConfig(tmp: string, options: JobHarnessOptions): Config {
  const env = { NP_HOME: tmp, NP_RUNS_DIR: join(tmp, "runs") };
  if (options.editTarget === undefined) return loadConfig({ env });
  const targetPath = join(tmp, "target.json");
  copyFileSync(TARGET_JSON, targetPath);
  const json = JSON.parse(readFileSync(targetPath, "utf8")) as Record<string, unknown>;
  options.editTarget(json);
  writeFileSync(targetPath, JSON.stringify(json));
  return loadConfig({ env, targetPath });
}

export async function createJobHarness(options: JobHarnessOptions = {}): Promise<JobHarness> {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const night = options.night ?? DEFAULT_NIGHT;
    const cfg = loadTargetConfig(tmp, options);
    const fixture = makeCloneFixture(tmp);
    const checkQueue: JobHarness["checkQueue"] = {};
    const installResults: Partial<ExecResult>[] = [];
    const composite = createCompositeExec(createFakePnpm(checkQueue, installResults));
    const env = { PATH: process.env.PATH, HOME: tmp };
    await prepareNightBranch({ cfg, exec: composite.exec, env }, night);
    const dir = nightDir(cfg, night);
    const scrubber = createScrubber({ env: options.secret === undefined ? {} : { SONAR_TOKEN: options.secret } });
    const log = createRunLog({ dir: runDir(cfg, night), scrubber });
    const ledger = NightLedger.open(join(dir, "ledger.json"), { capUsd: cfg.target.limits.nightCapUsd, night });
    const tirion = createFakeTirion(fixture.cloneDir);
    return {
      tmp,
      cfg,
      fixture,
      night,
      dir,
      scrubber,
      log,
      ledger,
      exec: composite.exec,
      calls: composite.calls,
      checkQueue,
      installResults,
      tirion,
      ctx(round = 1) {
        const jobEnv = { PATH: process.env.PATH, HOME: tmp, NP_ANTHROPIC_API_KEY: "fake-key-123456" };
        return { cfg, night, round, exec: composite.exec, scrubber, log, ledger, tirion, env: jobEnv };
      },
      writePlan(round, jobs) {
        const baseTip = readTip(dir) ?? fixture.baseSha;
        const plan: RoundPlan = { night, round, source: "foreman", note: null, baseTip, jobs, skipped: [], createdAt: new Date().toISOString() };
        writeJsonAtomic(planPath(dir, round), plan);
        return plan;
      },
      cleanup() {
        rmSync(tmp, { recursive: true, force: true });
      }
    };
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
}

export function docsCandidate(routes: string[] = ["/board/plan"]): PlannedJob {
  return {
    id: `docs-drift/routes-${shortHash(routes.join(","))}`,
    kind: "docs-drift",
    title: `Add ${routes.join(", ")} to the README route table`,
    summary: `${routes.length} missing README route`,
    subjects: routes,
    usesTirion: true,
    inputs: { kind: "docs-drift", routes: routes.map((route) => ({ route, source: "src/app/board/plan/page.tsx" })) },
    why: null
  };
}

export function depBump(name: string, from: string, to: string, dependencyType = "dependencies", style: DepBump["style"] = "exact"): DepBump {
  const specifier = style === "caret" ? `^${to}` : to;
  return { name, from, to, specifier, style, dependencyType, group: null };
}

export function depCandidate(bumps: DepBump[]): PlannedJob {
  const subjects = bumps.map((bump) => `${bump.name}@${bump.to}`);
  return {
    id: `dep-bump/${subjects.join("+")}`,
    kind: "dep-bump",
    title: `Bump ${bumps.map((bump) => bump.name).join(", ")}`,
    summary: bumps.map((bump) => `${bump.name} ${bump.from} to ${bump.to}`).join(", "),
    subjects,
    usesTirion: false,
    inputs: { kind: "dep-bump", bumps },
    why: null
  };
}

export function sonarCandidate(file = "src/lib/a.ts"): PlannedJob {
  const issue = { key: "AX-1", rule: "typescript:S1481", severity: "LOW" as const, type: "CODE_SMELL", file, line: 1, message: "Remove the unused variable.", effort: null };
  return {
    id: `sonar-fix/${file}-${shortHash(issue.key)}`,
    kind: "sonar-fix",
    title: `Fix 1 SonarQube issue in ${file}`,
    summary: `1 issue in ${file}: ${issue.rule}`,
    subjects: [issue.key],
    usesTirion: true,
    inputs: { kind: "sonar-fix", file, issues: [issue] },
    why: null
  };
}
