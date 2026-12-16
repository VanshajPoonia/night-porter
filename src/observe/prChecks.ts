import type { Exec, ExecResult } from "../exec.ts";
import type { Available } from "./types.ts";

export interface PrCheck {
  name: string;
  state: string;
  bucket: "pass" | "fail" | "pending" | "skipping" | "cancel" | "unknown";
}

export interface PrChecksFacts {
  branch: string;
  pr: number | null;
  checks: PrCheck[];
  summary: { pass: number; fail: number; pending: number; skipping: number; cancel: number; unknown: number };
  note: string | null;
}

export type PrChecksObservation = Available<PrChecksFacts>;

export interface PrChecksOptions {
  repo: string;
  branch: string;
  cwd?: string;
  timeoutMs?: number;
}

type Bucket = PrCheck["bucket"];
type Summary = PrChecksFacts["summary"];

const DEFAULT_TIMEOUT_MS = 60_000;
const TAIL_CHARS = 200;
const CHECKS_FIELDS = "name,state,bucket";
const CHECKS_OK_CODES: readonly number[] = [0, 1, 8];
const KNOWN_BUCKETS: readonly Bucket[] = ["pass", "fail", "pending", "skipping", "cancel"];
const NO_CHECKS_TEXT = "no checks reported";
const NO_PR_TEXTS: readonly string[] = ["Could not resolve to a PullRequest", "no pull requests found"];
const UNEXPECTED = "unexpected output";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function tail(result: ExecResult): string {
  if (result.timedOut) return "timed out";
  const text = result.stderr.trim().slice(-TAIL_CHARS);
  return text === "" ? `exit ${result.code}` : text;
}

function emptySummary(): Summary {
  return { pass: 0, fail: 0, pending: 0, skipping: 0, cancel: 0, unknown: 0 };
}

function toCheck(raw: unknown): PrCheck | null {
  if (!isRecord(raw) || typeof raw.name !== "string") return null;
  const state = typeof raw.state === "string" ? raw.state : "";
  const bucket = KNOWN_BUCKETS.find((known) => known === raw.bucket) ?? "unknown";
  return { name: raw.name, state, bucket };
}

function build(branch: string, pr: number | null, checks: PrCheck[], note: string | null): PrChecksObservation {
  const summary = emptySummary();
  for (const check of checks) summary[check.bucket] += 1;
  return { available: true, branch, pr, checks, summary, note };
}

function noPr(branch: string): PrChecksObservation {
  return build(branch, null, [], `no open PR for ${branch} yet`);
}

function unavailable(reason: string): PrChecksObservation {
  return { available: false, reason };
}

// Reads the open night PR and its checks through gh; never throws.
export async function observePrChecks(exec: Exec, options: PrChecksOptions): Promise<PrChecksObservation> {
  const { repo, branch } = options;
  const run = { cwd: options.cwd, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS };
  try {
    const listed = await exec.run(
      "gh",
      ["pr", "list", "-R", repo, "--head", branch, "--state", "open", "--json", "number", "--limit", "1"],
      run
    );
    if (listed.timedOut || listed.code !== 0) return unavailable(`gh pr list failed: ${tail(listed)}`);
    const found = parseJson(listed.stdout);
    if (!Array.isArray(found)) return unavailable(`gh pr list gave ${UNEXPECTED}`);
    if (found.length === 0) return noPr(branch);
    const first: unknown = found[0];
    if (!isRecord(first) || typeof first.number !== "number") return unavailable(`gh pr list gave ${UNEXPECTED}`);
    const pr = first.number;

    const checked = await exec.run(
      "gh",
      ["pr", "checks", String(pr), "-R", repo, "--json", CHECKS_FIELDS],
      run
    );
    if (checked.timedOut) return unavailable("gh pr checks failed: timed out");
    const parsed = parseJson(checked.stdout);
    if (CHECKS_OK_CODES.includes(checked.code) && Array.isArray(parsed)) {
      const checks = parsed.map(toCheck).filter((check): check is PrCheck => check !== null);
      return build(branch, pr, checks, checks.length === 0 ? "no checks reported yet" : null);
    }
    if (checked.code === 1 && checked.stderr.includes(NO_CHECKS_TEXT)) {
      return build(branch, pr, [], "no checks reported yet");
    }
    if (NO_PR_TEXTS.some((text) => checked.stderr.includes(text))) return noPr(branch);
    const detail = CHECKS_OK_CODES.includes(checked.code) ? UNEXPECTED : tail(checked);
    return unavailable(`gh pr checks failed: ${detail}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return unavailable(`gh call failed: ${message}`);
  }
}
