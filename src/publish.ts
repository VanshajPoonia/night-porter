import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { roundDir } from "./checkpoint.ts";
import { isDryNight, nightBranch, nightDir } from "./config.ts";
import type { Config } from "./config.ts";
import type { Exec, ExecResult } from "./exec.ts";
import { headSha, rebuildBranch } from "./jobs/clone.ts";
import type { CloneOptions } from "./jobs/clone.ts";
import { planPath } from "./jobs/runJob.ts";
import type { RoundPlan } from "./jobs/runJob.ts";
import { appendJob, latestByJob, readJobs, readNightInfo, writeTip } from "./journal.ts";
import type { JobRecord, JobStatus } from "./journal.ts";
import { parseInspectorAnswer } from "./omega/agents.ts";
import type { RunLog } from "./runlog.ts";
import type { Scrubber } from "./scrub.ts";
import { readJsonFile, writeJsonAtomic } from "./statefiles.ts";

export class Refused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refused";
  }
}

export const NIGHT_BRANCH = /^nightshift\/\d{4}-\d{2}-\d{2}(-demo)?$/;

export function assertAllowed(repo: string, branch: string, cfg: Config): void {
  if (repo !== cfg.target.repo) throw new Refused(`repo ${repo} is not the target`);
  if (!NIGHT_BRANCH.test(branch)) throw new Refused(`branch ${branch} is not a night branch`);
}

export interface PushRecord {
  sha: string;
  at: string;
}

export interface PrRecord {
  number: number;
  url: string;
}

export interface PublishInput {
  cfg: Config;
  night: string;
  round: number;
  exec: Exec;
  scrubber: Scrubber;
  log: RunLog;
  verdictAnswer: unknown;
  env?: Record<string, string | undefined>;
  now?: () => Date;
}

export interface PublishResult {
  dropped: { id: string; reason: string }[];
  conflicted: string[];
  inspector: "ok" | "fallback" | "none";
  inspectorNote: string | null;
  pushed: boolean;
  pushNote: string | null;
  pr: PrRecord | null;
  refused: string | null;
}

interface Step {
  input: PublishInput;
  dir: string;
  branch: string;
  opts: CloneOptions;
  now: () => Date;
}

type Listed = { ok: true; pr: PrRecord | null } | { ok: false };

const PUSH_TIMEOUT_MS = 120_000;
const GH_TIMEOUT_MS = 60_000;
const SHORT_SHA = 7;
const STDERR_LINES = 3;
const PULL_URL = /\/pull\/(\d+)\s*$/;

export function pushesPath(nightDirPath: string): string {
  return join(nightDirPath, "pushes.json");
}

export function prPath(nightDirPath: string): string {
  return join(nightDirPath, "pr.json");
}

function checksText(record: JobRecord): string {
  if (record.checks.length === 0) return "none";
  return record.checks.map((check) => `${check.name} ${check.status}`).join(", ");
}

export function prBody(night: string, jobs: readonly JobRecord[]): string {
  const lines = jobs.map((job) => `- ${job.title} (\`${job.id}\`), checks: ${checksText(job)}`);
  return [
    `Night Porter made this draft pull request during the night of ${night}. A person reviews and merges it. Night Porter never merges and never pushes to main.`,
    "",
    "Jobs on this branch:",
    ...(lines.length === 0 ? ["- none yet"] : lines),
    "",
    "Each commit carries a `Nightshift-Job` trailer. The morning report lists the jobs that did not make it.",
    ""
  ].join("\n");
}

function say(s: Step, text: string): void {
  s.input.log.line(text, s.input.round);
}

function shaOf(record: JobRecord): string {
  if (record.sha === null) throw new Error(`committed job ${record.id} has no sha`);
  return record.sha;
}

function committedRecords(s: Step, onlyRound: boolean): JobRecord[] {
  const latest = [...latestByJob(readJobs(s.dir)).values()];
  return latest
    .filter((record) => record.status === "committed" && (!onlyRound || record.round === s.input.round))
    .sort((a, b) => a.round - b.round || a.slot - b.slot);
}

function journal(s: Step, old: JobRecord, status: JobStatus, reason: string, sha: string | null): void {
  const record: JobRecord = { ...old, status, reason, sha, endedAt: s.now().toISOString() };
  appendJob(s.dir, record, s.input.scrubber);
}

function useFallback(result: PublishResult, note: string): void {
  result.inspector = "fallback";
  result.inspectorNote = note;
}

function recordRebuild(s: Step, result: PublishResult, keep: JobRecord[], rebuilt: { kept: string[]; conflicted: string[] }): void {
  let next = 0;
  for (const record of keep) {
    if (rebuilt.conflicted.includes(shaOf(record))) {
      journal(s, record, "dropped", "could not be replayed after an Inspector drop", null);
      result.conflicted.push(record.id);
    } else {
      journal(s, record, "committed", "replayed after an Inspector drop", rebuilt.kept[next]);
      next += 1;
    }
  }
}

async function applyDrops(s: Step, result: PublishResult, committed: JobRecord[], drops: { id: string; reason: string }[]): Promise<void> {
  const { round, night } = s.input;
  const plan = readJsonFile<RoundPlan>(planPath(s.dir, round));
  if (plan === null) return useFallback(result, `Inspector drops were not applied (no plan for round ${round}), kept every green job`);
  const dropIds = new Set(drops.map((drop) => drop.id));
  const keep = committed.filter((record) => !dropIds.has(record.id));
  const rebuilt = await rebuildBranch(s.opts, night, plan.baseTip, keep.map(shaOf));
  writeTip(s.dir, rebuilt.tip);
  for (const drop of drops) {
    const old = committed.find((record) => record.id === drop.id);
    if (old !== undefined) journal(s, old, "dropped", `Inspector: ${drop.reason}`, null);
    result.dropped.push(drop);
    say(s, `inspector dropped ${drop.id}: ${drop.reason}`);
  }
  recordRebuild(s, result, keep, rebuilt);
}

async function judgeStep(s: Step, result: PublishResult): Promise<void> {
  const committed = committedRecords(s, true);
  if (committed.length === 0) return;
  const verdict = parseInspectorAnswer(s.input.verdictAnswer, committed.map((record) => record.id));
  if (!verdict.ok) {
    return useFallback(result, `Inspector gave no usable answer (${verdict.reason}), kept every green job`);
  }
  result.inspector = "ok";
  if (verdict.drops.length > 0) await applyDrops(s, result, committed, verdict.drops);
}

function stderrTail(run: ExecResult): string {
  const lines = run.stderr.split("\n").filter((line) => line.trim() !== "");
  return lines.slice(-STDERR_LINES).join(" | ");
}

function recordPush(s: Step, pushes: PushRecord[], head: string): void {
  pushes.push({ sha: head, at: s.now().toISOString() });
  writeJsonAtomic(pushesPath(s.dir), pushes, s.input.scrubber);
}

async function landedBeforeRestart(s: Step, head: string): Promise<boolean> {
  const { cfg, exec } = s.input;
  const ref = `refs/heads/${s.branch}`;
  const found = await exec.run("git", ["ls-remote", "origin", ref], { cwd: cfg.cloneDir, timeoutMs: PUSH_TIMEOUT_MS });
  return found.code === 0 && found.stdout.trim().split(/\s+/)[0] === head;
}

async function pushNow(s: Step, result: PublishResult, pushes: PushRecord[], head: string): Promise<void> {
  const { cfg, exec } = s.input;
  const max = cfg.target.limits.maxPushesPerNight;
  const last = pushes.at(-1)?.sha ?? "";
  assertAllowed(cfg.target.repo, s.branch, cfg);
  const lease = `--force-with-lease=refs/heads/${s.branch}:${last}`;
  const args = ["push", lease, "origin", `HEAD:refs/heads/${s.branch}`];
  const run = await exec.run("git", args, { cwd: cfg.cloneDir, timeoutMs: PUSH_TIMEOUT_MS });
  if (run.code === 0 && !run.timedOut) {
    recordPush(s, pushes, head);
    result.pushed = true;
    say(s, `pushed ${s.branch} at ${head.slice(0, SHORT_SHA)} (push ${pushes.length} of ${max})`);
  } else if (await landedBeforeRestart(s, head)) {
    recordPush(s, pushes, head);
    result.pushed = true;
    say(s, "push already landed before a restart, recorded");
  } else {
    result.pushNote = `push failed: ${stderrTail(run)}`;
    say(s, result.pushNote);
  }
}

function pushSkipReason(s: Step, head: string, baseSha: string, pushes: PushRecord[]): string | null {
  const max = s.input.cfg.target.limits.maxPushesPerNight;
  if (head === baseSha) return "no commits on the branch yet";
  if (head === pushes.at(-1)?.sha) return "nothing new to push";
  if (pushes.length >= max) return `push cap of ${max} reached, commits wait for the morning`;
  return null;
}

async function pushStep(s: Step, result: PublishResult): Promise<void> {
  const head = await headSha(s.opts);
  const info = readNightInfo(s.dir);
  if (info === null) {
    result.pushNote = "night branch not prepared";
    return;
  }
  const pushes = readJsonFile<PushRecord[]>(pushesPath(s.dir)) ?? [];
  const skip = pushSkipReason(s, head, info.baseSha, pushes);
  if (skip !== null) {
    result.pushNote = skip;
    return;
  }
  await pushNow(s, result, pushes, head);
}

async function gh(s: Step, args: string[]): Promise<ExecResult> {
  const { cfg, exec } = s.input;
  assertAllowed(cfg.target.repo, s.branch, cfg);
  return exec.run("gh", args, { cwd: cfg.cloneDir, timeoutMs: GH_TIMEOUT_MS });
}

function parsePrList(stdout: string): Listed {
  try {
    const list: unknown = JSON.parse(stdout);
    if (!Array.isArray(list)) return { ok: false };
    const first = (list as Partial<PrRecord>[])[0];
    if (first === undefined) return { ok: true, pr: null };
    if (typeof first.number !== "number" || typeof first.url !== "string") return { ok: false };
    return { ok: true, pr: { number: first.number, url: first.url } };
  } catch {
    return { ok: false };
  }
}

async function listPr(s: Step): Promise<Listed> {
  const repo = s.input.cfg.target.repo;
  const args = ["pr", "list", "-R", repo, "--head", s.branch, "--state", "open", "--json", "number,url", "--limit", "1"];
  const run = await gh(s, args);
  if (run.code !== 0) return { ok: false };
  return parsePrList(run.stdout);
}

async function editPr(s: Step, pr: PrRecord, bodyPath: string): Promise<PrRecord | null> {
  const args = ["pr", "edit", String(pr.number), "-R", s.input.cfg.target.repo, "--body-file", bodyPath];
  const run = await gh(s, args);
  if (run.code !== 0) {
    say(s, `could not update draft PR #${pr.number}: ${stderrTail(run)}`);
    return null;
  }
  say(s, `updated draft PR #${pr.number}`);
  return pr;
}

async function createPr(s: Step, bodyPath: string): Promise<PrRecord | null> {
  const { cfg, night } = s.input;
  const title = `Night Porter: upkeep for ${night}`;
  const args = ["pr", "create", "-R", cfg.target.repo, "--draft", "--base", cfg.target.baseBranch, "--head", s.branch, "--title", title, "--body-file", bodyPath];
  const run = await gh(s, args);
  if (run.code !== 0) return recoverCreate(s, run, bodyPath);
  const url = run.stdout.trim().split("\n").at(-1) ?? "";
  const match = PULL_URL.exec(url);
  if (match === null) {
    say(s, `draft PR was created but its url was not understood: ${url}`);
    return null;
  }
  say(s, `opened draft PR #${match[1]}`);
  return { number: Number(match[1]), url };
}

async function recoverCreate(s: Step, run: ExecResult, bodyPath: string): Promise<PrRecord | null> {
  if (!run.stderr.includes("already exists")) {
    say(s, `could not open the draft PR: ${stderrTail(run)}`);
    return null;
  }
  const listed = await listPr(s);
  if (!listed.ok || listed.pr === null) return null;
  return editPr(s, listed.pr, bodyPath);
}

async function upsertPr(s: Step, bodyPath: string): Promise<PrRecord | null> {
  const listed = await listPr(s);
  if (!listed.ok) {
    say(s, "could not list the draft PR, will retry next round");
    return null;
  }
  return listed.pr === null ? createPr(s, bodyPath) : editPr(s, listed.pr, bodyPath);
}

function writeBody(s: Step): string {
  const path = join(roundDir(s.dir, s.input.round), "pr-body.md");
  mkdirSync(roundDir(s.dir, s.input.round), { recursive: true });
  writeFileSync(path, s.input.scrubber.text(prBody(s.input.night, committedRecords(s, false))));
  return path;
}

async function prStep(s: Step, result: PublishResult): Promise<void> {
  const pushes = readJsonFile<PushRecord[]>(pushesPath(s.dir)) ?? [];
  const existing = readJsonFile<PrRecord>(prPath(s.dir));
  result.pr = existing;
  if (pushes.length === 0 || (!result.pushed && existing !== null)) return;
  assertAllowed(s.input.cfg.target.repo, s.branch, s.input.cfg);
  const pr = await upsertPr(s, writeBody(s));
  if (pr === null) return;
  writeJsonAtomic(prPath(s.dir), pr, s.input.scrubber);
  result.pr = pr;
}

function guard(s: Step, result: PublishResult): boolean {
  const { cfg } = s.input;
  try {
    assertAllowed(cfg.target.repo, s.branch, cfg);
    return true;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    result.refused = error.message;
    say(s, `publish refused: ${error.message}`);
    return false;
  }
}

export function originMatches(url: string, repo: string): boolean {
  const trimmed = url.trim().replace(/\/$/, "").replace(/\.git$/, "");
  return trimmed === `https://github.com/${repo}` || trimmed === `git@github.com:${repo}` || trimmed === `ssh://git@github.com/${repo}`;
}

async function assertOrigin(s: Step): Promise<void> {
  const { cfg, exec, scrubber } = s.input;
  const run = await exec.run("git", ["remote", "get-url", "origin"], { cwd: cfg.cloneDir, timeoutMs: PUSH_TIMEOUT_MS });
  const url = run.stdout.trim();
  if (run.code !== 0 || !originMatches(url, cfg.target.repo)) {
    throw new Refused(`origin ${scrubber.text(url)} is not ${cfg.target.repo}`);
  }
}

async function originAllowed(s: Step, result: PublishResult): Promise<boolean> {
  try {
    await assertOrigin(s);
    return true;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    result.refused = error.message;
    say(s, `publish refused: ${error.message}`);
    return false;
  }
}

function scrubbed(scrubber: Scrubber, result: PublishResult): PublishResult {
  return JSON.parse(scrubber.text(JSON.stringify(result))) as PublishResult;
}

function newResult(): PublishResult {
  return { dropped: [], conflicted: [], inspector: "none", inspectorNote: null, pushed: false, pushNote: null, pr: null, refused: null };
}

export async function publishRound(input: PublishInput): Promise<PublishResult> {
  const { cfg, night, exec, env } = input;
  const s: Step = {
    input,
    dir: nightDir(cfg, night),
    branch: nightBranch(cfg, night),
    opts: { cfg, exec, env },
    now: input.now ?? (() => new Date())
  };
  const result = newResult();
  await judgeStep(s, result);
  if (isDryNight(night)) {
    say(s, "dry run: publish skipped");
    result.pushNote = "dry night";
  } else if (guard(s, result) && (await originAllowed(s, result))) {
    await pushStep(s, result);
    await prStep(s, result);
  }
  return scrubbed(input.scrubber, result);
}
