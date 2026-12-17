import { createHash } from "node:crypto";
import { latestByJob } from "../journal.ts";
import type { CheckResult, JobKind, JobRecord } from "../journal.ts";
import type { DepBump, HeldDep } from "../observe/deps.ts";
import type { DocsDrift } from "../observe/docsDrift.ts";
import type { Observations } from "../observe/index.ts";
import type { SonarIssue } from "../observe/sonar.ts";
import { compareText } from "../observe/sort.ts";
import type { Available } from "../observe/types.ts";
import { matchesForbidden } from "./limits.ts";

export interface DepJobInputs {
  kind: "dep-bump";
  bumps: DepBump[];
}
export interface DocsJobInputs {
  kind: "docs-drift";
  routes: { route: string; source: string }[];
}
export interface SonarJobInputs {
  kind: "sonar-fix";
  file: string;
  issues: SonarIssue[];
}
export type JobInputs = DepJobInputs | DocsJobInputs | SonarJobInputs;
export interface Candidate {
  id: string;
  kind: JobKind;
  title: string;
  summary: string;
  subjects: string[];
  usesTirion: boolean;
  inputs: JobInputs;
}
export interface LeftForPerson {
  what: string;
  why: string;
}
export interface CandidateSet {
  candidates: Candidate[];
  left: LeftForPerson[];
}
export interface CandidateOptions {
  finished: ReadonlySet<string>;
  finishedSubjects: ReadonlySet<string>;
  forbiddenPaths: readonly string[];
}

export const MAX_SONAR_ISSUES_PER_JOB = 3;
export const MAX_CANDIDATES = 25;

const MAX_TITLE_ROUTES = 3;
const HASH_CHARS = 8;
const SECURITY_TYPES: readonly string[] = ["VULNERABILITY", "SECURITY_HOTSPOT"];
const RULES = [
  "Rules for this job:",
  "- Keep the change small and only about this job.",
  "- Do not edit package.json, pnpm-lock.yaml, anything under .github, next.config.ts, src/proxy.ts or any .env file.",
  "- Do not run git, gh, curl or any install command.",
  "- You may run pnpm lint, pnpm typecheck and pnpm test to check your work.",
  "- When you are done, reply with one short line per item saying what you changed, or why you left it."
].join("\n");

export function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, HASH_CHARS);
}

function plural(count: number): string {
  return count === 1 ? "" : "s";
}

function docsCandidate(docs: Available<DocsDrift>): Candidate[] {
  if (!docs.available || docs.missingFromReadme.length === 0) return [];
  const routes = docs.missingFromReadme.map((route) => ({ route, source: docs.routeFiles[route] ?? "" }));
  const names = routes.map((entry) => entry.route);
  const shown = names.slice(0, MAX_TITLE_ROUTES).join(", ");
  const more = names.length > MAX_TITLE_ROUTES ? ` and ${names.length - MAX_TITLE_ROUTES} more` : "";
  return [
    {
      id: `docs-drift/routes-${shortHash(names.join(","))}`,
      kind: "docs-drift",
      title: `Add ${shown}${more} to the README route table`,
      summary: `${names.length} missing README route${plural(names.length)}`,
      subjects: names,
      usesTirion: true,
      inputs: { kind: "docs-drift", routes }
    }
  ];
}

function docsLeft(docs: Available<DocsDrift>): LeftForPerson[] {
  if (!docs.available) return [];
  const routes = docs.notInSource.map((route) => ({
    what: `README route ${route}`,
    why: "the README lists it but no page makes it"
  }));
  const commands = docs.unknownCommands.map((command) => ({
    what: `README command ${command}`,
    why: "no package.json script matches it"
  }));
  return [...routes, ...commands];
}

// Bumps of one group make one job, groups keep the order they first appear in.
function groupBumps(safe: readonly DepBump[]): DepBump[][] {
  const jobs: DepBump[][] = [];
  const byGroup = new Map<string, DepBump[]>();
  for (const bump of safe) {
    const existing = bump.group === null ? undefined : byGroup.get(bump.group);
    if (existing !== undefined) {
      existing.push(bump);
      continue;
    }
    const job = [bump];
    jobs.push(job);
    if (bump.group !== null) byGroup.set(bump.group, job);
  }
  return jobs;
}

function joinNames(names: readonly string[]): string {
  if (names.length === 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function depTitle(bumps: readonly DepBump[]): string {
  const [first] = bumps;
  if (bumps.length === 1 && first !== undefined) return `Bump ${first.name} from ${first.from} to ${first.to}`;
  return `Bump ${joinNames(bumps.map((bump) => bump.name))} (${first?.group} group)`;
}

function depCandidate(unsorted: readonly DepBump[]): Candidate {
  const bumps = [...unsorted].sort((a, b) => compareText(a.name, b.name));
  const subjects = bumps.map((bump) => `${bump.name}@${bump.to}`);
  return {
    id: `dep-bump/${subjects.join("+")}`,
    kind: "dep-bump",
    title: depTitle(bumps),
    summary: bumps.map((bump) => `${bump.name} ${bump.from} to ${bump.to}`).join(", "),
    subjects,
    usesTirion: false,
    inputs: { kind: "dep-bump", bumps }
  };
}

function heldLeft(held: readonly HeldDep[]): LeftForPerson[] {
  return held.map((dep) => ({ what: `${dep.name} ${dep.from} to ${dep.to}`, why: dep.detail }));
}

function issueLocation(issue: SonarIssue): string {
  return `${issue.file}:${issue.line ?? "?"} ${issue.rule}`;
}

interface SonarSplit {
  usable: SonarIssue[];
  left: LeftForPerson[];
}

function splitIssues(items: readonly SonarIssue[], options: CandidateOptions): SonarSplit {
  const split: SonarSplit = { usable: [], left: [] };
  for (const issue of items) {
    if (SECURITY_TYPES.includes(issue.type)) {
      split.left.push({ what: issueLocation(issue), why: "a security issue, a person should review it" });
    } else if (options.forbiddenPaths.some((pattern) => matchesForbidden(issue.file, pattern))) {
      split.left.push({ what: issueLocation(issue), why: "in a file Night Porter may not change" });
    } else if (!options.finishedSubjects.has(issue.key)) {
      split.usable.push(issue);
    }
  }
  return split;
}

function groupByFile(issues: readonly SonarIssue[]): [string, SonarIssue[]][] {
  const byFile = new Map<string, SonarIssue[]>();
  for (const issue of issues) byFile.set(issue.file, [...(byFile.get(issue.file) ?? []), issue]);
  return [...byFile.entries()].sort((a, b) => b[1].length - a[1].length || compareText(a[0], b[0]));
}

function sonarCandidate(file: string, all: readonly SonarIssue[]): Candidate {
  const issues = all.slice(0, MAX_SONAR_ISSUES_PER_JOB);
  const keys = issues.map((issue) => issue.key);
  const rules = issues.map((issue) => issue.rule).join(", ");
  const s = plural(issues.length);
  return {
    id: `sonar-fix/${file}-${shortHash([...keys].sort(compareText).join(","))}`,
    kind: "sonar-fix",
    title: `Fix ${issues.length} SonarQube issue${s} in ${file}`,
    summary: `${issues.length} issue${s} in ${file}: ${rules}`,
    subjects: keys,
    usesTirion: true,
    inputs: { kind: "sonar-fix", file, issues }
  };
}

export function buildCandidates(obs: Observations, options: CandidateOptions): CandidateSet {
  const all: Candidate[] = [...docsCandidate(obs.docsDrift)];
  const left: LeftForPerson[] = docsLeft(obs.docsDrift);
  if (obs.deps.available) {
    all.push(...groupBumps(obs.deps.safe).map(depCandidate));
    left.push(...heldLeft(obs.deps.held));
  }
  if (obs.sonar.available) {
    const split = splitIssues(obs.sonar.issues.items, options);
    all.push(...groupByFile(split.usable).map(([file, issues]) => sonarCandidate(file, issues)));
    left.push(...split.left);
  }
  const candidates = all.filter((candidate) => !options.finished.has(candidate.id)).slice(0, MAX_CANDIDATES);
  return { candidates, left };
}

function listOrNone(lines: readonly string[]): string[] {
  return lines.length === 0 ? ["none"] : [...lines];
}

export function candidateBrief(candidates: readonly Candidate[], tonight: readonly JobRecord[]): string {
  const open = candidates.map((candidate) => `- ${candidate.id} | ${candidate.kind} | ${candidate.title}`);
  const done = [...latestByJob(tonight).values()].map((record) => `- ${record.id}: ${record.status}`);
  return ["CANDIDATE JOBS", ...listOrNone(open), "FINISHED TONIGHT", ...listOrNone(done)].join("\n");
}

function docsMiddle(inputs: DocsJobInputs): string {
  const lines = inputs.routes.map((entry) => `- ${entry.route}, page source ${entry.source}`);
  return [
    'The README route table (the table whose first column is "Route") is missing these routes:',
    ...lines,
    "",
    "Add one row per route to that table, in the style of the rows around it: the route in backticks in the first column and one plain sentence in the second column that says what the page shows. Read each page source to write the sentence. Put each new row right after its parent route. Change only README.md."
  ].join("\n");
}

function sonarMiddle(inputs: SonarJobInputs): string {
  const lines = inputs.issues.map(
    (issue) => `- line ${issue.line ?? "?"}, rule ${issue.rule} (${issue.severity}): ${issue.message}`
  );
  return [
    `SonarQube reports these open issues in ${inputs.file}:`,
    ...lines,
    "",
    `Fix these issues in ${inputs.file} without changing what the code does.`
  ].join("\n");
}

function header(candidate: Candidate): string {
  return `Night Porter job ${candidate.id} for Spool.\n`;
}

export function taskText(candidate: Candidate): string {
  const { inputs } = candidate;
  if (inputs.kind === "dep-bump") throw new Error("dep-bump jobs have no task text, use repairTaskText");
  const middle = inputs.kind === "docs-drift" ? docsMiddle(inputs) : sonarMiddle(inputs);
  return `${header(candidate)}\n${middle}\n\n${RULES}`;
}

export function repairTaskText(candidate: Candidate, red: CheckResult): string {
  const { inputs } = candidate;
  if (inputs.kind !== "dep-bump") throw new Error("repairTaskText is only for dep-bump jobs");
  const asked = inputs.bumps.map((bump) => `${bump.name} ${bump.specifier}`).join(", ");
  const body = [
    `package.json now asks for ${asked}. After pnpm install, the check \`pnpm ${red.name}\` fails. The last lines of its output:`,
    "",
    red.tail,
    "",
    `Fix the code so \`pnpm ${red.name}\` passes with the new versions. Do not change package.json or pnpm-lock.yaml and do not downgrade anything.`
  ].join("\n");
  return `${header(candidate)}\n${body}\n\n${RULES}`;
}
