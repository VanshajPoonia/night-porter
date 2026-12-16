import type { Exec, ExecOptions, ExecResult } from "../../src/exec.ts";

export interface ExecCall {
  cmd: string;
  args: readonly string[];
  options: ExecOptions | undefined;
}

export interface ScriptEntry {
  match: (cmd: string, args: readonly string[]) => boolean;
  result: Partial<ExecResult>;
}

export interface FakeExec {
  exec: Exec;
  calls: ExecCall[];
}

// The first matching script entry answers; an unmatched command throws so a test notices it.
export function createFakeExec(script: ScriptEntry[]): FakeExec {
  const calls: ExecCall[] = [];
  const exec: Exec = {
    async run(cmd, args, options) {
      calls.push({ cmd, args, options });
      const entry = script.find((candidate) => candidate.match(cmd, args));
      if (entry === undefined) throw new Error(`fake exec has no entry for command ${cmd}`);
      return {
        code: 0,
        stdout: "",
        stderr: "",
        ms: 0,
        timedOut: false,
        ...entry.result
      };
    }
  };
  return { exec, calls };
}
