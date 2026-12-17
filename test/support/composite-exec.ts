import { createExec } from "../../src/exec.ts";
import type { Exec } from "../../src/exec.ts";
import type { ExecCall, FakeExec } from "./fake-exec.ts";

export interface CompositeExec {
  exec: Exec;
  calls: ExecCall[];
}

// Local git runs for real; push and ls-remote never do.
export function realGit(cmd: string, args: readonly string[]): boolean {
  return cmd === "git" && !args.includes("push") && !args.includes("ls-remote");
}

// Calls that useReal accepts run for real and every other call goes to the fake.
export function createCompositeExec(fake: FakeExec, useReal: (cmd: string, args: readonly string[]) => boolean = realGit): CompositeExec {
  const real = createExec();
  const calls: ExecCall[] = [];
  const exec: Exec = {
    run(cmd, args, options) {
      calls.push({ cmd, args, options });
      return (useReal(cmd, args) ? real : fake.exec).run(cmd, args, options);
    }
  };
  return { exec, calls };
}
