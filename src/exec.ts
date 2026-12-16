import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { performance } from "node:perf_hooks";

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  input?: string;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
}

export interface Exec {
  run(cmd: string, args: readonly string[], options?: ExecOptions): Promise<ExecResult>;
}

const TIMEOUT_CODE = 124;
const SPAWN_FAILED_CODE = 127;
const SPAWN_ERROR_CODE = 126;
const SIGNAL_BASE_CODE = 128;
const KILL_GRACE_MS = 2_000;

// Runs a child with no shell; the child only ever gets the env it is handed when env is given.
export function createExec(): Exec {
  return {
    run(cmd, args, options = {}) {
      return new Promise<ExecResult>((resolve) => {
        const started = performance.now();
        const env = options.env === undefined ? undefined : definedEnv(options.env);
        const child = spawn(cmd, [...args], { cwd: options.cwd, env });
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let settled = false;
        let killTimer: NodeJS.Timeout | undefined;
        let timeoutTimer: NodeJS.Timeout | undefined;

        const finish = (code: number, extraStderr = "") => {
          if (settled) return;
          settled = true;
          if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
          if (killTimer !== undefined) clearTimeout(killTimer);
          resolve({
            code,
            stdout,
            stderr: stderr + extraStderr,
            ms: Math.round(performance.now() - started),
            timedOut
          });
        };

        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => (stdout += chunk));
        child.stderr.on("data", (chunk: string) => (stderr += chunk));
        child.stdin.on("error", () => {});
        child.stdin.end(options.input ?? "");

        if (options.timeoutMs !== undefined) {
          timeoutTimer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            killTimer = setTimeout(() => {
              if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            }, KILL_GRACE_MS);
          }, options.timeoutMs);
        }

        child.on("error", (error: NodeJS.ErrnoException) => {
          const code = error.code === "ENOENT" ? SPAWN_FAILED_CODE : SPAWN_ERROR_CODE;
          finish(code, error.message);
        });

        child.on("close", (code, signal) => {
          if (timedOut) return finish(TIMEOUT_CODE);
          if (code !== null) return finish(code);
          finish(SIGNAL_BASE_CODE + signalNumber(signal));
        });
      });
    }
  };
}

function definedEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function signalNumber(signal: NodeJS.Signals | null): number {
  if (signal === null) return 0;
  return osConstants.signals[signal];
}
