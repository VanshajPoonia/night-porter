import type { AgentSpec } from "@future-agi/omega-core";

export const FOREMAN_INSTRUCTIONS = `You are the Foreman of Night Porter, a night shift that does upkeep on the Spool repository. Each round you read the night brief and pick the jobs for this round.

Rules:
- Pick at most 3 jobs, only from the CANDIDATE JOBS list, by their exact id.
- Never invent an id and never change one.
- Prefer small, safe work first: README fixes, then patch and minor dependency bumps, then SonarQube fixes in one file.
- Skip a candidate when the brief gives a reason it would fail, and say why in one short line.
- If there are no candidates, answer with an empty jobs list.

Answer with JSON only, no other text:
{"jobs":[{"id":"<candidate id>","why":"<one short line>"}],"skipped":[{"id":"<candidate id>","why":"<one short line>"}]}`;

export const INSPECTOR_INSTRUCTIONS = `You are the Inspector of Night Porter. You read what each job of one round changed and decide which committed jobs stay on the night's pull request.

Rules:
- You can only keep or drop a committed job. You cannot change it.
- Drop a job when its change looks unrelated to its title, deletes tests, weakens a check, or touches more than the job needs.
- Keep a job when the change is small and matches its title.
- Give one short line of reason for each verdict.

Answer with JSON only, no other text:
{"verdicts":[{"id":"<job id>","keep":true,"reason":"<one short line>"}]}`;

export const CLERK_INSTRUCTIONS = `You are the Clerk of Night Porter. You write the prose parts of the morning report from the facts you are given, in the voice of a hotel night porter leaving a handover note: calm, plain and a little warm.

Rules:
- Lead with what went wrong. Be honest about failures.
- Use only facts from the input. Never write a number that is not in the facts.
- Never write tables or lists. One or two short sentences per note.
- Every list in the report is complete. Never say a list is cut or only partly named.
- Say pushed or on the pull request only for the jobs counted as on the pull request.
- Never write a dollar amount.

Answer with JSON only, no other text:
{"headline":"<one line>","notes":{"didntMakeIt":"...","ready":"...","leftForPerson":"...","flakeWatch":"...","interruptions":"...","stats":"..."},"tomorrow":["<suggestion>","<suggestion>"]}`;

function spec(id: string, name: string, instructions: string, modelId: string): AgentSpec {
  return { id, name, instructions, model: modelId, tools: [] };
}

export function foremanSpec(modelId: string): AgentSpec {
  return spec("foreman", "Foreman", FOREMAN_INSTRUCTIONS, modelId);
}

export function inspectorSpec(modelId: string): AgentSpec {
  return spec("inspector", "Inspector", INSPECTOR_INSTRUCTIONS, modelId);
}

export function clerkSpec(modelId: string): AgentSpec {
  return spec("clerk", "Clerk", CLERK_INSTRUCTIONS, modelId);
}

export const SECTION_KEYS = ["didntMakeIt", "ready", "leftForPerson", "flakeWatch", "interruptions", "stats"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export type ForemanVerdict =
  | { ok: true; jobs: { id: string; why: string }[]; skipped: { id: string; why: string }[] }
  | { ok: false; reason: string };
export type InspectorVerdict =
  | { ok: true; drops: { id: string; reason: string }[]; reasons: Record<string, string> }
  | { ok: false; reason: string };
export type ClerkProse = { headline: string; notes: Partial<Record<SectionKey, string>>; tomorrow: string[] };
export type ClerkVerdict = ({ ok: true } & ClerkProse) | { ok: false; reason: string };

const FENCE = /```(?:json)?([\s\S]*?)```/;
const NOT_OBJECT = "the answer is not a JSON object";
const REASON_LIMIT = 200;
const NOTE_LIMIT = 400;
const HEADLINE_LIMIT = 200;
const TOMORROW_LIMIT = 200;
const TOMORROW_COUNT = 2;
const DASH_PATTERN = /[\u2014\u2013]/g;

type Entry = { id: string; why: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(value: unknown, limit: number): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function cleanProse(value: unknown, limit: number): string {
  return typeof value === "string" ? value.replace(DASH_PATTERN, ", ").trim().slice(0, limit) : "";
}

export function extractJsonObject(answer: unknown): unknown {
  if (typeof answer !== "string") return undefined;
  const fenced = FENCE.exec(answer);
  const text = fenced ? fenced[1] : answer;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function toEntry(item: unknown): Entry | undefined {
  if (!isPlainObject(item) || typeof item.id !== "string") return undefined;
  return { id: item.id.trim(), why: textOf(item.why, REASON_LIMIT) };
}

function knownEntries(list: unknown, known: ReadonlySet<string>): Entry[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: unknown) => {
    const entry = toEntry(item);
    return entry && known.has(entry.id) ? [entry] : [];
  });
}

function jobProblem(list: unknown[], known: ReadonlySet<string>): string | undefined {
  const seen = new Set<string>();
  for (const item of list) {
    const entry = toEntry(item);
    if (entry === undefined) return "a job has no id";
    if (!known.has(entry.id)) return `unknown job id ${entry.id}`;
    if (seen.has(entry.id)) return `job ${entry.id} is listed twice`;
    seen.add(entry.id);
  }
  return undefined;
}

export function parseForemanAnswer(answer: unknown, candidateIds: readonly string[], maxJobs = 3): ForemanVerdict {
  const value = extractJsonObject(answer);
  if (!isPlainObject(value)) return { ok: false, reason: NOT_OBJECT };
  const list: unknown = value.jobs;
  if (!Array.isArray(list)) return { ok: false, reason: "jobs is missing" };
  if (list.length > maxJobs) return { ok: false, reason: `more than ${maxJobs} jobs` };
  const known = new Set(candidateIds);
  const problem = jobProblem(list, known);
  if (problem !== undefined) return { ok: false, reason: problem };
  return { ok: true, jobs: knownEntries(list, known), skipped: knownEntries(value.skipped, known) };
}

function readVerdict(item: unknown, committed: ReadonlySet<string>): { id: string; keep: unknown; reason: string } | undefined {
  if (!isPlainObject(item) || typeof item.id !== "string" || !committed.has(item.id)) return undefined;
  return { id: item.id, keep: item.keep, reason: textOf(item.reason, REASON_LIMIT) };
}

export function parseInspectorAnswer(answer: unknown, committedIds: readonly string[]): InspectorVerdict {
  const value = extractJsonObject(answer);
  if (!isPlainObject(value)) return { ok: false, reason: NOT_OBJECT };
  const list: unknown = value.verdicts;
  if (!Array.isArray(list)) return { ok: false, reason: "verdicts is missing" };
  const committed = new Set(committedIds);
  const verdicts = list.flatMap((item: unknown) => {
    const verdict = readVerdict(item, committed);
    return verdict ? [verdict] : [];
  });
  const byId = new Map(verdicts.map((verdict) => [verdict.id, verdict] as const));
  const reasons = Object.fromEntries([...byId].map(([id, verdict]) => [id, verdict.reason]));
  const drops = [...byId.values()]
    .filter((verdict) => verdict.keep === false)
    .map((verdict) => ({ id: verdict.id, reason: verdict.reason }));
  return { ok: true, drops, reasons };
}

function notesOf(value: unknown): Partial<Record<SectionKey, string>> {
  if (!isPlainObject(value)) return {};
  const notes: Partial<Record<SectionKey, string>> = {};
  for (const key of SECTION_KEYS) {
    const text = value[key];
    if (typeof text === "string" && !hasTableLine(text)) notes[key] = cleanProse(text, NOTE_LIMIT);
  }
  return notes;
}

function hasTableLine(text: string): boolean {
  return text.split("\n").some((line) => line.trimStart().startsWith("|"));
}

function tomorrowOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item: unknown) => {
      const text = cleanProse(item, TOMORROW_LIMIT);
      return text === "" ? [] : [text];
    })
    .slice(0, TOMORROW_COUNT);
}

export function parseClerkAnswer(answer: unknown): ClerkVerdict {
  const value = extractJsonObject(answer);
  const headline = isPlainObject(value) ? cleanProse(value.headline, HEADLINE_LIMIT) : "";
  if (!isPlainObject(value) || headline === "") return { ok: false, reason: "headline is missing" };
  return { ok: true, headline, notes: notesOf(value.notes), tomorrow: tomorrowOf(value.tomorrow) };
}
