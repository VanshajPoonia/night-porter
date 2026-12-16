import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Scrubber } from "./scrub.ts";

export interface RunLogPaths {
  log: string;
  events: string;
}

export interface RunLog {
  line(text: string, round?: number): void;
  event(value: Record<string, unknown>): void;
  paths: RunLogPaths;
}

export interface RunLogOptions {
  dir: string;
  scrubber: Scrubber;
  now?: () => Date;
}

export interface ParsedRunLogLine {
  ts: Date;
  round: number | null;
  text: string;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const LINE_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30) \[(?:round (\d+)|shift)\] (.*)$/;
const NEWLINE_PATTERN = /\r\n|\r|\n/g;

// Renders an instant as its wall-clock time in IST, e.g. 2026-12-19T01:40:03+05:30.
export function formatIst(date: Date): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  const pad = (n: number, width = 2): string => String(n).padStart(width, "0");
  const day = `${pad(shifted.getUTCFullYear(), 4)}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
  const time = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
  return `${day}T${time}+05:30`;
}

export function createRunLog(options: RunLogOptions): RunLog {
  const { scrubber } = options;
  const now = options.now ?? (() => new Date());
  mkdirSync(options.dir, { recursive: true });
  const paths: RunLogPaths = {
    log: join(options.dir, "run.log"),
    events: join(options.dir, "events.jsonl")
  };
  return {
    paths,
    line(text, round) {
      const scrubbed = scrubber.text(text).replace(NEWLINE_PATTERN, " ");
      const tag = round === undefined ? "[shift]" : `[round ${round}]`;
      appendFileSync(paths.log, `${formatIst(now())} ${tag} ${scrubbed}\n`);
    },
    event(value) {
      const record = { ts: formatIst(now()), ...value };
      appendFileSync(paths.events, `${scrubber.json(record)}\n`);
    }
  };
}

// Returns null for any line that run.log would not contain.
export function parseRunLogLine(line: string): ParsedRunLogLine | null {
  const match = LINE_PATTERN.exec(line);
  if (match === null) return null;
  const [, stamp, round, text] = match;
  return {
    ts: new Date(stamp),
    round: round === undefined ? null : Number(round),
    text
  };
}
