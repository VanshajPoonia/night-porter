import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, type Config } from "../src/config.ts";
import { allGreen, CHECK_TIMEOUT_MS, firstRed, runChecks, tailLines, type CheckName } from "../src/jobs/verify.ts";
import { createFakeExec, type ScriptEntry } from "./support/fake-exec.ts";

const ALL: CheckName[] = ["lint", "typecheck", "test", "build"];
const ENV = { PATH: "/usr/bin", CI: "1" };

function withCfg<T>(fn: (cfg: Config) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  return (async () => {
    try {
      return await fn(loadConfig({ env: { NP_HOME: dir } }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
}

function greenScript(): ScriptEntry[] {
  return [{ match: () => true, result: { code: 0, stdout: "ok\n", stderr: "" } }];
}

test("all four checks green in order with clone cwd, env and timeouts", async () => {
  await withCfg(async (cfg) => {
    const fake = createFakeExec(greenScript());
    const results = await runChecks(fake.exec, { cfg, names: ALL, env: ENV });
    assert.deepEqual(results.map((r) => [r.name, r.status]), [
      ["lint", "ok"],
      ["typecheck", "ok"],
      ["test", "ok"],
      ["build", "ok"]
    ]);
    assert.equal(fake.calls.length, 4);
    for (const [i, name] of ALL.entries()) {
      const call = fake.calls[i];
      assert.equal(call.cmd, cfg.target.checks[name][0]);
      assert.deepEqual([...call.args], cfg.target.checks[name].slice(1));
      assert.equal(call.options?.cwd, cfg.cloneDir);
      assert.equal(call.options?.env, ENV);
      assert.equal(call.options?.timeoutMs, CHECK_TIMEOUT_MS[name]);
    }
    assert.equal(allGreen(results), true);
    assert.equal(firstRed(results), null);
  });
});

test("lint red keeps the last 15 lines and skips the rest", async () => {
  await withCfg(async (cfg) => {
    const out = Array.from({ length: 10 }, (_, i) => `out ${i}`).join("\n");
    const err = Array.from({ length: 10 }, (_, i) => `err ${i}`).join("\n");
    const fake = createFakeExec([{ match: () => true, result: { code: 1, stdout: out, stderr: err } }]);
    const results = await runChecks(fake.exec, { cfg, names: ALL, env: ENV });
    const lint = results[0];
    assert.equal(lint.status, "red");
    assert.equal(lint.code, 1);
    assert.equal(lint.tail, tailLines(`${out}\n${err}`));
    assert.equal(lint.tail.split("\n").length, 15);
    assert.equal(lint.tail.split("\n")[0], "out 5");
    assert.equal(lint.tail.split("\n").at(-1), "err 9");
    for (const skipped of results.slice(1)) {
      assert.deepEqual(skipped, { name: skipped.name, status: "skipped", code: -1, ms: 0, tail: "" });
    }
    assert.equal(fake.calls.length, 1);
    assert.equal(allGreen(results), false);
    assert.equal(firstRed(results)?.name, "lint");
  });
});

test("a timed out test check is red and ends with the timeout line", async () => {
  await withCfg(async (cfg) => {
    const fake = createFakeExec([{ match: () => true, result: { code: 124, stdout: "", stderr: "", timedOut: true } }]);
    const results = await runChecks(fake.exec, { cfg, names: ["test"], env: ENV });
    assert.equal(results[0].status, "red");
    assert.ok(results[0].tail.endsWith("timed out after 600 s"), results[0].tail);
  });
});

test("names without build never run build", async () => {
  await withCfg(async (cfg) => {
    const fake = createFakeExec(greenScript());
    const results = await runChecks(fake.exec, { cfg, names: ["lint", "typecheck", "test"], env: ENV });
    assert.equal(results.length, 3);
    assert.equal(fake.calls.length, 3);
    for (const [i, name] of (["lint", "typecheck", "test"] as const).entries()) {
      assert.deepEqual([fake.calls[i].cmd, ...fake.calls[i].args], cfg.target.checks[name]);
    }
  });
});

test("tailLines drops trailing blanks and keeps the last lines", () => {
  assert.equal(tailLines("a\nb\n\n", 15), "a\nb");
  assert.equal(tailLines("1\n2\n3", 2), "2\n3");
});

test("allGreen is false for an empty list", () => {
  assert.equal(allGreen([]), false);
});
