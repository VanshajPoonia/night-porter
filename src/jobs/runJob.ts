import { join } from "node:path";
import { roundDir } from "../checkpoint.ts";
import { nightDir } from "../config.ts";
import type { Config } from "../config.ts";
import type { Exec } from "../exec.ts";
import { appendJob, latestByJob, readJobs, readNightInfo, readTip, writeTip } from "../journal.ts";
import type { CheckResult, DiffStat, JobRecord, JobStatus, NightInfo, TirionSummary } from "../journal.ts";
import { formatUsd } from "../ledger.ts";
import type { NightLedger } from "../ledger.ts";
import { summarizeOutcome } from "../omega/tirion.ts";
import type { TirionOutcome, TirionRunner } from "../omega/tirion.ts";
import type { RunLog } from "../runlog.ts";
import type { DepBump } from "../observe/deps.ts";
import type { Scrubber } from "../scrub.ts";
import { readJsonFile } from "../statefiles.ts";
import { repairTaskText, taskText } from "./candidates.ts";
import type { Candidate } from "./candidates.ts";
import { checkEnv, commitMessage, commitStaged, findJobCommit, installDeps, resetClone, stageAll } from "./clone.ts";
import type { CloneOptions } from "./clone.ts";
import { applyBumps } from "./depBump.ts";
import { checkDiffLimits, diffStat } from "./limits.ts";
import { firstRed, runChecks } from "./verify.ts";
import type { CheckName } from "./verify.ts";

export interface JobContext {
  cfg: Config;
  night: string;
  round: number;
  exec: Exec;
  scrubber: Scrubber;
  log: RunLog;
  ledger: NightLedger;
  tirion: TirionRunner;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  identity?: { name: string; email: string };
}

export interface PlannedJob extends Candidate {
  why: string | null;
}

export interface RoundPlan {
  night: string;
  round: number;
  source: "foreman" | "fallback" | "none";
  note: string | null;
  baseTip: string;
  jobs: PlannedJob[];
  skipped: { id: string; why: string }[];
  createdAt: string;
}

export interface SlotResult {
  slot: number;
  id: string | null;
  status: JobStatus | "empty";
  sha: string | null;
  reason: string | null;
  inspectBrief: string;
}

interface Slot {
  ctx: JobContext;
  slot: number;
  plan: RoundPlan;
  job: PlannedJob;
  dir: string;
  opts: CloneOptions;
  startedAt: string;
}

interface Work {
  checks: CheckResult[];
  diff: DiffStat | null;
  tirion: TirionSummary | null;
}

type Extra = Partial<Pick<JobRecord, "reason" | "sha" | "checks" | "diff" | "tirion">>;

class JobFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobFailure";
  }
}

const SLOT_COUNT = 3;
const DEP_CHECKS: readonly CheckName[] = ["lint", "typecheck", "test", "build"];
const DONE_STATUSES: readonly JobStatus[] = ["committed", "failed", "skipped", "dropped"];
const SHORT_SHA = 7;
const FINAL_TEXT_BRIEF = 400;
const MICROS_PER_USD = 1_000_000;

export function planPath(nightDirPath: string, round: number): string {
  return join(roundDir(nightDirPath, round), "plan.json");
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function say(s: Slot, text: string): void {
  s.ctx.log.line(`job_${s.slot} ${text}`, s.ctx.round);
}

function writeRecord(s: Slot, status: JobStatus, extra: Extra): JobRecord {
  const { ctx, job } = s;
  const now = ctx.now ?? (() => new Date());
  const record: JobRecord = {
    night: ctx.night,
    round: ctx.round,
    slot: s.slot,
    id: job.id,
    kind: job.kind,
    title: job.title,
    subjects: job.subjects,
    status,
    reason: extra.reason ?? null,
    sha: extra.sha ?? null,
    checks: extra.checks ?? [],
    diff: extra.diff ?? null,
    tirion: extra.tirion ?? null,
    why: job.why,
    startedAt: s.startedAt,
    endedAt: now().toISOString()
  };
  appendJob(s.dir, record, ctx.scrubber);
  return record;
}

function finish(s: Slot, record: JobRecord): SlotResult {
  return {
    slot: s.slot,
    id: record.id,
    status: record.status,
    sha: record.sha,
    reason: record.reason,
    inspectBrief: buildInspectBrief(s.plan, readJobs(s.dir), s.ctx.round)
  };
}

function scrubResult(scrubber: Scrubber, result: SlotResult): SlotResult {
  return JSON.parse(scrubber.text(JSON.stringify(result))) as SlotResult;
}

function doneRecord(s: Slot): JobRecord | null {
  const latest = latestByJob(readJobs(s.dir)).get(s.job.id);
  if (latest === undefined || latest.round !== s.ctx.round) return null;
  return DONE_STATUSES.includes(latest.status) ? latest : null;
}

function adoptFoundCommit(s: Slot, found: string): JobRecord {
  writeTip(s.dir, found);
  const record = writeRecord(s, "committed", { sha: found, reason: "found its commit after a restart" });
  say(s, `already done (sha ${found.slice(0, SHORT_SHA)}), skipped`);
  return record;
}

function skipForSpend(s: Slot): JobRecord | null {
  const { ledger, cfg } = s.ctx;
  const cap = cfg.target.limits.tirionCapUsd;
  if (!s.job.usesTirion || ledger.canAfford(cap, cap)) return null;
  const capMicros = Math.round(cap * MICROS_PER_USD);
  const reason = `night spend cap: ${formatUsd(ledger.remainingMicros())} left, a Tirion session may cost up to ${formatUsd(capMicros)}`;
  say(s, `${s.job.id} skipped: ${reason}`);
  return writeRecord(s, "skipped", { reason });
}

async function runTirion(s: Slot, work: Work, label: string, task: string): Promise<TirionOutcome> {
  const { ctx, job } = s;
  const outcome = await ctx.tirion.run({ jobId: job.id, label, task });
  for (const spend of outcome.spends) ctx.ledger.record(spend);
  work.tirion = summarizeOutcome(outcome);
  const cost = work.tirion.micros === null ? "unknown" : formatUsd(work.tirion.micros);
  say(s, `tirion session ${outcome.sessionId ?? "unknown"} ended: ${outcome.status}, cost ${cost}`);
  return outcome;
}

async function tirionStep(s: Slot, work: Work): Promise<void> {
  const label = `round ${s.ctx.round} job_${s.slot} ${s.job.kind}`;
  const outcome = await runTirion(s, work, label, taskText(s.job));
  if (outcome.status === "ok") return;
  const tail = outcome.stderrTail.trim();
  const base = `Tirion ${outcome.status} (exit ${outcome.exitCode}, ${outcome.classification ?? "no result"})`;
  throw new JobFailure(tail === "" ? base : `${base}: ${tail}`);
}

function depBumps(job: PlannedJob): DepBump[] {
  return job.inputs.kind === "dep-bump" ? job.inputs.bumps : [];
}

async function depWorkStep(s: Slot, work: Work): Promise<void> {
  applyBumps(s.ctx.cfg.cloneDir, depBumps(s.job));
  try {
    await installDeps(s.opts, false);
  } catch (error) {
    work.checks = [{ name: "install", status: "red", code: -1, ms: 0, tail: reasonOf(error) }];
    throw new JobFailure("pnpm install failed");
  }
}

async function workStep(s: Slot, work: Work): Promise<void> {
  if (s.job.kind === "dep-bump") return depWorkStep(s, work);
  if (s.job.kind === "pr-repair") throw new JobFailure("pr-repair is not built yet");
  await tirionStep(s, work);
}

async function runNamedChecks(s: Slot, work: Work, names: readonly CheckName[]): Promise<CheckResult | null> {
  const { cfg, exec, env } = s.ctx;
  work.checks = await runChecks(exec, { cfg, names, env: checkEnv(env ?? process.env) });
  return firstRed(work.checks);
}

// A red check after a bump gets one Tirion repair when the night's spend allows it.
async function depCheckStep(s: Slot, work: Work): Promise<void> {
  const { ctx } = s;
  const first = await runNamedChecks(s, work, DEP_CHECKS);
  if (first === null) return;
  const cap = ctx.cfg.target.limits.tirionCapUsd;
  const redMessage = `check ${first.name} is red after the bump`;
  if (!ctx.ledger.canAfford(cap, cap)) throw new JobFailure(redMessage);
  const label = `round ${ctx.round} job_${s.slot} dep-bump repair`;
  const outcome = await runTirion(s, work, label, repairTaskText(s.job, first));
  if (outcome.status !== "ok") throw new JobFailure(`${redMessage}, and Tirion could not fix it (${outcome.status})`);
  const again = await runNamedChecks(s, work, DEP_CHECKS);
  if (again !== null) throw new JobFailure(`check ${again.name} is red after the bump`);
}

async function checkStep(s: Slot, work: Work): Promise<void> {
  if (s.job.kind === "dep-bump") return depCheckStep(s, work);
  const red = await runNamedChecks(s, work, ["lint", "typecheck", "test"]);
  if (red !== null) throw new JobFailure(`check ${red.name} is red`);
}

async function diffStep(s: Slot, work: Work): Promise<DiffStat> {
  const entries = await stageAll(s.opts);
  work.diff = diffStat(entries);
  if (entries.length === 0) throw new JobFailure("no change");
  const verdict = checkDiffLimits(entries, s.ctx.cfg.target.limits);
  if (!verdict.ok) throw new JobFailure(verdict.reason ?? "over the diff limits");
  return work.diff;
}

function bumpLines(job: PlannedJob): string[] {
  const bumps = depBumps(job);
  if (bumps.length === 0) return [];
  return [`Bumps: ${bumps.map((bump) => `${bump.name} ${bump.from} to ${bump.to}`).join(", ")}`];
}

async function commitStep(s: Slot, work: Work, diff: DiffStat): Promise<JobRecord> {
  const { ctx, job } = s;
  const checksLine = `Checks: ${work.checks.map((check) => `${check.name} ${check.status}`).join(", ")}`;
  const message = commitMessage({
    title: job.title,
    id: job.id,
    lines: [...bumpLines(job), checksLine, `Made by Night Porter, night ${ctx.night} round ${ctx.round}.`]
  });
  const sha = await commitStaged(s.opts, message, ctx.identity);
  writeTip(s.dir, sha);
  const record = writeRecord(s, "committed", { sha, checks: work.checks, diff, tirion: work.tirion });
  say(s, `${job.id} committed ${sha.slice(0, SHORT_SHA)}: ${diff.fileCount} files, ${diff.changedLines} lines`);
  return record;
}

async function failJob(s: Slot, tip: string, work: Work, error: unknown): Promise<JobRecord> {
  let reason = error instanceof JobFailure ? error.message : `error: ${reasonOf(error)}`;
  try {
    await resetClone(s.opts, s.ctx.night, tip);
  } catch (resetError) {
    reason = `${reason}; reset failed: ${reasonOf(resetError)}`;
  }
  say(s, `${s.job.id} failed: ${reason}`);
  return writeRecord(s, "failed", { reason, checks: work.checks, diff: work.diff, tirion: work.tirion });
}

async function performJob(s: Slot, info: NightInfo): Promise<JobRecord> {
  const { ctx, job, dir } = s;
  const tip = readTip(dir) ?? info.baseSha;
  const work: Work = { checks: [], diff: null, tirion: null };
  say(s, `${job.kind} started: ${job.summary}`);
  try {
    await resetClone(s.opts, ctx.night, tip);
    await workStep(s, work);
    await checkStep(s, work);
    const diff = await diffStep(s, work);
    return await commitStep(s, work, diff);
  } catch (error) {
    return failJob(s, tip, work, error);
  }
}

async function resumeOrWork(s: Slot): Promise<JobRecord> {
  const info = readNightInfo(s.dir);
  if (info === null) {
    say(s, `${s.job.id} failed: night branch not prepared`);
    return writeRecord(s, "failed", { reason: "night branch not prepared" });
  }
  const found = await findJobCommit(s.opts, info.baseSha, s.job.id);
  if (found !== null) return adoptFoundCommit(s, found);
  const skipped = skipForSpend(s);
  return skipped ?? (await performJob(s, info));
}

async function runPlanned(s: Slot): Promise<JobRecord> {
  const done = doneRecord(s);
  if (done !== null) {
    say(s, `${s.job.id} already done (${done.status}), skipped`);
    return done;
  }
  try {
    return await resumeOrWork(s);
  } catch (error) {
    const reason = `error: ${reasonOf(error)}`;
    say(s, `${s.job.id} failed: ${reason}`);
    return writeRecord(s, "failed", { reason });
  }
}

export async function runJob(ctx: JobContext, slot: number): Promise<SlotResult> {
  const dir = nightDir(ctx.cfg, ctx.night);
  const plan = readJsonFile<RoundPlan>(planPath(dir, ctx.round));
  const job = plan === null ? undefined : plan.jobs[slot - 1];
  if (plan === null || job === undefined) {
    ctx.log.line(`job_${slot} empty: no job planned`, ctx.round);
    const inspectBrief = buildInspectBrief(plan, readJobs(dir), ctx.round);
    return scrubResult(ctx.scrubber, { slot, id: null, status: "empty", sha: null, reason: null, inspectBrief });
  }
  const opts: CloneOptions = { cfg: ctx.cfg, exec: ctx.exec, env: ctx.env };
  const startedAt = (ctx.now ?? (() => new Date()))().toISOString();
  const s: Slot = { ctx, slot, plan, job, dir, opts, startedAt };
  return scrubResult(ctx.scrubber, finish(s, await runPlanned(s)));
}

function filesLine(record: JobRecord): string {
  const files = record.diff?.files ?? [];
  if (files.length === 0) return "  files: none";
  return `  files: ${files.map((file) => `${file.path} +${file.added} -${file.deleted}`).join(", ")}`;
}

function checksLine(record: JobRecord): string {
  if (record.checks.length === 0) return "  checks: none";
  return `  checks: ${record.checks.map((check) => `${check.name} ${check.status}`).join(", ")}`;
}

function tirionLine(record: JobRecord): string {
  const text = (record.tirion?.finalText ?? "").slice(0, FINAL_TEXT_BRIEF).replace(/\r\n|\r|\n/g, " ");
  return `  tirion: ${record.tirion?.classification ?? "none"}. ${text}`.trimEnd();
}

function recordLines(record: JobRecord): string[] {
  const lines = [filesLine(record), checksLine(record), tirionLine(record)];
  if (record.status !== "committed") lines.push(`  reason: ${record.reason ?? "none"}`);
  return lines;
}

function slotLines(job: PlannedJob, record: JobRecord | undefined, position: number): string[] {
  const head = `slot ${position}: ${job.id} (${job.kind})`;
  if (record === undefined) return [`${head} not run yet. ${job.title}`];
  return [`${head} ${record.status}. ${job.title}`, ...recordLines(record)];
}

export function buildInspectBrief(plan: RoundPlan | null, records: readonly JobRecord[], round: number): string {
  const jobs = plan === null ? [] : plan.jobs.slice(0, SLOT_COUNT);
  const latest = latestByJob(records.filter((record) => record.round === round));
  const lines = [`Round ${round} of night ${plan?.night ?? "unknown"}.`];
  for (let position = 1; position <= SLOT_COUNT; position += 1) {
    const job = jobs[position - 1];
    lines.push(...(job === undefined ? [`slot ${position}: no job`] : slotLines(job, latest.get(job.id), position)));
  }
  const committed = jobs.filter((job) => latest.get(job.id)?.status === "committed").map((job) => job.id);
  lines.push(`Committed jobs to judge: ${committed.length === 0 ? "none" : committed.join(", ")}`);
  return lines.join("\n");
}
