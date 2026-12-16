import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { acquireLock, LOCK_HELD_EXIT_CODE, LockHeldError } from "../../src/lock.ts";
import type { Lock } from "../../src/lock.ts";

const [lockPath, startArg, holdArg, mode] = process.argv.slice(2);
if (lockPath === undefined || startArg === undefined || holdArg === undefined) {
  process.stderr.write("usage: lock-child.ts <lockPath> <startEpochMs> <holdMs> [mode]\n");
  process.exit(2);
}

const startAt = Number(startArg);
const holdMs = Number(holdArg);

// Wait until the shared start time so all children race at once.
while (Date.now() < startAt) await setTimeout(1);

let lock: Lock;
try {
  lock = acquireLock(lockPath, { night: "test-night" });
} catch (error) {
  if (error instanceof LockHeldError) {
    process.stdout.write("held\n");
    process.exit(LOCK_HELD_EXIT_CODE);
  }
  throw error;
}

process.stdout.write("acquired\n");

if (mode === "term") {
  lock.releaseOnSignals();
  process.stdout.write("ready\n");
  // Keep the event loop alive until a signal arrives.
  setInterval(() => {}, 1000);
} else {
  await setTimeout(holdMs);
  if (mode === "verify") {
    const owner = (JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: number }).pid;
    process.stdout.write(owner === process.pid ? "intact\n" : "lost\n");
  }
  lock.release();
  process.exit(0);
}
