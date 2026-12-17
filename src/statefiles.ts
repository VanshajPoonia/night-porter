import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { Scrubber } from "./scrub.ts";

function scrubText(text: string, scrubber?: Scrubber): string {
  return scrubber ? scrubber.text(text) : text;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function writeJsonAtomic(path: string, value: unknown, scrubber?: Scrubber): void {
  mkdirSync(dirname(path), { recursive: true });
  const text = scrubText(`${JSON.stringify(value, null, 2)}\n`, scrubber);
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

export function readJsonFile<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (error) {
    throw new Error(`bad JSON in ${path}: ${reasonOf(error)}`);
  }
}

export function appendJsonLine(path: string, value: unknown, scrubber?: Scrubber): void {
  mkdirSync(dirname(path), { recursive: true });
  const line = scrubText(JSON.stringify(value), scrubber);
  appendFileSync(path, `${line}\n`);
}

export function readJsonLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n").map((text, index) => ({ text, lineNo: index + 1 }));
  const filled = lines.filter((line) => line.text.trim() !== "");
  const out: T[] = [];
  for (let position = 0; position < filled.length; position += 1) {
    const entry = filled[position];
    try {
      out.push(JSON.parse(entry.text) as T);
    } catch {
      if (position === filled.length - 1) break;
      throw new Error(`bad JSON in ${path} line ${entry.lineNo}`);
    }
  }
  return out;
}
