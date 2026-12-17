import type { NumstatEntry } from "./clone.ts";
import type { DiffStat } from "../journal.ts";

// Lock file rewrites are large by nature, so it is listed but not counted.
export const COUNT_EXEMPT: readonly string[] = ["pnpm-lock.yaml"];

export interface LimitVerdict {
  ok: boolean;
  reason: string | null;
  fileCount: number;
  changedLines: number;
  forbidden: string[];
}

export function matchesForbidden(path: string, pattern: string): boolean {
  if (pattern.endsWith("/**")) {
    return path.startsWith(`${pattern.slice(0, -3)}/`);
  }
  if (pattern.endsWith("*") && pattern.indexOf("*") === pattern.length - 1) {
    const last = path.slice(path.lastIndexOf("/") + 1);
    return last.startsWith(pattern.slice(0, -1));
  }
  return path === pattern;
}

export function diffStat(entries: readonly NumstatEntry[]): DiffStat {
  const files = entries.map((entry) => ({ path: entry.path, added: entry.added, deleted: entry.deleted }));
  const counted = entries.filter((entry) => !COUNT_EXEMPT.includes(entry.path));
  const changedLines = counted.reduce((sum, entry) => sum + (entry.binary ? 0 : entry.added + entry.deleted), 0);
  return { files, fileCount: counted.length, changedLines };
}

export function checkDiffLimits(
  entries: readonly NumstatEntry[],
  limits: { maxFiles: number; maxChangedLines: number; forbiddenPaths: readonly string[] }
): LimitVerdict {
  const forbidden = entries
    .filter((entry) => limits.forbiddenPaths.some((pattern) => matchesForbidden(entry.path, pattern)))
    .map((entry) => entry.path);
  const { fileCount, changedLines } = diffStat(entries);
  const verdict = (reason: string | null): LimitVerdict => ({
    ok: reason === null,
    reason,
    fileCount,
    changedLines,
    forbidden
  });
  if (forbidden.length > 0) return verdict(`touches a forbidden path: ${forbidden.join(", ")}`);
  if (fileCount > limits.maxFiles) return verdict(`changes ${fileCount} files, the limit is ${limits.maxFiles}`);
  if (changedLines > limits.maxChangedLines) {
    return verdict(`changes ${changedLines} lines, the limit is ${limits.maxChangedLines}`);
  }
  return verdict(null);
}
