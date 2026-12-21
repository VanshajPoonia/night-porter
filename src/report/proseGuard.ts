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

const PUSHED_CLAIM = /(?<!round )(\d+) (?:(?:jobs?|commits?|changes?|fixes|bumps?) )?(?:landed|pushed|merged)/g;
const GAP_WORD = /\b(?:gaps?|pause[sd]?|asleep|slept|sleep|sleeping)\b/;
const DURATION = /(\d+)[\s-]*h(?:ours?)?(?:[\s,]*(?:and\s+)?(\d+)[\s-]*m(?:in(?:ute)?s?)?)?(?![a-z])|(\d+)[\s-]*m(?:in(?:ute)?s?)?(?![a-z])/g;
const DOLLAR_CLAIM = /\$\d+(?:\.\d+)?/g;
// The verbs include "names", "lists" and "shows" so "only names five of them" is caught.
const CUT_LIST_CLAIM = /\bonly\b[^.]{0,60}\b(?:names?|named|lists?|listed|shows?|shown)\b|\bnot (?:all )?(?:named|listed|shown)\b/;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Longest words first so "twenty-one" wins over "twenty".
const NUMBER_WORD = new RegExp(`\\b(?:${[...NUMBER_WORDS].sort((a, b) => b.length - a.length).map(escapeRegex).join("|")})\\b`, "g");

function withDigits(lower: string): string {
  const hyphenated = lower.replace(/\b(twenty|thirty) (one|two|three|four|five|six|seven|eight|nine)\b/g, "$1-$2");
  return hyphenated.replace(NUMBER_WORD, (word) => String(NUMBER_WORDS.indexOf(word as (typeof NUMBER_WORDS)[number])));
}

function pushedProblem(facts: ReportFacts, text: string): string | null {
  for (const match of text.matchAll(PUSHED_CLAIM)) {
    if (Number(match[1]) !== facts.landed.pushed) return match[0];
  }
  return null;
}

function minutesOf(match: RegExpMatchArray): number {
  if (match[3] !== undefined) return Number(match[3]);
  return Number(match[1]) * 60 + Number(match[2] ?? 0);
}

function allowedMinutes(facts: ReportFacts): number[] {
  const { gapsOver25, asleepMinutes, spanMinutes } = facts.duty;
  return [...gapsOver25.map((gap) => gap.minutes), asleepMinutes, spanMinutes, spanMinutes - asleepMinutes];
}

function gapProblem(facts: ReportFacts, text: string): string | null {
  const allowed = allowedMinutes(facts);
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (!GAP_WORD.test(sentence)) continue;
    for (const match of sentence.matchAll(DURATION)) {
      if (!allowed.includes(minutesOf(match))) return match[0].trim();
    }
  }
  return null;
}

function decimalsOf(claim: string): number {
  return claim.split(".")[1]?.length ?? 0;
}

function dollarProblem(facts: ReportFacts, text: string): string | null {
  const { spend } = facts;
  const known = [spend.spentMicros, spend.capMicros, ...spend.byModel.map((row) => row.micros)].map((micros) => micros / 1_000_000);
  for (const match of text.matchAll(DOLLAR_CLAIM)) {
    const number = match[0].slice(1);
    const places = decimalsOf(number);
    if (!known.some((figure) => Number(number).toFixed(places) === figure.toFixed(places))) return match[0];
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
