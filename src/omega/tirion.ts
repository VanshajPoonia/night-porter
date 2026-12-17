import { join } from "node:path";
import { LocalSandbox, SubagentSupervisor, createShellSubagentProfile } from "@future-agi/omega-core";
import type { SubagentProfile } from "@future-agi/omega-core";
import type { Config } from "../config.ts";
import type { TirionSummary } from "../journal.ts";
import { tirionSpend } from "../ledger.ts";
import type { SpendEntry } from "../ledger.ts";
import type { Scrubber } from "../scrub.ts";
import { writeJsonAtomic } from "../statefiles.ts";

export const TIRION_PROMPT = "Do the upkeep task below. Follow AGENTS.md. Never run git commit, git push, git reset or gh.";

const EXIT_LOST = 75;
const EXIT_TERMINATED = 143;
const MAX_ATTEMPTS = 2;
const TAIL_LINES = 15;
const FINAL_TEXT_LIMIT = 2000;
const NAME_LIMIT = 120;
const GRACE_SEC = 60;

export function tirionArgs(cfg: Config): string[] {
  return [
    "--prompt",
    TIRION_PROMPT,
    "--cd",
    cfg.cloneDir,
    "--format",
    "result-json",
    "--access",
    "workspace",
    "--prompt-permission-mode",
    "fail-on-ask",
    "--timeout",
    String(cfg.target.limits.tirionTimeoutSec)
  ];
}

export interface TirionProfileOverrides {
  command?: string;
  argsPrefix?: string[];
  env?: Record<string, string>;
  timeoutMs?: number;
}

// The sandbox kills a run a minute after Tirion's own timeout, so Tirion gets to stop first.
export function tirionTimeoutMs(cfg: Config): number {
  return (cfg.target.limits.tirionTimeoutSec + GRACE_SEC) * 1000;
}

export function createTirionProfile(cfg: Config, overrides: TirionProfileOverrides = {}): SubagentProfile {
  return createShellSubagentProfile({
    id: "tirion",
    name: "Tirion",
    runtime: "code-agent",
    command: overrides.command ?? cfg.tirionBin,
    args: [...(overrides.argsPrefix ?? []), ...tirionArgs(cfg)],
    env: { TIRION_SETTINGS_PATH: cfg.tirionSettingsPath, ...overrides.env },
    timeoutMs: overrides.timeoutMs ?? tirionTimeoutMs(cfg),
    description: "Tirion makes one code change in the Spool clone."
  });
}

export function createTirionSandbox(cfg: Config, timeoutMs: number = tirionTimeoutMs(cfg)): LocalSandbox {
  // Only the key is secret; the other names are there because Tirion's shell tool may need them.
  // confineShell stays unset because Tirion runs its own shell sandbox and a second one can break it.
  return new LocalSandbox({
    mode: "local",
    root: cfg.cloneDir,
    inheritEnv: false,
    secretEnv: [cfg.tirionKeyEnv, "SHELL", "USER", "LOGNAME", "LANG"],
    timeoutMs
  });
}

export interface TirionOutcome {
  status: "ok" | "failed" | "timeout" | "lost";
  exitCode: number;
  timedOut: boolean;
  classification: string | null;
  outcomeStatus: string | null;
  sessionId: string | null;
  finalText: string;
  parsed: boolean;
  stderrTail: string;
  spends: SpendEntry[];
  runs: number;
}

export interface TirionRunInput {
  jobId: string;
  label: string;
  task: string;
}

export interface TirionRunner {
  run(input: TirionRunInput): Promise<TirionOutcome>;
}

export interface TirionRunnerOptions {
  cfg: Config;
  nightDirPath: string;
  scrubber: Scrubber;
  supervisor?: SubagentSupervisor;
  profile?: SubagentProfile;
  sandbox?: LocalSandbox;
  now?: () => Date;
}

interface Attempt {
  exitCode: number;
  timedOut: boolean;
  result: Record<string, unknown> | null;
  stderrTail: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" ? value : null;
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, NAME_LIMIT);
}

function tail(text: string): string {
  return text.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
}

function parseStdout(stdout: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(stdout.trim());
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function statusOf(attempt: Attempt): TirionOutcome["status"] {
  if (attempt.timedOut || attempt.exitCode === EXIT_TERMINATED) return "timeout";
  if (attempt.exitCode === EXIT_LOST) return "lost";
  const outcome = attempt.result?.outcome;
  const completed = isRecord(outcome) && outcome.status === "completed";
  return attempt.exitCode === 0 && completed ? "ok" : "failed";
}

function outcomeOf(attempt: Attempt, spends: SpendEntry[], runs: number): TirionOutcome {
  const outcome = attempt.result?.outcome;
  return {
    status: statusOf(attempt),
    exitCode: attempt.exitCode,
    timedOut: attempt.timedOut,
    classification: stringField(attempt.result, "exit_classification"),
    outcomeStatus: isRecord(outcome) ? stringField(outcome, "status") : null,
    sessionId: stringField(attempt.result, "session_id"),
    finalText: (stringField(attempt.result, "final_text") ?? "").slice(0, FINAL_TEXT_LIMIT),
    parsed: attempt.result !== null,
    stderrTail: attempt.stderrTail,
    spends,
    runs
  };
}

function failedOutcome(error: unknown, spends: SpendEntry[], runs: number): TirionOutcome {
  return {
    status: "failed",
    exitCode: 1,
    timedOut: false,
    classification: null,
    outcomeStatus: null,
    sessionId: null,
    finalText: "",
    parsed: false,
    stderrTail: error instanceof Error ? error.message : String(error),
    spends,
    runs
  };
}

export function createTirionRunner(options: TirionRunnerOptions): TirionRunner {
  const { cfg, nightDirPath, scrubber } = options;
  const supervisor = options.supervisor ?? new SubagentSupervisor();
  const profile = options.profile ?? createTirionProfile(cfg);
  const sandbox = options.sandbox ?? createTirionSandbox(cfg);
  const now = options.now ?? (() => new Date());

  async function attemptOnce(input: TirionRunInput, attempt: number, spends: SpendEntry[]): Promise<Attempt> {
    const started = await supervisor.start({
      task: input.task,
      profile,
      sandbox,
      timeoutMs: profile.timeoutMs,
      metadata: { jobId: input.jobId }
    });
    const done = await supervisor.wait(started.id);
    const run = done.result;
    const exitCode = run?.exitCode ?? 1;
    const timedOut = run?.timedOut ?? false;
    const stdout = run?.stdout ?? "";
    const stderrTail = tail(run?.stderr ?? done.error ?? "no result");
    const result = parseStdout(stdout);
    spends.push(tirionSpend(result ?? {}, input.label, now));
    const value = { jobId: input.jobId, attempt, exitCode, timedOut, result, stdoutTail: result === null ? tail(stdout) : "", stderrTail };
    writeJsonAtomic(join(nightDirPath, "tirion", `${safeName(input.jobId)}-${attempt}.json`), value, scrubber);
    return { exitCode, timedOut, result, stderrTail };
  }

  async function runAttempts(input: TirionRunInput, spends: SpendEntry[]): Promise<TirionOutcome> {
    let last = await attemptOnce(input, 1, spends);
    let runs = 1;
    // Exit 75 on the first attempt means the provider connection dropped, so one rerun is safe.
    while (last.exitCode === EXIT_LOST && runs < MAX_ATTEMPTS) {
      runs += 1;
      last = await attemptOnce(input, runs, spends);
    }
    return outcomeOf(last, spends, runs);
  }

  async function disposeQuietly(): Promise<void> {
    try {
      await sandbox.dispose();
    } catch {
      // A failed cleanup of the temp folder must not hide the run result.
    }
  }

  return {
    async run(input) {
      const spends: SpendEntry[] = [];
      try {
        return await runAttempts(input, spends);
      } catch (error) {
        return failedOutcome(error, spends, Math.max(1, spends.length));
      } finally {
        await disposeQuietly();
      }
    }
  };
}

export function summarizeOutcome(outcome: TirionOutcome): TirionSummary {
  const known = outcome.spends.flatMap((spend) => (spend.micros === null ? [] : [spend.micros]));
  return {
    sessionId: outcome.sessionId,
    status: outcome.status,
    exitCode: outcome.exitCode,
    classification: outcome.classification,
    micros: known.length === 0 ? null : known.reduce((sum, micros) => sum + micros, 0),
    finalText: outcome.finalText,
    runs: outcome.runs
  };
}
