import { join } from "node:path";
import { setTimeout as sleepFor } from "node:timers/promises";
import { findResumable, latestRound } from "./checkpoint.ts";
import type { SavedCheckpoint } from "./checkpoint.ts";
import { nightDir, runDir, shiftLockPath } from "./config.ts";
import type { Config } from "./config.ts";
import { runDoctor } from "./doctor.ts";
import type { DoctorCheck } from "./doctor.ts";
import type { Exec } from "./exec.ts";
import { prepareNightBranch } from "./jobs/clone.ts";
import type { NightInfo } from "./journal.ts";
import { NightLedger } from "./ledger.ts";
import { acquireLock } from "./lock.ts";
import type { Lock } from "./lock.ts";
import { runHandover } from "./omega/handover.ts";
import type { HandoverResult } from "./omega/handover.ts";
import { createNightModel } from "./omega/models.ts";
import { runRound } from "./omega/round.ts";
import type { RoundContext, RoundOutcome } from "./omega/round.ts";
import { createTirionRunner } from "./omega/tirion.ts";
import { createRunLog, formatIst } from "./runlog.ts";
import type { RunLog } from "./runlog.ts";
import type { Scrubber } from "./scrub.ts";
import { formatDuration } from "./verifyLog.ts";

export const LAST_ROUND_MARGIN_MS = 30 * 60_000;
export const HEARTBEAT_MS = 10 * 60_000;
export const WAKE_SLACK_MS = 5 * 60_000;

const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;
const MAX_REJECTED_FOREMAN_ROUNDS = 2;
const MAX_ERROR_ROUNDS = 3;
const REJECTED_PREFIX = "Foreman answer rejected";
const SIGNAL_EXIT_CODES: [NodeJS.Signals, number][] = [
  ["SIGINT", 130],
  ["SIGTERM", 143]
];

export interface NightBase {
  cfg: Config;
  night: string;
  hours: number;
  env: Record<string, string | undefined>;
  scrubber: Scrubber;
}

export interface NightDeps {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  doctor: () => Promise<DoctorCheck[]>;
  prepare: () => Promise<NightInfo>;
  round: (options: { resume?: SavedCheckpoint }) => Promise<RoundOutcome>;
  handover: (options: { useModel: boolean }) => Promise<HandoverResult>;
  tickMs: number;
  heartbeatMs: number;
  marginMs: number;
}

interface ShiftState {
  stopped: boolean;
  modelsStopped: boolean;
  errorsInRow: number;
  rejectedInRow: number;
  running: number | null;
  nextAt: Date | null;
}

interface Shift {
  base: NightBase;
  deps: NightDeps;
  log: RunLog;
  state: ShiftState;
  dir: string;
  limit: number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function minutesSince(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / MS_PER_MINUTE);
}

// Logs the stop, frees the lock and leaves with the usual signal exit code.
function installSignalHandlers(log: RunLog, lock: Lock): () => void {
  const entries = SIGNAL_EXIT_CODES.map(([signal, code]) => {
    const handler = (): void => {
      log.line(`shift stopped by ${signal}`);
      lock.release();
      process.exit(code);
    };
    process.once(signal, handler);
    return { signal, handler };
  });
  return () => {
    for (const { signal, handler } of entries) process.removeListener(signal, handler);
  };
}

function isRejectedForeman(outcome: RoundOutcome): boolean {
  const record = outcome.record;
  return record?.planSource === "fallback" && record.planNote?.startsWith(REJECTED_PREFIX) === true;
}

function noteOutcome(shift: Shift, outcome: RoundOutcome): void {
  const { state } = shift;
  state.errorsInRow = 0;
  state.rejectedInRow = isRejectedForeman(outcome) ? state.rejectedInRow + 1 : 0;
}

function applyStopRules(shift: Shift): void {
  const { state, log } = shift;
  if (state.rejectedInRow >= MAX_REJECTED_FOREMAN_ROUNDS && !state.modelsStopped) {
    log.line("two rounds in a row without a usable Foreman answer, no more model calls tonight");
    state.modelsStopped = true;
    state.stopped = true;
  }
  if (state.errorsInRow >= MAX_ERROR_ROUNDS) {
    log.line("three round errors in a row, ending the shift early");
    state.stopped = true;
  }
}

async function playRound(shift: Shift, resume?: SavedCheckpoint): Promise<void> {
  const { deps, log, state } = shift;
  const start = deps.now();
  state.running = resume?.round ?? (latestRound(shift.dir) ?? 0) + 1;
  try {
    const outcome = await deps.round({ resume });
    log.line(`round ${outcome.round} finished: ${outcome.status} in ${minutesSince(start, deps.now())}m`, outcome.round);
    noteOutcome(shift, outcome);
  } catch (error) {
    state.errorsInRow += 1;
    state.rejectedInRow = 0;
    log.line(`round error: ${messageOf(error)}`);
  } finally {
    state.running = null;
  }
  applyStopRules(shift);
}

async function waitForTick(shift: Shift, start: Date): Promise<void> {
  const { deps, state } = shift;
  const next = start.getTime() + deps.tickMs;
  state.nextAt = new Date(next);
  const now = deps.now().getTime();
  const waitMs = Math.min(next, shift.limit) - now;
  if (next > now && waitMs > 0) await deps.sleep(waitMs);
}

async function playAndWait(shift: Shift, resume?: SavedCheckpoint): Promise<void> {
  const start = shift.deps.now();
  await playRound(shift, resume);
  if (!shift.state.stopped) await waitForTick(shift, start);
}

async function runRounds(shift: Shift): Promise<void> {
  const found = findResumable(shift.dir, shift.base.night);
  if (found !== null) await playAndWait(shift, found.saved);
  while (!shift.state.stopped && shift.deps.now().getTime() < shift.limit) {
    await playAndWait(shift);
  }
  if (!shift.state.stopped) shift.log.line("last round margin reached, no new rounds");
}

// The run log line for a heartbeat that came late because the machine slept, or null.
export function wakeLine(lastMs: number, nowMs: number, heartbeatMs: number): string | null {
  const gap = nowMs - lastMs;
  if (gap <= heartbeatMs + WAKE_SLACK_MS) return null;
  return `woke after ${formatDuration(gap)} without a heartbeat, last beat at ${formatIst(new Date(lastMs))}`;
}

function startHeartbeat(shift: Shift): NodeJS.Timeout {
  const { log, state } = shift;
  let last = shift.deps.now().getTime();
  const timer = setInterval(() => {
    const now = shift.deps.now().getTime();
    const wake = wakeLine(last, now, shift.deps.heartbeatMs);
    if (wake !== null) log.line(wake);
    last = now;
    if (state.running !== null) log.line(`heartbeat: round ${state.running} running`);
    else if (state.nextAt !== null) log.line(`heartbeat: next round at ${formatIst(state.nextAt)}`);
  }, shift.deps.heartbeatMs);
  timer.unref();
  return timer;
}

async function handoverStep(shift: Shift): Promise<void> {
  const { log, deps, state } = shift;
  try {
    const result = await deps.handover({ useModel: !state.modelsStopped });
    log.line(`handover done: ${result.reportPath}`);
  } catch (error) {
    log.line(`handover error: ${messageOf(error)}`);
  }
}

// Returns false when the doctor found a failure.
async function checkTools(shift: Shift): Promise<boolean> {
  const checks = await shift.deps.doctor();
  for (const item of checks) shift.log.line(`doctor ${item.status} ${item.name}: ${item.detail}`);
  if (!checks.some((item) => item.status === "fail")) return true;
  shift.log.line("doctor failed, shift not started");
  return false;
}

async function roundsWithHeartbeat(shift: Shift): Promise<void> {
  const timer = startHeartbeat(shift);
  try {
    await runRounds(shift);
  } finally {
    clearInterval(timer);
  }
}

async function runShift(base: NightBase, deps: NightDeps, log: RunLog, lock: Lock): Promise<number> {
  const deadline = new Date(deps.now().getTime() + base.hours * MS_PER_HOUR);
  const state: ShiftState = { stopped: false, modelsStopped: false, errorsInRow: 0, rejectedInRow: 0, running: null, nextAt: null };
  const shift: Shift = { base, deps, log, state, dir: nightDir(base.cfg, base.night), limit: deadline.getTime() - deps.marginMs };
  log.line(`shift started: night ${base.night} for ${base.hours} h, deadline ${formatIst(deadline)}`);
  if (!(await checkTools(shift))) return 1;
  const info = await deps.prepare();
  log.line(`night branch ${info.branch} at ${info.baseSha.slice(0, 7)}`);
  await roundsWithHeartbeat(shift);
  await handoverStep(shift);
  lock.release();
  log.line("shift ended");
  return 0;
}

export async function runNight(base: NightBase, deps: NightDeps): Promise<number> {
  const lockLines: string[] = [];
  const lock = acquireLock(shiftLockPath(base.cfg), { night: base.night, log: (line) => lockLines.push(line) });
  let removeHandlers = (): void => {};
  try {
    const log = createRunLog({ dir: runDir(base.cfg, base.night), scrubber: base.scrubber });
    for (const line of lockLines) log.line(line);
    removeHandlers = installSignalHandlers(log, lock);
    return await runShift(base, deps, log, lock);
  } finally {
    removeHandlers();
    lock.release();
  }
}

function openLedger(base: NightBase): NightLedger {
  const { cfg, night } = base;
  return NightLedger.open(join(nightDir(cfg, night), "ledger.json"), { capUsd: cfg.target.limits.nightCapUsd, night });
}

async function realRound(base: NightBase, exec: Exec, options: { resume?: SavedCheckpoint }): Promise<RoundOutcome> {
  const { cfg, night, env, scrubber } = base;
  const ledger = openLedger(base);
  const model = createNightModel({ ledger, label: "round", apiKey: env[cfg.tirionKeyEnv] });
  const tirion = createTirionRunner({ cfg, nightDirPath: nightDir(cfg, night), scrubber });
  const log = createRunLog({ dir: runDir(cfg, night), scrubber });
  const ctx: RoundContext = { cfg, night, exec, env, scrubber, log, ledger, model, tirion, flakyRuns: 3, identity: cfg.target.commitIdentity ?? undefined };
  return runRound(ctx, options);
}

async function realHandover(base: NightBase, options: { useModel: boolean }): Promise<HandoverResult> {
  const { cfg, night, env, scrubber } = base;
  const log = createRunLog({ dir: runDir(cfg, night), scrubber });
  const model = options.useModel ? createNightModel({ ledger: openLedger(base), label: "clerk", apiKey: env[cfg.tirionKeyEnv] }) : null;
  return runHandover({ cfg, night, scrubber, log, model });
}

export function realNightDeps(base: NightBase, exec: Exec): NightDeps {
  const { cfg, night, env } = base;
  return {
    now: () => new Date(),
    sleep: (ms) => sleepFor(ms),
    doctor: () => runDoctor({ cfg, exec, env, fetch, nodeVersion: process.version, platform: process.platform }),
    prepare: () => prepareNightBranch({ cfg, exec, env }, night),
    round: (options) => realRound(base, exec, options),
    handover: (options) => realHandover(base, options),
    tickMs: cfg.target.limits.tickMinutes * MS_PER_MINUTE,
    heartbeatMs: HEARTBEAT_MS,
    marginMs: LAST_ROUND_MARGIN_MS
  };
}
