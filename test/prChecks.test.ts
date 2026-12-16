import assert from "node:assert/strict";
import { test } from "node:test";
import { observePrChecks, type PrChecksFacts, type PrChecksObservation } from "../src/observe/prChecks.ts";
import { createFakeExec, type ScriptEntry } from "./support/fake-exec.ts";
import type { ExecResult } from "../src/exec.ts";

const REPO = "VanshajPoonia/spool";
const BRANCH = "night-porter/upkeep";
const LIST_ARGS = ["pr", "list", "-R", REPO, "--head", BRANCH, "--state", "open", "--json", "number", "--limit", "1"];
const CHECKS_ARGS = ["pr", "checks", "12", "-R", REPO, "--json", "name,state,bucket"];
const MIXED = JSON.stringify([
  { name: "lint", state: "SUCCESS", bucket: "pass" },
  { name: "test", state: "FAILURE", bucket: "fail" },
  { name: "sonar", state: "PENDING", bucket: "pending" }
]);
const PR_12 = '[{"number":12}]';

type Answer = Partial<ExecResult>;

function listed(result: Answer): ScriptEntry {
  return { match: (_cmd, args) => args[1] === "list", result };
}

function checked(result: Answer): ScriptEntry {
  return { match: (_cmd, args) => args[1] === "checks", result };
}

async function observe(
  script: ScriptEntry[],
  extra: { cwd?: string; timeoutMs?: number } = {}
): Promise<{ result: PrChecksObservation; calls: ReturnType<typeof createFakeExec>["calls"] }> {
  const fake = createFakeExec(script);
  const result = await observePrChecks(fake.exec, { repo: REPO, branch: BRANCH, ...extra });
  return { result, calls: fake.calls };
}

function facts(result: PrChecksObservation): PrChecksFacts {
  assert.equal(result.available, true);
  if (!result.available) throw new Error("unreachable");
  return result;
}

function reasonOf(result: PrChecksObservation): string {
  assert.equal(result.available, false);
  if (result.available) throw new Error("unreachable");
  return result.reason;
}

test("no open PR is a normal answer with one gh call", async () => {
  const { result, calls } = await observe([listed({ code: 0, stdout: "[]" })]);
  const value = facts(result);
  assert.equal(value.pr, null);
  assert.deepEqual(value.checks, []);
  assert.ok(value.note?.includes(BRANCH));
  assert.equal(calls.length, 1);
});

test("mixed checks are summarised and the checks call uses the PR number", async () => {
  const { result, calls } = await observe([
    listed({ code: 0, stdout: PR_12 }),
    checked({ code: 1, stdout: MIXED })
  ]);
  const value = facts(result);
  assert.equal(value.pr, 12);
  assert.equal(value.checks.length, 3);
  assert.deepEqual(value.summary, { pass: 1, fail: 1, pending: 1, skipping: 0, cancel: 0, unknown: 0 });
  assert.equal(value.note, null);
  assert.deepEqual(calls[1].args, CHECKS_ARGS);
  assert.deepEqual(calls[0].args, LIST_ARGS);
});

test("pending exit 8 with JSON is parsed", async () => {
  const { result } = await observe([listed({ code: 0, stdout: PR_12 }), checked({ code: 8, stdout: MIXED })]);
  assert.equal(facts(result).summary.pending, 1);
});

test("exit 0 with all checks passing is parsed", async () => {
  const allPass = JSON.stringify([{ name: "lint", state: "SUCCESS", bucket: "pass" }]);
  const { result } = await observe([listed({ code: 0, stdout: PR_12 }), checked({ code: 0, stdout: allPass })]);
  assert.deepEqual(facts(result).summary, { pass: 1, fail: 0, pending: 0, skipping: 0, cancel: 0, unknown: 0 });
});

test("unknown buckets become unknown and nameless entries are skipped", async () => {
  const odd = JSON.stringify([
    { name: "a", state: "X", bucket: "weird" },
    { state: "SUCCESS", bucket: "pass" }
  ]);
  const { result } = await observe([listed({ code: 0, stdout: PR_12 }), checked({ code: 0, stdout: odd })]);
  const value = facts(result);
  assert.deepEqual(value.checks, [{ name: "a", state: "X", bucket: "unknown" }]);
  assert.equal(value.summary.unknown, 1);
});

test("PR with no checks gives the no checks note", async () => {
  const { result } = await observe([
    listed({ code: 0, stdout: PR_12 }),
    checked({ code: 1, stdout: "", stderr: "no checks reported on the 'x' branch" })
  ]);
  const value = facts(result);
  assert.equal(value.pr, 12);
  assert.deepEqual(value.checks, []);
  assert.equal(value.note, "no checks reported yet");
});

test("a PR that vanished between the calls is treated as no PR", async () => {
  const { result } = await observe([
    listed({ code: 0, stdout: PR_12 }),
    checked({ code: 1, stdout: "", stderr: "GraphQL: Could not resolve to a PullRequest with the number of 12." })
  ]);
  const value = facts(result);
  assert.equal(value.pr, null);
  assert.ok(value.note?.includes(BRANCH));
});

test("gh pr list failure is unavailable with its stderr", async () => {
  const { result } = await observe([listed({ code: 1, stderr: "boom" })]);
  const reason = reasonOf(result);
  assert.ok(reason.startsWith("gh pr list failed: "));
  assert.ok(reason.includes("boom"));
});

test("gh pr list timeout is unavailable", async () => {
  const { result } = await observe([listed({ code: 124, timedOut: true })]);
  assert.equal(reasonOf(result), "gh pr list failed: timed out");
});

test("gh pr list with non JSON output is unavailable", async () => {
  const { result } = await observe([listed({ code: 0, stdout: "nope" })]);
  assert.equal(reasonOf(result), "gh pr list gave unexpected output");
});

test("gh pr list returning an object is unavailable", async () => {
  const { result } = await observe([listed({ code: 0, stdout: "{}" })]);
  assert.equal(reasonOf(result), "gh pr list gave unexpected output");
});

test("gh pr checks exit 4 is unavailable", async () => {
  const { result } = await observe([
    listed({ code: 0, stdout: PR_12 }),
    checked({ code: 4, stderr: "auth required" })
  ]);
  const reason = reasonOf(result);
  assert.ok(reason.startsWith("gh pr checks failed: "));
  assert.ok(reason.includes("auth required"));
});

test("gh pr checks timeout is unavailable", async () => {
  const { result } = await observe([
    listed({ code: 0, stdout: PR_12 }),
    checked({ code: 124, timedOut: true })
  ]);
  assert.equal(reasonOf(result), "gh pr checks failed: timed out");
});

test("gh pr checks with bad JSON is unavailable", async () => {
  const { result } = await observe([listed({ code: 0, stdout: PR_12 }), checked({ code: 0, stdout: "[" })]);
  assert.ok(reasonOf(result).startsWith("gh pr checks failed: "));
});

test("cwd and timeoutMs are passed through to exec", async () => {
  const { calls } = await observe(
    [listed({ code: 0, stdout: "[]" })],
    { cwd: "/tmp/spool", timeoutMs: 5000 }
  );
  assert.equal(calls[0].options?.cwd, "/tmp/spool");
  assert.equal(calls[0].options?.timeoutMs, 5000);
});
