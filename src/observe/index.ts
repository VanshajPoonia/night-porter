import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertNightId, nightDir } from "../config.ts";
import type { Config } from "../config.ts";
import type { Exec } from "../exec.ts";
import type { Scrubber } from "../scrub.ts";
import { observeDeps } from "./deps.ts";
import type { DepsObservation, HeldReason } from "./deps.ts";
import { observeDocsDrift } from "./docsDrift.ts";
import type { DocsDrift } from "./docsDrift.ts";
import { observeFlaky, summarizeFlaky } from "./flaky.ts";
import type { FlakyObservation } from "./flaky.ts";
import { observePrChecks } from "./prChecks.ts";
import type { PrChecksObservation } from "./prChecks.ts";
import { observeSonar } from "./sonar.ts";
import type { SonarObservation } from "./sonar.ts";
import type { Available, Unavailable } from "./types.ts";

export interface Observations {
  night: string;
  round: number;
  at: string;
  deps: Available<DepsObservation>;
  docsDrift: Available<DocsDrift>;
  flaky: Available<FlakyObservation>;
  prChecks: PrChecksObservation;
  sonar: SonarObservation;
  sonarPr: SonarObservation | null;
}

export interface Observers {
  deps(): Promise<DepsObservation>;
  docsDrift(): Promise<DocsDrift>;
  flaky(): Promise<FlakyObservation>;
  prChecks(): Promise<PrChecksObservation>;
  sonar(pullRequest?: number): Promise<SonarObservation>;
}

export interface ObserveOptions {
  cfg: Config;
  night: string;
  round: number;
  exec: Exec;
  scrubber: Scrubber;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  flakyRuns?: number;
  observers?: Partial<Observers>;
  now?: () => Date;
}

export interface ObserveResult {
  observations: Observations;
  foremanBrief: string;
  file: string;
}

const DEFAULT_FLAKY_RUNS = 3;
const DEFAULT_BRIEF_CHARS = 3500;
const CUT_LINE = "[cut]";
const MAX_LISTED_CHECKS = 5;
const MAX_LISTED_FILES = 5;

const HELD_WORDS: Record<HeldReason, string> = {
  major: "major",
  "zero-minor": "0.x minor",
  prerelease: "prerelease",
  group: "held with group",
  specifier: "specifier not simple",
  "not-in-package-json": "not in package.json"
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Turns a throwing observer into an unavailable section.
async function guard<T>(run: () => Promise<T>): Promise<T | Unavailable> {
  try {
    return await run();
  } catch (error) {
    return { available: false, reason: messageOf(error) };
  }
}

async function guardData<T extends object>(run: () => Promise<T>): Promise<Available<T>> {
  try {
    const data = await run();
    return { available: true, ...data } as Available<T>;
  } catch (error) {
    return { available: false, reason: messageOf(error) };
  }
}

function realObservers(options: ObserveOptions): Observers {
  const { cfg, exec, night } = options;
  const env = options.env ?? process.env;
  const cloneDir = cfg.cloneDir;
  return {
    deps: () => observeDeps(exec, { cloneDir }),
    docsDrift: async () => observeDocsDrift({ cloneDir, ignoreRoutes: cfg.target.docsDrift.ignoreRoutes }),
    flaky: () =>
      observeFlaky(exec, { cloneDir, command: cfg.target.checks.test, runs: options.flakyRuns ?? DEFAULT_FLAKY_RUNS }),
    prChecks: () => observePrChecks(exec, { repo: cfg.target.repo, branch: `${cfg.target.branchPrefix}${night}` }),
    sonar: (pullRequest) =>
      observeSonar({
        projectKey: cfg.target.sonarProjectKey,
        pullRequest,
        token: env.SONAR_TOKEN,
        fetch: options.fetch
      })
  };
}

function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, file);
}

export async function observe(options: ObserveOptions): Promise<ObserveResult> {
  const { cfg, night, round, scrubber } = options;
  assertNightId(night);
  if (!Number.isInteger(round) || round < 1) throw new Error(`round must be a positive integer, got ${round}`);
  const observers: Observers = { ...realObservers(options), ...options.observers };
  const now = options.now ?? (() => new Date());

  const prChecks = await guard(() => observers.prChecks());
  const pr = prChecks.available ? prChecks.pr : null;
  const sonar = await guard(() => observers.sonar());
  const sonarPr = pr === null ? null : await guard(() => observers.sonar(pr));
  const deps = await guardData(() => observers.deps());
  const docsDrift = await guardData(() => observers.docsDrift());
  const flaky = await guardData(() => observers.flaky());

  const observations: Observations = {
    night,
    round,
    at: now().toISOString(),
    deps,
    docsDrift,
    flaky,
    prChecks,
    sonar,
    sonarPr
  };

  const dir = nightDir(cfg, night);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `observations-${String(round).padStart(2, "0")}.json`);
  writeAtomic(file, `${scrubber.text(JSON.stringify(observations, null, 2))}\n`);
  return { observations, foremanBrief: scrubber.text(buildForemanBrief(observations)), file };
}

function listOrNone(items: string[]): string {
  return items.length === 0 ? "none" : items.join(", ");
}

function depsLines(deps: Available<DepsObservation>): string[] {
  if (!deps.available) return [`unavailable: ${deps.reason}`];
  const safe = deps.safe.map(
    (bump) => `${bump.name} ${bump.from} to ${bump.to}${bump.group === null ? "" : ` (group ${bump.group})`}`
  );
  const held = deps.held.map((dep) => `${dep.name} ${dep.from} to ${dep.to} (${HELD_WORDS[dep.reason]})`);
  return [`safe bumps: ${listOrNone(safe)}`, `held for a person: ${listOrNone(held)}`];
}

function docsLines(docs: Available<DocsDrift>): string[] {
  if (!docs.available) return [`unavailable: ${docs.reason}`];
  return [
    `README route table is missing: ${listOrNone(docs.missingFromReadme)}`,
    `README routes not in source: ${listOrNone(docs.notInSource)}`,
    `README commands that match no script: ${listOrNone(docs.unknownCommands)}`
  ];
}

function sonarLines(sonar: SonarObservation): string[] {
  if (!sonar.available) return [`unavailable: ${sonar.reason}`];
  const files = sonar.issues.topFiles.slice(0, MAX_LISTED_FILES).map((top) => `${top.file} (${top.count})`);
  let line = `gate ${sonar.gate.status}, ${sonar.issues.total} issues at medium impact or above, top files: ${listOrNone(files)}`;
  const failed = sonar.gate.failedConditions.map((condition) => condition.metric);
  if (failed.length > 0) line += `, failed conditions: ${failed.join(", ")}`;
  return [line];
}

function prChecksLines(prChecks: PrChecksObservation): string[] {
  if (!prChecks.available) return [`unavailable: ${prChecks.reason}`];
  if (prChecks.checks.length === 0) return [prChecks.note ?? "no checks reported yet"];
  const counts = Object.entries(prChecks.summary)
    .filter(([, count]) => count > 0)
    .map(([bucket, count]) => `${count} ${bucket}`);
  const lines = [`${prChecks.checks.length} checks: ${counts.join(", ")}`];
  const open = prChecks.checks.filter((check) => check.bucket === "fail" || check.bucket === "pending");
  for (const check of open.slice(0, MAX_LISTED_CHECKS)) lines.push(`${check.bucket}: ${check.name}`);
  return lines;
}

function flakyLines(flaky: Available<FlakyObservation>): string[] {
  if (!flaky.available) return [`unavailable: ${flaky.reason}`];
  return [summarizeFlaky(flaky)];
}

export function buildForemanBrief(observations: Observations, limits: { maxChars?: number } = {}): string {
  const maxChars = limits.maxChars ?? DEFAULT_BRIEF_CHARS;
  const lines = [
    `Night ${observations.night} round ${observations.round} (${observations.at})`,
    "DEPENDENCIES",
    ...depsLines(observations.deps),
    "DOCS DRIFT",
    ...docsLines(observations.docsDrift),
    "SONARQUBE (main)",
    ...sonarLines(observations.sonar),
    "SONARQUBE (night PR)",
    ...(observations.sonarPr === null ? ["no night PR yet"] : sonarLines(observations.sonarPr)),
    "PR CHECKS",
    ...prChecksLines(observations.prChecks),
    "FLAKE WATCH",
    ...flakyLines(observations.flaky)
  ];
  const text = lines.join("\n");
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - CUT_LINE.length - 1);
  return `${text.slice(0, keep)}\n${CUT_LINE}`;
}
