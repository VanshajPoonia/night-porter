import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { roundDir } from "../checkpoint.ts";
import { nightBranch, nightDir, runDir } from "../config.ts";
import type { Config } from "../config.ts";
import { planPath } from "../jobs/runJob.ts";
import type { RoundPlan } from "../jobs/runJob.ts";
import type { LeftForPerson } from "../jobs/candidates.ts";
import { latestByJob, readJobs, readNightInfo, readRounds, readTip } from "../journal.ts";
import type { JobRecord, RoundRecord } from "../journal.ts";
import { NightLedger } from "../ledger.ts";
import type { Observations } from "../observe/index.ts";
import { compareText } from "../observe/sort.ts";
import { prPath, pushesPath } from "../publish.ts";
import type { PrRecord, PushRecord } from "../publish.ts";
import { formatIst, parseRunLogLine } from "../runlog.ts";
import type { ParsedRunLogLine } from "../runlog.ts";
import { readJsonFile } from "../statefiles.ts";
import { MAX_GAP_MS } from "../verifyLog.ts";

export interface ModelRow {
  model: string;
  micros: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
}

export interface ReportFacts {
  night: string;
  repo: string;
  branch: string;
  duty: { from: string | null; to: string | null; spanMinutes: number; rounds: number; resumes: string[]; wakes: string[]; asleepMinutes: number; gapsOver25: { from: string; to: string; minutes: number }[] };
  committed: JobRecord[];
  notMade: JobRecord[];
  pr: PrRecord | null;
  pushes: number;
  maxPushes: number;
  waitingCommits: boolean;
  landed: { committed: number; pushed: number; waiting: number; pushedIds: string[] };
  prGate: { status: string; failed: string[] } | null;
  prChecks: { pass: number; fail: number; pending: number } | null;
  left: LeftForPerson[];
  flake: { samples: number; runs: number; testRuns: number; flaky: string[]; alwaysFailing: string[] };
  modelNotes: { round: number; note: string }[];
  pushProblems: { round: number; note: string }[];
  clerk: string | null;
  clerkDrops: string[];
  spend: {
    capMicros: number;
    spentMicros: number;
    unknown: number;
    tirionSessions: number;
    byModel: ModelRow[];
  };
}

type Note = ReportFacts["modelNotes"][number];
type Duty = ReportFacts["duty"];
type Flake = ReportFacts["flake"];

const MICROS_PER_USD = 1_000_000;
const MS_PER_MINUTE = 60_000;
const ROUND_FOLDER = /^round-(\d+)$/;
const OBSERVATIONS_FILE = /^observations-(\d+)\.json$/;
const PUSH_PROBLEM = /^(push failed|push cap)/;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// An unreadable state file keeps its default and leaves a note for the Interruptions section.
function attempt<T>(notes: Note[], file: string, fallback: T, read: () => T): T {
  try {
    return read();
  } catch (error) {
    notes.push({ round: 0, note: `could not read ${file}: ${messageOf(error)}` });
    return fallback;
  }
}

function readLogLines(path: string): ParsedRunLogLine[] {
  if (!existsSync(path)) return [];
  const lines: ParsedRunLogLine[] = [];
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const parsed = parseRunLogLine(raw);
    if (parsed !== null) lines.push(parsed);
  }
  return lines;
}

function gapsOf(lines: readonly ParsedRunLogLine[]): Duty["gapsOver25"] {
  const gaps: Duty["gapsOver25"] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const ms = lines[i].ts.getTime() - lines[i - 1].ts.getTime();
    if (ms > MAX_GAP_MS) gaps.push({ from: formatIst(lines[i - 1].ts), to: formatIst(lines[i].ts), minutes: Math.floor(ms / MS_PER_MINUTE) });
  }
  return gaps;
}

function dutyOf(lines: readonly ParsedRunLogLine[], rounds: number): Duty {
  const first = lines.length > 0 ? lines[0].ts : null;
  const last = lines.length > 0 ? lines[lines.length - 1].ts : null;
  const spanMs = first !== null && last !== null ? last.getTime() - first.getTime() : 0;
  const gaps = gapsOf(lines);
  return {
    from: first === null ? null : formatIst(first),
    to: last === null ? null : formatIst(last),
    spanMinutes: Math.floor(spanMs / MS_PER_MINUTE),
    rounds,
    resumes: lines.filter((line) => line.text.startsWith("resuming round")).map((line) => line.text),
    wakes: lines.filter((line) => line.text.startsWith("woke after")).map((line) => line.text),
    asleepMinutes: gaps.reduce((sum, gap) => sum + gap.minutes, 0),
    gapsOver25: gaps
  };
}

function byRoundThenSlot(a: JobRecord, b: JobRecord): number {
  return a.round - b.round || a.slot - b.slot;
}

function splitJobs(records: readonly JobRecord[]): { committed: JobRecord[]; notMade: JobRecord[] } {
  const latest = [...latestByJob(records).values()].sort(byRoundThenSlot);
  return {
    committed: latest.filter((record) => record.status === "committed"),
    notMade: latest.filter((record) => record.status === "failed" || record.status === "dropped" || record.status === "skipped")
  };
}

// A job is pushed when its round is at or before the last round that pushed the branch tip.
function landedOf(committed: readonly JobRecord[], rounds: readonly RoundRecord[]): ReportFacts["landed"] {
  const lastPushed = rounds.reduce((last, record) => (record.pushed === true && record.round > last ? record.round : last), 0);
  const pushedIds = committed.filter((record) => record.round <= lastPushed).map((record) => record.id);
  return { committed: committed.length, pushed: pushedIds.length, waiting: committed.length - pushedIds.length, pushedIds };
}

function roundNotes(rounds: ReturnType<typeof readRounds>): { model: Note[]; push: Note[] } {
  const model: Note[] = [];
  const push: Note[] = [];
  for (const record of rounds) {
    if (record.planSource === "fallback" && record.planNote !== null) model.push({ round: record.round, note: record.planNote });
    if (record.inspector === "fallback" && record.inspectorNote !== null) model.push({ round: record.round, note: record.inspectorNote });
    if (record.pushNote !== null && PUSH_PROBLEM.test(record.pushNote)) push.push({ round: record.round, note: record.pushNote });
  }
  return { model, push };
}

function isWaiting(dir: string, pushes: readonly PushRecord[]): boolean {
  const tip = readTip(dir);
  if (tip === null) return false;
  const base = readNightInfo(dir)?.baseSha ?? null;
  const last = pushes.length > 0 ? pushes[pushes.length - 1].sha : null;
  return tip !== base && tip !== last;
}

function listNumbered(dir: string, pattern: RegExp): { name: string; n: number }[] {
  if (!existsSync(dir)) return [];
  const found: { name: string; n: number }[] = [];
  for (const name of readdirSync(dir)) {
    const match = pattern.exec(name);
    if (match !== null) found.push({ name, n: Number(match[1]) });
  }
  return found.sort((a, b) => a.n - b.n);
}

function readObservations(dir: string, notes: Note[]): Observations[] {
  const out: Observations[] = [];
  for (const { name } of attempt(notes, "observations files", [], () => listNumbered(dir, OBSERVATIONS_FILE))) {
    const value = attempt(notes, name, null, () => readJsonFile<Observations>(join(dir, name)));
    if (value !== null) out.push(value);
  }
  return out;
}

function flakeOf(all: readonly Observations[]): Flake {
  const flaky = new Set<string>();
  const always = new Set<string>();
  const flake: Flake = { samples: 0, runs: 0, testRuns: 0, flaky: [], alwaysFailing: [] };
  for (const obs of all) {
    if (!obs.flaky.available) continue;
    flake.samples += 1;
    flake.runs += obs.flaky.runs;
    flake.testRuns += obs.flaky.totalTestRuns;
    for (const name of obs.flaky.flaky) flaky.add(name);
    for (const name of obs.flaky.alwaysFailing) always.add(name);
  }
  flake.flaky = [...flaky].sort(compareText);
  flake.alwaysFailing = [...always].sort(compareText);
  return flake;
}

function gateOf(newest: Observations | undefined): ReportFacts["prGate"] {
  const sonar = newest?.sonarPr ?? null;
  if (sonar === null || !sonar.available) return null;
  return { status: sonar.gate.status, failed: sonar.gate.failedConditions.map((condition) => condition.metric) };
}

function checksOf(newest: Observations | undefined): ReportFacts["prChecks"] {
  const checks = newest?.prChecks;
  if (checks === undefined || !checks.available || checks.pr === null) return null;
  const { pass, fail, pending } = checks.summary;
  return { pass, fail, pending };
}

// One item per what: a later why replaces the earlier one and the first position stays.
function addOnce(map: Map<string, LeftForPerson>, item: LeftForPerson): void {
  map.set(item.what, item);
}

function readLeft(dir: string, notes: Note[], handled: ReadonlySet<string>): LeftForPerson[] {
  const folders = attempt(notes, "round folders", [], () => listNumbered(dir, ROUND_FOLDER));
  const map = new Map<string, LeftForPerson>();
  for (let i = folders.length - 1; i >= 0 && map.size === 0; i -= 1) {
    const file = join(folders[i].name, "candidates.json");
    const set = attempt(notes, file, null, () => readJsonFile<{ left?: LeftForPerson[] }>(join(dir, file)));
    for (const item of set?.left ?? []) addOnce(map, item);
  }
  for (const { name, n } of folders) {
    const plan = attempt(notes, join(name, "plan.json"), null, () => readJsonFile<RoundPlan>(planPath(dir, n)));
    for (const skipped of plan?.skipped ?? []) {
      if (!handled.has(skipped.id)) addOnce(map, { what: skipped.id, why: `the Foreman skipped it: ${skipped.why}` });
    }
  }
  return [...map.values()];
}

function emptySpend(cfg: Config): ReportFacts["spend"] {
  return { capMicros: Math.round(cfg.target.limits.nightCapUsd * MICROS_PER_USD), spentMicros: 0, unknown: 0, tirionSessions: 0, byModel: [] };
}

export function mergeModels(rows: readonly ModelRow[]): ModelRow[] {
  const merged = new Map<string, ModelRow>();
  for (const row of rows) {
    const model = row.model.slice(row.model.lastIndexOf(":") + 1);
    const sum = merged.get(model) ?? { model, micros: 0, inputTokens: 0, outputTokens: 0, calls: 0 };
    sum.micros += row.micros;
    sum.inputTokens += row.inputTokens;
    sum.outputTokens += row.outputTokens;
    sum.calls += row.calls;
    merged.set(model, sum);
  }
  return [...merged.values()].sort((a, b) => compareText(a.model, b.model));
}

function spendOf(cfg: Config, dir: string, night: string): ReportFacts["spend"] {
  const ledger = NightLedger.open(join(dir, "ledger.json"), { capUsd: cfg.target.limits.nightCapUsd, night });
  const byModel = mergeModels(Object.entries(ledger.byModel()).map(([model, totals]) => ({ model, ...totals })));
  return {
    capMicros: ledger.capMicros,
    spentMicros: ledger.spentMicros(),
    unknown: ledger.unknownCount(),
    tirionSessions: ledger.entries().filter((entry) => entry.source === "tirion").length,
    byModel
  };
}

export function buildFacts(cfg: Config, night: string): ReportFacts {
  const dir = nightDir(cfg, night);
  const notes: Note[] = [];
  const rounds = attempt(notes, "rounds.jsonl", [], () => readRounds(dir));
  const { model, push } = roundNotes(rounds);
  const lines = attempt(notes, "run.log", [], () => readLogLines(join(runDir(cfg, night), "run.log")));
  const records = attempt(notes, "jobs.jsonl", [], () => readJobs(dir));
  const handled = new Set(latestByJob(records).keys());
  const jobs = splitJobs(records);
  const pushes = attempt(notes, "pushes.json", [], () => readJsonFile<PushRecord[]>(pushesPath(dir)) ?? []);
  const waiting = attempt(notes, "tip.json", false, () => isWaiting(dir, pushes));
  const observations = readObservations(dir, notes);
  const newest = observations[observations.length - 1];
  const pr = attempt(notes, "pr.json", null, () => readJsonFile<PrRecord>(prPath(dir)));
  const left = readLeft(dir, notes, handled);
  const spend = attempt(notes, "ledger.json", emptySpend(cfg), () => spendOf(cfg, dir, night));
  return {
    night,
    repo: cfg.target.repo,
    branch: nightBranch(cfg, night),
    duty: dutyOf(lines, rounds.length),
    ...jobs,
    pr,
    pushes: pushes.length,
    maxPushes: cfg.target.limits.maxPushesPerNight,
    waitingCommits: waiting,
    landed: landedOf(jobs.committed, rounds),
    prGate: gateOf(newest),
    prChecks: checksOf(newest),
    left,
    flake: flakeOf(observations),
    modelNotes: [...model, ...notes],
    pushProblems: push,
    clerk: null,
    clerkDrops: [],
    spend
  };
}
