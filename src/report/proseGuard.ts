import { formatUsd } from "../ledger.ts";
import type { SectionKey } from "../omega/agents.ts";
import type { ReportFacts } from "./facts.ts";
import type { ReportProse } from "./render.ts";

export interface GuardResult {
  prose: ReportProse;
  dropped: string[];
}

// The index is the value.
const NUMBER_WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
  "twenty-one", "twenty-two", "twenty-three", "twenty-four", "twenty-five", "twenty-six", "twenty-seven", "twenty-eight", "twenty-nine", "thirty"
] as const;

const PUSHED_CLAIM = /(\d+) (?:jobs? )?(?:landed|pushed|merged)/g;
const GAP_CLAIM = /gap of (\d+)|(\d+)[- ]min(?:ute)?s? gap/g;
const DOLLAR_CLAIM = /\$\d+\.\d{4}/g;
// The verbs include "names", "lists" and "shows" so "only names five of them" is caught.
const CUT_LIST_CLAIM = /\bonly\b[^.]{0,60}\b(?:names?|named|lists?|listed|shows?|shown)\b|\bnot (?:all )?(?:named|listed|shown)\b/;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Longest words first so "twenty-one" wins over "twenty".
const NUMBER_WORD = new RegExp(`\\b(?:${[...NUMBER_WORDS].sort((a, b) => b.length - a.length).map(escapeRegex).join("|")})\\b`, "g");

function withDigits(lower: string): string {
  return lower.replace(NUMBER_WORD, (word) => String(NUMBER_WORDS.indexOf(word as (typeof NUMBER_WORDS)[number])));
}

function pushedProblem(facts: ReportFacts, text: string): string | null {
  for (const match of text.matchAll(PUSHED_CLAIM)) {
    if (Number(match[1]) !== facts.landed.pushed) return match[0];
  }
  return null;
}

function gapProblem(facts: ReportFacts, text: string): string | null {
  const known = facts.duty.gapsOver25.map((gap) => gap.minutes);
  for (const match of text.matchAll(GAP_CLAIM)) {
    if (!known.includes(Number(match[1] ?? match[2]))) return match[0];
  }
  return null;
}

function dollarProblem(facts: ReportFacts, text: string): string | null {
  const { spend } = facts;
  const known = [spend.spentMicros, spend.capMicros, ...spend.byModel.map((row) => row.micros)].map(formatUsd);
  for (const match of text.matchAll(DOLLAR_CLAIM)) {
    if (!known.includes(match[0])) return match[0];
  }
  return null;
}

function cutListProblem(text: string): string | null {
  return CUT_LIST_CLAIM.exec(text)?.[0] ?? null;
}

export function problemIn(facts: ReportFacts, text: string): string | null {
  const digits = withDigits(text.toLowerCase());
  return pushedProblem(facts, digits) ?? gapProblem(facts, digits) ?? dollarProblem(facts, text) ?? cutListProblem(digits);
}

function dropNote(piece: string, claim: string): string {
  return `the Clerk's ${piece} was dropped: it said "${claim}", the facts do not agree`;
}

function guardNotes(facts: ReportFacts, notes: ReportProse["notes"], dropped: string[]): ReportProse["notes"] {
  const kept: ReportProse["notes"] = {};
  for (const key of Object.keys(notes) as SectionKey[]) {
    const note = notes[key];
    if (note === undefined) continue;
    const claim = problemIn(facts, note);
    if (claim === null) kept[key] = note;
    else dropped.push(dropNote(`${key} note`, claim));
  }
  return kept;
}

function guardTomorrow(facts: ReportFacts, items: readonly string[], plain: readonly string[], dropped: string[]): string[] {
  const kept: string[] = [];
  for (const item of items) {
    const claim = problemIn(facts, item);
    if (claim === null) kept.push(item);
    else dropped.push(dropNote("tomorrow item", claim));
  }
  return kept.length > 0 ? kept : [...plain];
}

export function guardProse(facts: ReportFacts, prose: ReportProse, plain: ReportProse): GuardResult {
  const dropped: string[] = [];
  const headlineClaim = problemIn(facts, prose.headline);
  if (headlineClaim !== null) dropped.push(dropNote("headline", headlineClaim));
  const headline = headlineClaim === null ? prose.headline : plain.headline;
  const notes = guardNotes(facts, prose.notes, dropped);
  const tomorrow = guardTomorrow(facts, prose.tomorrow, plain.tomorrow, dropped);
  return { prose: { headline, notes, tomorrow }, dropped };
}
