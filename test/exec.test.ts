import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createExec } from "../src/exec.ts";
import { createFakeExec } from "./support/fake-exec.ts";

const node = process.execPath;

test("createExec captures stdout and stderr separately", async () => {
  const result = await createExec().run(node, ["-e", "process.stdout.write('out'); process.stderr.write('err')"]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "out");
  assert.equal(result.stderr, "err");
  assert.equal(result.timedOut, false);
  assert.ok(result.ms >= 0);
});

test("createExec returns a nonzero exit code without throwing", async () => {
  const result = await createExec().run(node, ["-e", "process.exit(3)"]);
  assert.equal(result.code, 3);
  assert.equal(result.timedOut, false);
});

test("createExec honours cwd", async () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const result = await createExec().run(node, ["-e", "process.stdout.write(process.cwd())"], { cwd: dir });
    assert.equal(result.stdout, realpathSync(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createExec applies env exactly when given and does not merge process.env", async () => {
  process.env.NP_EXEC_TEST_MARKER = "from-parent";
  try {
    const script = "process.stdout.write(JSON.stringify(process.env))";
    const result = await createExec().run(node, ["-e", script], { env: { NP_EXEC_ONLY: "yes", NP_EXEC_GONE: undefined } });
    const env = JSON.parse(result.stdout) as Record<string, string>;
    assert.equal(env.NP_EXEC_ONLY, "yes");
    assert.equal(env.NP_EXEC_TEST_MARKER, undefined);
    assert.equal(env.NP_EXEC_GONE, undefined);
  } finally {
    delete process.env.NP_EXEC_TEST_MARKER;
  }
});

test("createExec writes input to stdin and closes it", async () => {
  const script = "let s = ''; process.stdin.on('data', (d) => (s += d)).on('end', () => process.stdout.write(s.toUpperCase()))";
  const result = await createExec().run(node, ["-e", script], { input: "hello" });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "HELLO");
});

test("createExec kills a timed-out child and reports code 124", async () => {
  const script = "process.stdout.write(String(process.pid)); setTimeout(() => {}, 30000)";
  const result = await createExec().run(node, ["-e", script], { timeoutMs: 3000 });
  assert.equal(result.timedOut, true);
  assert.equal(result.code, 124);
  const pid = Number(result.stdout);
  assert.ok(Number.isInteger(pid) && pid > 0, `child printed no pid: ${JSON.stringify(result.stdout)}`);
  assert.throws(() => process.kill(pid, 0), (error: unknown) => (error as NodeJS.ErrnoException).code === "ESRCH");
});

test("createExec returns code 127 and the error message when the command does not exist", async () => {
  const result = await createExec().run("night-porter-no-such-binary", []);
  assert.equal(result.code, 127);
  assert.match(result.stderr, /ENOENT/);
});

test("createExec reports a child ended by a signal as 128 plus the signal number", async () => {
  const result = await createExec().run(node, ["-e", "process.kill(process.pid, 'SIGTERM')"]);
  assert.equal(result.code, 143);
  assert.equal(result.timedOut, false);
});

test("createFakeExec answers with the first matching entry and fills defaults", async () => {
  const { exec, calls } = createFakeExec([
    { match: (cmd) => cmd === "git", result: { stdout: "main\n" } },
    { match: (cmd, args) => cmd === "git" && args[0] === "status", result: { code: 9 } }
  ]);
  const result = await exec.run("git", ["status"], { cwd: "/tmp/x" });
  assert.deepEqual(result, { code: 0, stdout: "main\n", stderr: "", ms: 0, timedOut: false });
  assert.deepEqual(calls, [{ cmd: "git", args: ["status"], options: { cwd: "/tmp/x" } }]);
});

test("createFakeExec throws an error naming the command when nothing matches", async () => {
  const { exec, calls } = createFakeExec([{ match: (cmd) => cmd === "pnpm", result: {} }]);
  await assert.rejects(exec.run("tirion", ["run"]), /tirion/);
  assert.equal(calls.length, 1);
});
