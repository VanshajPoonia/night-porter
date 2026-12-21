import { join } from "node:path";
import { parseArgs } from "node:util";
import { doctorExitCode, formatDoctor, runDoctor } from "./doctor.ts";
import { findResumable } from "./checkpoint.ts";
import { assertNightId, loadConfig, nightDir, runDir, shiftLockPath } from "./config.ts";
import type { Config } from "./config.ts";
import { createExec } from "./exec.ts";
import type { Exec } from "./exec.ts";
import { prepareNightBranch } from "./jobs/clone.ts";
import { NightLedger } from "./ledger.ts";
import { LOCK_HELD_EXIT_CODE, LockHeldError, acquireLock } from "./lock.ts";
import type { Observers } from "./observe/index.ts";
import { createNightModel } from "./omega/models.ts";
import { roundDoneLine, runRound } from "./omega/round.ts";
import type { RoundContext } from "./omega/round.ts";
import { createTirionRunner } from "./omega/tirion.ts";
import type { TirionRunner } from "./omega/tirion.ts";
import { runDryRound } from "./round.ts";
import { createRunLog } from "./runlog.ts";
import { runHandover } from "./omega/handover.ts";
import { MAX_HOURS, MIN_HOURS, launchNight } from "./launch.ts";
import { realNightDeps, runNight } from "./night.ts";
import { fileURLToPath } from "node:url";
import { createScrubber } from "./scrub.ts";
import { formatVerdict, verifyLog } from "./verifyLog.ts";
import { readFileSync } from "node:fs";
import type { ModelProvider } from "@future-agi/omega-core";

export { runDryRound } from "./round.ts";

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
}

export interface CliDeps {
  cfg?: Config;
  exec?: Exec;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  nodeVersion?: string;
  observers?: Partial<Observers>;
  flakyRuns?: number;
  now?: () => Date;
  model?: ModelProvider;
  tirion?: TirionRunner;
}

const USAGE = `usage: node src/cli.ts <command> [options]

commands:
  doctor                                   check the tools, keys and the clone
  round --night <id> [--round <n>]   one full round: plan, jobs, publish (a -dry night never publishes)
  round --night <id> --dry-run [--round <n>] [--json]
                                           observe and print, publish nothing
                                           exit 3 when a shift already holds the lock
  verify-log <run.log>                     check the log spans 6 h with no gap over 25 min
  report --night <id> [--no-clerk]         write runs/<night>/report.md; the Clerk writes the prose unless --no-clerk
  night --night <id> --hours <h>           the shift loop in the foreground
  launch --night <id> --hours <h>          start the shift in the background, kept awake
  status                                   not built yet
`;

const USAGE_EXIT_CODE = 2;
const NOT_BUILT = ["status"];

class UsageError extends Error {}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseRoundFlag(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new UsageError(`--round must be a positive integer, got ${JSON.stringify(value)}`);
  return Number(value);
}

function newRoundContext(deps: CliDeps, cfg: Config, night: string, env: Record<string, string | undefined>): RoundContext {
  const scrubber = createScrubber({ env });
  const dir = nightDir(cfg, night);
  const exec = deps.exec ?? createExec();
  const ledger = NightLedger.open(join(dir, "ledger.json"), { capUsd: cfg.target.limits.nightCapUsd, night });
  const model = deps.model ?? createNightModel({ ledger, label: "round", apiKey: env[cfg.tirionKeyEnv] });
  const tirion = deps.tirion ?? createTirionRunner({ cfg, nightDirPath: dir, scrubber });
  const log = createRunLog({ dir: runDir(cfg, night), scrubber, now: deps.now });
  const { fetch, flakyRuns, observers, now } = deps;
  return { cfg, night, exec, env, scrubber, log, ledger, model, tirion, observers, fetch, flakyRuns: flakyRuns ?? 3, now, identity: cfg.target.commitIdentity ?? undefined };
}

// The clone is prepared before any model exists, so a broken clone fails before any spend.
async function fullRound(night: string, round: number | undefined, io: CliIo, deps: CliDeps, cfg: Config, env: Record<string, string | undefined>): Promise<number> {
  const lock = acquireLock(shiftLockPath(cfg), { night });
  try {
    const exec = deps.exec ?? createExec();
    await prepareNightBranch({ cfg, exec, env }, night, deps.now);
    const ctx = newRoundContext({ ...deps, exec }, cfg, night, env);
    const resumable = findResumable(nightDir(cfg, night), night);
    const outcome = await runRound(ctx, { round, resume: resumable?.saved });
    io.out(`round ${outcome.round} ${outcome.status}\n`);
    if (outcome.record !== null) io.out(`${ctx.scrubber.text(roundDoneLine(outcome.record))}\n`);
    return outcome.status === "succeeded" ? 0 : 1;
  } finally {
    lock.release();
  }
}

function verifyLogCommand(args: string[], io: CliIo): number {
  const [path, ...extra] = args;
  if (path === undefined || extra.length > 0) throw new UsageError("verify-log needs one <run.log> path");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    io.err(`cannot read ${path}\n`);
    return 1;
  }
  const verdict = verifyLog(text);
  io.out(formatVerdict(verdict));
  return verdict.ok ? 0 : 1;
}

function requireNight(night: string | undefined, command: string): string {
  if (night === undefined) throw new UsageError(`${command} needs --night <id>`);
  try {
    return assertNightId(night);
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
}

function clerkModel(deps: CliDeps, cfg: Config, night: string, env: Record<string, string | undefined>): ModelProvider {
  if (deps.model !== undefined) return deps.model;
  const ledger = NightLedger.open(join(nightDir(cfg, night), "ledger.json"), { capUsd: cfg.target.limits.nightCapUsd, night });
  return createNightModel({ ledger, label: "clerk", apiKey: env[cfg.tirionKeyEnv] });
}

// The report only reads state and writes the report, so it takes no lock.
async function reportCommand(args: string[], io: CliIo, deps: CliDeps, cfg: Config, env: Record<string, string | undefined>): Promise<number> {
  let values: { night?: string; "no-clerk"?: boolean };
  try {
    values = parseArgs({ args, options: { night: { type: "string" }, "no-clerk": { type: "boolean" } }, allowPositionals: false, strict: true }).values;
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
  const night = requireNight(values.night, "report");
  const scrubber = createScrubber({ env });
  const model = values["no-clerk"] === true ? null : clerkModel(deps, cfg, night, env);
  // Hand runs log to state: a late line in runs/<night>/run.log would break verify-log's gap check.
  const log = createRunLog({ dir: join(nightDir(cfg, night), "report"), scrubber, now: deps.now });
  const { reportPath, headline } = await runHandover({ cfg, night, scrubber, log, model });
  io.out(`report: ${reportPath}\n${scrubber.text(headline)}\n`);
  return 0;
}

function parseHours(value: string | undefined): number {
  const hours = value !== undefined && /^\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
  if (!(hours >= MIN_HOURS && hours <= MAX_HOURS)) throw new UsageError(`--hours must be a number from ${MIN_HOURS} to ${MAX_HOURS}, got ${JSON.stringify(value)}`);
  return hours;
}

// Both shift commands take the same flags and need the Anthropic key before anything starts.
function parseShiftArgs(args: string[], command: string, cfg: Config, env: Record<string, string | undefined>): { night: string; hours: number } {
  let values: { night?: string; hours?: string };
  try {
    values = parseArgs({ args, options: { night: { type: "string" }, hours: { type: "string" } }, allowPositionals: false, strict: true }).values;
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
  const night = requireNight(values.night, command);
  const hours = parseHours(values.hours);
  if (!env[cfg.tirionKeyEnv]) throw new Error(`${cfg.tirionKeyEnv} is not set`);
  return { night, hours };
}

async function nightCommand(args: string[], deps: CliDeps, cfg: Config, env: Record<string, string | undefined>): Promise<number> {
  const { night, hours } = parseShiftArgs(args, "night", cfg, env);
  const base = { cfg, night, hours, env, scrubber: createScrubber({ env }) };
  return runNight(base, realNightDeps(base, deps.exec ?? createExec()));
}

function launchCommand(args: string[], io: CliIo, cfg: Config, env: Record<string, string | undefined>): number {
  const { night, hours } = parseShiftArgs(args, "launch", cfg, env);
  launchNight({ cfg, night, hours, cliPath: fileURLToPath(import.meta.url), env, out: io.out });
  return 0;
}

async function roundCommand(args: string[], io: CliIo, deps: CliDeps, cfg: Config, env: Record<string, string | undefined>): Promise<number> {
  let values: { night?: string; "dry-run"?: boolean; round?: string; json?: boolean };
  try {
    values = parseArgs({
      args,
      options: {
        night: { type: "string" },
        "dry-run": { type: "boolean" },
        round: { type: "string" },
        json: { type: "boolean" }
      },
      allowPositionals: false,
      strict: true
    }).values;
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
  const night = requireNight(values.night, "round");
  const round = parseRoundFlag(values.round);
  if (values["dry-run"] !== true) return fullRound(night, round, io, deps, cfg, env);
  await runDryRound({
    cfg,
    night,
    round,
    json: values.json === true,
    exec: deps.exec ?? createExec(),
    env,
    fetch: deps.fetch,
    flakyRuns: deps.flakyRuns ?? 3,
    observers: deps.observers,
    now: deps.now,
    out: io.out
  });
  return 0;
}

export async function main(argv: string[], io: CliIo, deps: CliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const scrubber = createScrubber({ env });
  try {
    const [command, ...rest] = argv;
    if (command === undefined) {
      io.out(USAGE);
      return USAGE_EXIT_CODE;
    }
    if (command === "--help" || command === "-h") {
      io.out(USAGE);
      return 0;
    }
    if (NOT_BUILT.includes(command)) {
      io.err(`${command}: not built yet\n`);
      return USAGE_EXIT_CODE;
    }
    if (command === "verify-log") return verifyLogCommand(rest, io);
    if (command !== "doctor" && command !== "round" && command !== "report" && command !== "night" && command !== "launch") {
      io.err(`unknown command ${command}\n${USAGE}`);
      return USAGE_EXIT_CODE;
    }
    const cfg = deps.cfg ?? loadConfig();
    if (command === "doctor") {
      const checks = await runDoctor({
        cfg,
        exec: deps.exec ?? createExec(),
        env,
        fetch: deps.fetch ?? fetch,
        nodeVersion: deps.nodeVersion ?? process.version,
        platform: process.platform
      });
      io.out(scrubber.text(formatDoctor(checks)));
      return doctorExitCode(checks);
    }
    if (command === "report") return await reportCommand(rest, io, deps, cfg, env);
    if (command === "night") return await nightCommand(rest, deps, cfg, env);
    if (command === "launch") return launchCommand(rest, io, cfg, env);
    return await roundCommand(rest, io, deps, cfg, env);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${scrubber.text(error.message)}\n`);
      return USAGE_EXIT_CODE;
    }
    if (error instanceof LockHeldError) {
      io.err(`${scrubber.text(error.message)}\n`);
      return LOCK_HELD_EXIT_CODE;
    }
    io.err(`error: ${scrubber.text(messageOf(error))}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text)
  });
}
