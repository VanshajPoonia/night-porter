import type { Config } from "../config.ts";
import type { Exec } from "../exec.ts";
import type { CheckResult } from "../journal.ts";

export type CheckName = "lint" | "typecheck" | "test" | "build";
export const CHECK_TIMEOUT_MS: Record<CheckName, number> = { lint: 300_000, typecheck: 300_000, test: 600_000, build: 900_000 };
export const TAIL_LINES = 15;

// Keeps the last lines of output, dropping trailing blank lines.
export function tailLines(text: string, count: number = TAIL_LINES): string {
  const lines = text.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-count).join("\n");
}

// Runs the checks in order and stops at the first red one; later checks are recorded as skipped.
export async function runChecks(
  exec: Exec,
  options: { cfg: Config; names: readonly CheckName[]; env: Record<string, string> }
): Promise<CheckResult[]> {
  const { cfg, names, env } = options;
  const results: CheckResult[] = [];
  let red = false;
  for (const name of names) {
    if (red) {
      results.push({ name, status: "skipped", code: -1, ms: 0, tail: "" });
      continue;
    }
    const [program, ...args] = cfg.target.checks[name];
    const timeoutMs = CHECK_TIMEOUT_MS[name];
    const result = await exec.run(program, args, { cwd: cfg.cloneDir, env, timeoutMs });
    const lines = [tailLines(`${result.stdout}\n${result.stderr}`)];
    if (result.timedOut) lines.push(`timed out after ${timeoutMs / 1000} s`);
    const status = result.code === 0 && !result.timedOut ? "ok" : "red";
    if (status === "red") red = true;
    results.push({ name, status, code: result.code, ms: result.ms, tail: lines.filter((line) => line !== "").join("\n") });
  }
  return results;
}

export function firstRed(results: readonly CheckResult[]): CheckResult | null {
  return results.find((result) => result.status === "red") ?? null;
}

export function allGreen(results: readonly CheckResult[]): boolean {
  return results.length > 0 && results.every((result) => result.status === "ok");
}
