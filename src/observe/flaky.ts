import type { Exec } from "../exec.ts";
import { compareText } from "./sort.ts";

export interface TestOutcome {
  name: string;
  ok: boolean;
}

export interface FlakyTestStat {
  pass: number;
  fail: number;
}

export interface FlakyObservation {
  command: string[];
  runs: number;
  runsWithResults: number;
  failedRuns: number;
  unparsedRuns: number;
  tests: Record<string, FlakyTestStat>;
  flaky: string[];
  alwaysFailing: string[];
  totalTestRuns: number;
}

const DEFAULT_TIMEOUT_MS = 600_000;
// Top level spec lines only: the symbol sits in column 0 and nested lines are indented.
const TIMING_SUFFIX = / \(\d+(?:\.\d+)?ms\)$/;
const TAP_LINE = /^(not ok|ok) \d+ - (.*)$/;
const TAP_DIRECTIVE = /\s#\s*(SKIP|TODO)\b/i;
const TAP_SUBTEST = /\s#\s*Subtest\b.*$/i;
// The spec reporter repeats every failed test after this line, so reading stops here.
const FAILURE_REPORT = /^✖ failing tests:?$/u;

function parseSpecLine(line: string): TestOutcome | null {
  const symbol = line[0];
  if (symbol !== "✔" && symbol !== "✖") return null;
  if (!line.startsWith(" ", 1)) return null;
  let start = 1;
  while (line.startsWith(" ", start)) start += 1;
  const body = line.slice(start).trimEnd();
  if (body === "") return null;
  const name = body.replace(TIMING_SUFFIX, "");
  return { name, ok: symbol === "✔" };
}

export function parseTestOutput(text: string): TestOutcome[] {
  const outcomes: TestOutcome[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (FAILURE_REPORT.test(line.trim())) break;
    const spec = parseSpecLine(line);
    if (spec !== null) {
      outcomes.push(spec);
      continue;
    }
    const tap = TAP_LINE.exec(line);
    if (tap === null || TAP_DIRECTIVE.test(tap[2])) continue;
    outcomes.push({ name: tap[2].replace(TAP_SUBTEST, "").trim(), ok: tap[1] === "ok" });
  }
  return outcomes;
}

export function summarizeFlaky(obs: FlakyObservation): string {
  const distinct = Object.keys(obs.tests).length;
  const head =
    obs.flaky.length === 0
      ? `0 flaky in ${obs.totalTestRuns} test runs (${obs.runs} runs of ${distinct} tests)`
      : `${obs.flaky.length} flaky test${obs.flaky.length === 1 ? "" : "s"} in ${obs.totalTestRuns} test runs: ${obs.flaky.join(", ")}`;
  return obs.unparsedRuns > 0 ? `${head}. ${obs.unparsedRuns} of ${obs.runs} runs gave no test results.` : head;
}

export async function observeFlaky(
  exec: Exec,
  options: { cloneDir: string; command: string[]; runs: number; timeoutMs?: number }
): Promise<FlakyObservation> {
  if (!Number.isInteger(options.runs) || options.runs < 1) {
    throw new Error(`runs must be a positive integer, got ${options.runs}`);
  }
  const [program, ...args] = options.command;
  if (program === undefined) throw new Error("command must not be empty");

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const stats = new Map<string, FlakyTestStat>();
  let failedRuns = 0;
  let unparsedRuns = 0;
  let runsWithResults = 0;
  let totalTestRuns = 0;

  for (let run = 0; run < options.runs; run += 1) {
    const result = await exec.run(program, args, { cwd: options.cloneDir, timeoutMs });
    if (result.code !== 0 || result.timedOut) failedRuns += 1;
    const outcomes = [...parseTestOutput(result.stdout), ...parseTestOutput(result.stderr)];
    if (outcomes.length === 0) {
      unparsedRuns += 1;
    } else {
      runsWithResults += 1;
    }
    for (const outcome of outcomes) {
      const stat = stats.get(outcome.name) ?? { pass: 0, fail: 0 };
      if (outcome.ok) {
        stat.pass += 1;
      } else {
        stat.fail += 1;
      }
      stats.set(outcome.name, stat);
      totalTestRuns += 1;
    }
  }

  const flaky = [...stats]
    .filter(([, stat]) => stat.pass > 0 && stat.fail > 0)
    .map(([name]) => name)
    .sort(compareText);
  const alwaysFailing = [...stats]
    .filter(([, stat]) => stat.pass === 0 && stat.fail > 0)
    .map(([name]) => name)
    .sort(compareText);

  return {
    command: [...options.command],
    runs: options.runs,
    runsWithResults,
    failedRuns,
    unparsedRuns,
    tests: Object.fromEntries(stats),
    flaky,
    alwaysFailing,
    totalTestRuns
  };
}
