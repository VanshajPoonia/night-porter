import { formatIst, parseRunLogLine } from "./runlog.ts";
import type { ParsedRunLogLine } from "./runlog.ts";

export const MIN_SPAN_MS = 6 * 60 * 60 * 1000;
export const MAX_GAP_MS = 25 * 60 * 1000;

export interface LogVerdict {
  ok: boolean;
  lines: number;
  ignored: number;
  first: Date | null;
  last: Date | null;
  spanMs: number;
  longestGapMs: number;
  gapFrom: Date | null;
  gapTo: Date | null;
  resumes: number;
  wakes: number;
  reasons: string[];
}

// Renders a duration as whole minutes: "12m" under an hour, otherwise "7h02m".
export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
}

// Checks that a run log spans at least 6 hours with no gap over 25 minutes.
export function verifyLog(text: string): LogVerdict {
  const rawLines = text.split("\n").filter((line) => line !== "");
  const parsed: ParsedRunLogLine[] = [];
  let ignored = 0;
  for (const raw of rawLines) {
    const entry = parseRunLogLine(raw);
    if (entry === null) ignored += 1;
    else parsed.push(entry);
  }
  const resumes = parsed.filter((entry) => entry.text.startsWith("resuming round")).length;
  const wakes = parsed.filter((entry) => entry.text.startsWith("woke after")).length;
  const first = parsed.length > 0 ? parsed[0].ts : null;
  const last = parsed.length > 0 ? parsed[parsed.length - 1].ts : null;
  const spanMs = first !== null && last !== null ? last.getTime() - first.getTime() : 0;

  let longestGapMs = 0;
  let gapFrom: Date | null = null;
  let gapTo: Date | null = null;
  for (let i = 1; i < parsed.length; i += 1) {
    const gap = parsed[i].ts.getTime() - parsed[i - 1].ts.getTime();
    if (gap > longestGapMs) {
      longestGapMs = gap;
      gapFrom = parsed[i - 1].ts;
      gapTo = parsed[i].ts;
    }
  }

  const reasons: string[] = [];
  if (parsed.length < 2) {
    reasons.push("fewer than two log lines");
  } else {
    if (spanMs < MIN_SPAN_MS) reasons.push(`span ${formatDuration(spanMs)} is under 6h00m`);
    if (longestGapMs > MAX_GAP_MS && gapFrom !== null && gapTo !== null) {
      reasons.push(`longest gap ${formatDuration(longestGapMs)} is over 25m (${formatIst(gapFrom)} to ${formatIst(gapTo)})`);
    }
  }

  return {
    ok: reasons.length === 0,
    lines: rawLines.length,
    ignored,
    first,
    last,
    spanMs,
    longestGapMs,
    gapFrom,
    gapTo,
    resumes,
    wakes,
    reasons
  };
}

// Prints the verdict as the lines the verify-log command shows.
export function formatVerdict(verdict: LogVerdict): string {
  const time = (date: Date | null): string => (date === null ? "none" : formatIst(date));
  const lines = [
    `first: ${time(verdict.first)}`,
    `last: ${time(verdict.last)}`,
    `span: ${formatDuration(verdict.spanMs)}`
  ];
  if (verdict.first !== null && verdict.last !== null && verdict.gapFrom !== null && verdict.gapTo !== null) {
    lines.push(`longest gap: ${formatDuration(verdict.longestGapMs)} (${time(verdict.gapFrom)} to ${time(verdict.gapTo)})`);
  } else {
    lines.push("longest gap: none");
  }
  lines.push(`lines: ${verdict.lines} (${verdict.ignored} ignored)`);
  lines.push(`resumes: ${verdict.resumes}`);
  lines.push(`wakes: ${verdict.wakes}`);
  lines.push(verdict.ok ? "verdict: ok" : `verdict: not ok: ${verdict.reasons.join("; ")}`);
  return `${lines.join("\n")}\n`;
}
