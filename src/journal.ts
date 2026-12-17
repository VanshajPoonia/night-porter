import { join } from "node:path";
import type { Scrubber } from "./scrub.ts";
import { appendJsonLine, readJsonFile, readJsonLines, writeJsonAtomic } from "./statefiles.ts";

export type JobKind = "dep-bump" | "sonar-fix" | "docs-drift" | "pr-repair";
export type JobStatus = "committed" | "failed" | "skipped" | "dropped";

export interface CheckResult {
  name: string;
  status: "ok" | "red" | "skipped";
  code: number;
  ms: number;
  tail: string;
}

export interface DiffStat {
  files: { path: string; added: number; deleted: number }[];
  fileCount: number;
  changedLines: number;
}

export interface TirionSummary {
  sessionId: string | null;
  status: string;
  exitCode: number;
  classification: string | null;
  micros: number | null;
  finalText: string;
  runs: number;
}

export interface JobRecord {
  night: string;
  round: number;
  slot: number;
  id: string;
  kind: JobKind;
  title: string;
  subjects: string[];
  status: JobStatus;
  reason: string | null;
  sha: string | null;
  checks: CheckResult[];
  diff: DiffStat | null;
  tirion: TirionSummary | null;
  why: string | null;
  startedAt: string;
  endedAt: string;
}

export interface RoundRecord {
  night: string;
  round: number;
  at: string;
  planSource: "foreman" | "fallback" | "none";
  planNote: string | null;
  inspector: "ok" | "fallback" | "none";
  inspectorNote: string | null;
  jobs: { id: string; status: JobStatus | "empty" }[];
  pushed: boolean;
  pushNote: string | null;
  prNumber: number | null;
}

export interface NightInfo {
  night: string;
  branch: string;
  baseSha: string;
  startedAt: string;
}

const FINISHED_STATUSES: ReadonlySet<JobStatus> = new Set<JobStatus>(["committed", "failed", "dropped"]);
const SHA_PATTERN = /^[0-9a-f]{40}$/;

export function jobsPath(nightDirPath: string): string {
  return join(nightDirPath, "jobs.jsonl");
}

export function appendJob(nightDirPath: string, record: JobRecord, scrubber: Scrubber): void {
  appendJsonLine(jobsPath(nightDirPath), record, scrubber);
}

export function readJobs(nightDirPath: string): JobRecord[] {
  return readJsonLines<JobRecord>(jobsPath(nightDirPath));
}

export function latestByJob(records: readonly JobRecord[]): Map<string, JobRecord> {
  const latest = new Map<string, JobRecord>();
  for (const record of records) latest.set(record.id, record);
  return latest;
}

function finishedRecords(records: readonly JobRecord[]): JobRecord[] {
  return [...latestByJob(records).values()].filter((record) => FINISHED_STATUSES.has(record.status));
}

export function finishedTonight(records: readonly JobRecord[]): Set<string> {
  return new Set(finishedRecords(records).map((record) => record.id));
}

export function finishedSubjects(records: readonly JobRecord[]): Set<string> {
  const subjects = new Set<string>();
  for (const record of finishedRecords(records)) {
    for (const subject of record.subjects) subjects.add(subject);
  }
  return subjects;
}

export function roundsPath(nightDirPath: string): string {
  return join(nightDirPath, "rounds.jsonl");
}

export function appendRound(nightDirPath: string, record: RoundRecord, scrubber: Scrubber): void {
  appendJsonLine(roundsPath(nightDirPath), record, scrubber);
}

export function readRounds(nightDirPath: string): RoundRecord[] {
  return readJsonLines<RoundRecord>(roundsPath(nightDirPath));
}

function tipPath(nightDirPath: string): string {
  return join(nightDirPath, "tip.json");
}

export function readTip(nightDirPath: string): string | null {
  const tip = readJsonFile<{ sha: string }>(tipPath(nightDirPath));
  return tip === null ? null : tip.sha;
}

export function writeTip(nightDirPath: string, sha: string): void {
  if (!SHA_PATTERN.test(sha)) throw new Error(`tip sha must be 40 lowercase hex characters, got ${JSON.stringify(sha)}`);
  writeJsonAtomic(tipPath(nightDirPath), { sha });
}

function nightInfoPath(nightDirPath: string): string {
  return join(nightDirPath, "night.json");
}

export function readNightInfo(nightDirPath: string): NightInfo | null {
  return readJsonFile<NightInfo>(nightInfoPath(nightDirPath));
}

export function writeNightInfo(nightDirPath: string, info: NightInfo): void {
  writeJsonAtomic(nightInfoPath(nightDirPath), info);
}
