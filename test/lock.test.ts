import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acquireLock, LOCK_HELD_EXIT_CODE, LockHeldError } from "../src/lock.ts";

const CHILD = fileURLToPath(new URL("./support/lock-child.ts", import.meta.url));
const DEAD_PID = 2_000_000_000;

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "night-porter-"));
}

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
}

interface Child {
  pid: number;
  output(): string;
  waitFor(text: string): Promise<void>;
  kill(signal: NodeJS.Signals): void;
  done: Promise<ChildResult>;
}

function startChild(path: string, startAt: number, holdMs: number, mode = "hold"): Child {
  const proc = spawn(process.execPath, [CHILD, path, String(startAt), String(holdMs), mode], {
    stdio: ["ignore", "pipe", "inherit"]
  });
  let stdout = "";
  const waiters: { text: string; resolve: () => void }[] = [];
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    stdout += chunk;
    for (const waiter of waiters) if (stdout.includes(waiter.text)) waiter.resolve();
  });
  const done = new Promise<ChildResult>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code, signal) => resolve({ code, signal, stdout }));
  });
  return {
    pid: proc.pid ?? 0,
    output: () => stdout,
    waitFor: (text) =>
      new Promise<void>((resolve, reject) => {
        if (stdout.includes(text)) return resolve();
        waiters.push({ text, resolve });
        void done.then(() => reject(new Error(`child exited before printing ${text}: ${stdout}`)));
      }),
    kill: (signal) => {
      proc.kill(signal);
    },
    done
  };
}

function readPid(path: string): number {
  return (JSON.parse(readFileSync(path, "utf8")) as { pid: number }).pid;
}

test("five children race: exactly one acquires and four exit 3", async () => {
  const dir = tempDir();
  try {
    const path = join(dir, "nested", "shift.lock");
    const startAt = Date.now() + 800;
    const children = Array.from({ length: 5 }, () => startChild(path, startAt, 1500));
    const results = await Promise.all(children.map((child) => child.done));
    const acquired = results.filter((r) => r.stdout.trim() === "acquired");
    const held = results.filter((r) => r.stdout.trim() === "held");
    assert.equal(acquired.length, 1);
    assert.equal(held.length, 4);
    assert.equal(acquired[0]?.code, 0);
    for (const r of held) assert.equal(r.code, LOCK_HELD_EXIT_CODE);
    assert.equal(existsSync(path), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock from a dead pid is taken over with a stale lock log line", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    writeFileSync(path, JSON.stringify({ pid: DEAD_PID, startedAt: "2026-01-01T00:00:00.000Z", night: "old" }));
    const lines: string[] = [];
    const lock = acquireLock(path, {
      night: "tonight",
      log: (line) => lines.push(line),
      isAlive: (pid) => pid !== DEAD_PID
    });
    try {
      assert.equal(lines.length, 1);
      assert.ok(lines[0]?.includes("stale lock"));
      assert.ok(lines[0]?.includes(String(DEAD_PID)));
      assert.equal(readPid(path), process.pid);
      assert.equal(lock.info.night, "tonight");
    } finally {
      lock.release();
    }
    assert.equal(existsSync(path), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a live holder blocks with LockHeldError", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    const startedAt = "2026-01-01T00:00:00.000Z";
    writeFileSync(path, JSON.stringify({ pid: 4242, startedAt, night: "old" }));
    assert.throws(
      () => acquireLock(path, { night: "tonight", isAlive: () => true }),
      (error: unknown) => {
        assert.ok(error instanceof LockHeldError);
        assert.equal(error.pid, 4242);
        assert.equal(error.startedAt, startedAt);
        assert.equal(error.message, `shift already running (pid 4242 since ${startedAt})`);
        return true;
      }
    );
    assert.equal(readPid(path), 4242);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a young corrupt lock blocks and an old corrupt lock is taken over", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    writeFileSync(path, "{half written");
    assert.throws(
      () => acquireLock(path, { night: "tonight", isAlive: () => false }),
      (error: unknown) => error instanceof LockHeldError && error.pid === 0
    );
    const old = new Date(Date.now() - 60_000);
    utimesSync(path, old, old);
    const lines: string[] = [];
    const lock = acquireLock(path, { night: "tonight", log: (line) => lines.push(line) });
    try {
      assert.ok(lines.some((line) => line.includes("stale lock")));
      assert.equal(readPid(path), process.pid);
    } finally {
      lock.release();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release is idempotent and leaves a lock held by another pid alone", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    const first = acquireLock(path, { night: "tonight" });
    first.release();
    first.release();
    assert.equal(existsSync(path), false);

    const second = acquireLock(path, { night: "tonight" });
    writeFileSync(path, JSON.stringify({ pid: process.pid + 1, startedAt: "2026-01-01T00:00:00.000Z", night: "x" }));
    second.release();
    assert.equal(readPid(path), process.pid + 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release removes the process exit listener it added", () => {
  const dir = tempDir();
  try {
    const before = process.listenerCount("exit");
    const lock = acquireLock(join(dir, "shift.lock"), { night: "tonight" });
    assert.equal(process.listenerCount("exit"), before + 1);
    lock.release();
    assert.equal(process.listenerCount("exit"), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SIGTERM releases the lock and exits 143", async () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    const child = startChild(path, Date.now(), 0, "term");
    await child.waitFor("ready");
    assert.equal(readPid(path), child.pid);
    child.kill("SIGTERM");
    const result = await child.done;
    assert.equal(result.code, 143);
    assert.equal(existsSync(path), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a SIGKILLed holder leaves its lock and the next acquire takes it over", async () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    const child = startChild(path, Date.now(), 60_000);
    await child.waitFor("acquired");
    child.kill("SIGKILL");
    const result = await child.done;
    assert.equal(result.signal, "SIGKILL");
    assert.equal(existsSync(path), true);
    const lines: string[] = [];
    const lock = acquireLock(path, { night: "tonight", log: (line) => lines.push(line) });
    try {
      assert.ok(lines.some((line) => line.includes("stale lock")));
      assert.equal(readPid(path), process.pid);
    } finally {
      lock.release();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function staleFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.includes(".stale."));
}

async function deadChildPid(): Promise<number> {
  const proc = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = proc.pid ?? 0;
  await new Promise<void>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", () => resolve());
  });
  return pid;
}

test("a takeover that renames a fresh live lock restores it and throws LockHeldError", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    writeFileSync(path, JSON.stringify({ pid: DEAD_PID, startedAt: "2026-01-01T00:00:00.000Z", night: "old" }));
    const live = JSON.stringify({ pid: process.pid, startedAt: "2026-02-02T00:00:00.000Z", night: "other" });
    const lines: string[] = [];
    assert.throws(
      () =>
        acquireLock(path, {
          night: "tonight",
          log: (line) => lines.push(line),
          isAlive: (pid) => pid !== DEAD_PID,
          beforeStaleRename: () => writeFileSync(path, live)
        }),
      (error: unknown) => error instanceof LockHeldError && error.pid === process.pid
    );
    assert.equal(readFileSync(path, "utf8"), live);
    assert.deepEqual(staleFiles(dir), []);
    assert.ok(lines.some((line) => line.includes("restored a live lock")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale takeover whose rename hits ENOENT creates a fresh lock", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    writeFileSync(path, JSON.stringify({ pid: DEAD_PID, startedAt: "2026-01-01T00:00:00.000Z", night: "old" }));
    const lock = acquireLock(path, {
      night: "tonight",
      isAlive: (pid) => pid !== DEAD_PID,
      beforeStaleRename: () => unlinkSync(path)
    });
    try {
      assert.equal(readPid(path), process.pid);
      assert.deepEqual(staleFiles(dir), []);
    } finally {
      lock.release();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("five children racing for a dead lock: exactly one takes over and keeps it", async () => {
  const dir = tempDir();
  try {
    const path = join(dir, "shift.lock");
    for (let round = 0; round < 5; round++) {
      const deadPid = await deadChildPid();
      writeFileSync(path, JSON.stringify({ pid: deadPid, startedAt: "2026-01-01T00:00:00.000Z", night: "old" }));
      const startAt = Date.now() + 800;
      const children = Array.from({ length: 5 }, () => startChild(path, startAt, 1500, "verify"));
      const results = await Promise.all(children.map((child) => child.done));
      const acquired = results.filter((r) => r.stdout.startsWith("acquired"));
      const held = results.filter((r) => r.stdout.trim() === "held");
      assert.equal(acquired.length, 1, `round ${round}: ${JSON.stringify(results)}`);
      assert.equal(held.length, 4, `round ${round}`);
      assert.equal(acquired[0]?.code, 0);
      assert.equal(acquired[0]?.stdout, "acquired\nintact\n");
      for (const r of held) assert.equal(r.code, LOCK_HELD_EXIT_CODE);
      assert.deepEqual(staleFiles(dir), [], `round ${round}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
