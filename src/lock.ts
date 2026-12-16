import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export const LOCK_HELD_EXIT_CODE = 3;

const CORRUPT_LOCK_STALE_MS = 10_000;

export class LockHeldError extends Error {
  pid: number;
  startedAt: string;

  constructor(pid: number, startedAt: string) {
    super(`shift already running (pid ${pid} since ${startedAt})`);
    this.name = "LockHeldError";
    this.pid = pid;
    this.startedAt = startedAt;
  }
}

export interface LockInfo {
  pid: number;
  startedAt: string;
  night: string;
}

export interface Lock {
  path: string;
  info: LockInfo;
  release(): void;
  releaseOnSignals(): void;
}

export interface AcquireLockOptions {
  night: string;
  log?: (line: string) => void;
  now?: () => Date;
  isAlive?: (pid: number) => boolean;
}

// A lock file that is unreadable or not valid JSON is reported with pid 0.
interface Holder {
  pid: number;
  startedAt: string;
  corrupt: boolean;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== "ESRCH";
  }
}

function parseLockInfo(text: string): LockInfo | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const { pid, startedAt, night } = record;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return undefined;
  if (typeof startedAt !== "string" || typeof night !== "string") return undefined;
  return { pid, startedAt, night };
}

function readHolder(path: string): Holder | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    return corruptHolder(path);
  }
  const info = parseLockInfo(text);
  if (info === undefined) return corruptHolder(path);
  return { pid: info.pid, startedAt: info.startedAt, corrupt: false };
}

function corruptHolder(path: string): Holder | undefined {
  try {
    return { pid: 0, startedAt: statSync(path).mtime.toISOString(), corrupt: true };
  } catch {
    return undefined;
  }
}

function sameHolder(a: Holder, b: Holder): boolean {
  return a.corrupt === b.corrupt && a.pid === b.pid && (a.corrupt || a.startedAt === b.startedAt);
}

function tryCreate(path: string, info: LockInfo): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
  try {
    writeSync(fd, JSON.stringify(info));
  } finally {
    closeSync(fd);
  }
  return true;
}

function removeIfPresent(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}

function holderOrThrow(path: string, now: Date): LockHeldError {
  const holder = readHolder(path);
  return new LockHeldError(holder?.pid ?? 0, holder?.startedAt ?? now.toISOString());
}

export function acquireLock(path: string, options: AcquireLockOptions): Lock {
  const now = options.now ?? (() => new Date());
  const isAlive = options.isAlive ?? defaultIsAlive;
  const log = options.log ?? (() => {});
  const info: LockInfo = { pid: process.pid, startedAt: now().toISOString(), night: options.night };

  mkdirSync(dirname(path), { recursive: true });

  if (!tryCreate(path, info)) {
    const holder = readHolder(path);
    if (holder !== undefined) {
      const stale = holder.corrupt
        ? now().getTime() - new Date(holder.startedAt).getTime() > CORRUPT_LOCK_STALE_MS
        : !isAlive(holder.pid);
      if (!stale) throw new LockHeldError(holder.pid, holder.startedAt);
      log(`stale lock from pid ${holder.pid} started ${holder.startedAt}, taking over`);
      // Only remove the file if it still holds the same dead holder.
      const again = readHolder(path);
      if (again !== undefined && sameHolder(holder, again)) removeIfPresent(path);
    }
    if (!tryCreate(path, info)) throw holderOrThrow(path, now());
  }

  return createLock(path, info);
}

function createLock(path: string, info: LockInfo): Lock {
  let released = false;
  let signalHandlers: { signal: NodeJS.Signals; handler: () => void }[] = [];

  const removeSignalHandlers = (): void => {
    for (const { signal, handler } of signalHandlers) process.removeListener(signal, handler);
    signalHandlers = [];
  };

  const release = (): void => {
    if (released) return;
    released = true;
    process.removeListener("exit", release);
    removeSignalHandlers();
    const current = readHolder(path);
    if (current !== undefined && !current.corrupt && current.pid === info.pid) removeIfPresent(path);
  };

  process.on("exit", release);

  return {
    path,
    info,
    release,
    releaseOnSignals(): void {
      if (released || signalHandlers.length > 0) return;
      const entries: [NodeJS.Signals, number][] = [
        ["SIGINT", 130],
        ["SIGTERM", 143]
      ];
      for (const [signal, code] of entries) {
        const handler = (): void => {
          release();
          process.exit(code);
        };
        signalHandlers.push({ signal, handler });
        process.once(signal, handler);
      }
    }
  };
}
