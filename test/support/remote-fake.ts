import type { Exec, ExecResult } from "../../src/exec.ts";
import type { ExecCall } from "./fake-exec.ts";

export interface RemoteFake {
  exec: Exec;
  calls: ExecCall[];
  push: Partial<ExecResult>[];
  lsRemote: Partial<ExecResult>[];
  gh: Partial<ExecResult>[];
  origin: string;
}

function isRemote(cmd: string, args: readonly string[]): boolean {
  return cmd === "gh" || (cmd === "git" && (args.includes("push") || args.includes("ls-remote") || isOriginUrl(args)));
}

function isOriginUrl(args: readonly string[]): boolean {
  return args.join(" ") === "remote get-url origin";
}

// Push, ls-remote, origin url and gh never leave the machine: each answers from its own queue, the rest goes to base.
export function createRemoteFake(base: Exec): RemoteFake {
  const fake: RemoteFake = { calls: [], push: [], lsRemote: [], gh: [], origin: "https://github.com/VanshajPoonia/spool.git", exec: base };
  const queueFor = (cmd: string, args: readonly string[]): Partial<ExecResult>[] => {
    if (cmd === "gh") return fake.gh;
    return args.includes("push") ? fake.push : fake.lsRemote;
  };
  fake.exec = {
    async run(cmd, args, options) {
      fake.calls.push({ cmd, args, options });
      if (!isRemote(cmd, args)) return base.run(cmd, args, options);
      if (cmd === "git" && isOriginUrl(args)) return { code: 0, stdout: `${fake.origin}\n`, stderr: "", ms: 0, timedOut: false };
      const queue = queueFor(cmd, args);
      const answer = queue.shift();
      if (answer === undefined && cmd === "gh") throw new Error(`fake gh has no answer for ${args.join(" ")}`);
      return { code: 0, stdout: "", stderr: "", ms: 0, timedOut: false, ...answer };
    }
  };
  return fake;
}
