import { parseArgs } from "node:util";
import { doctorExitCode, formatDoctor, runDoctor } from "./doctor.ts";
import { assertNightId, loadConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { createExec } from "./exec.ts";
import type { Exec } from "./exec.ts";
import { LOCK_HELD_EXIT_CODE, LockHeldError } from "./lock.ts";
import type { Observers } from "./observe/index.ts";
import { runDryRound } from "./round.ts";
import { createScrubber } from "./scrub.ts";

export { runDryRound } from "./round.ts";

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
}

export interface CliDeps {
  cfg?: Config;
  exec?: Exec;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  nodeVersion?: string;
  observers?: Partial<Observers>;
  flakyRuns?: number;
  now?: () => Date;
}

const USAGE = `usage: node src/cli.ts <command> [options]

commands:
  doctor                                   check the tools, keys and the clone
  round --night <id> --dry-run [--round <n>] [--json]
                                           observe and print, publish nothing
                                           exit 3 when a shift already holds the lock
  shift, report, status, launch, verify-log   not built yet
`;

const USAGE_EXIT_CODE = 2;
const NOT_BUILT = ["shift", "report", "status", "launch", "verify-log"];

class UsageError extends Error {}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseRoundFlag(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new UsageError(`--round must be a positive integer, got ${JSON.stringify(value)}`);
  return Number(value);
}

async function roundCommand(args: string[], io: CliIo, deps: CliDeps, cfg: Config, env: Record<string, string | undefined>): Promise<number> {
  let values: { night?: string; "dry-run"?: boolean; round?: string; json?: boolean };
  try {
    values = parseArgs({
      args,
      options: {
        night: { type: "string" },
        "dry-run": { type: "boolean" },
        round: { type: "string" },
        json: { type: "boolean" }
      },
      allowPositionals: false,
      strict: true
    }).values;
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
  if (values["dry-run"] !== true) {
    io.err("round: only --dry-run is built so far\n");
    return USAGE_EXIT_CODE;
  }
  if (values.night === undefined) throw new UsageError("round needs --night <id>");
  try {
    assertNightId(values.night);
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
  const round = parseRoundFlag(values.round);
  await runDryRound({
    cfg,
    night: values.night,
    round,
    json: values.json === true,
    exec: deps.exec ?? createExec(),
    env,
    fetch: deps.fetch,
    flakyRuns: deps.flakyRuns ?? 3,
    observers: deps.observers,
    now: deps.now,
    out: io.out
  });
  return 0;
}

export async function main(argv: string[], io: CliIo, deps: CliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const scrubber = createScrubber({ env });
  try {
    const [command, ...rest] = argv;
    if (command === undefined) {
      io.out(USAGE);
      return USAGE_EXIT_CODE;
    }
    if (command === "--help" || command === "-h") {
      io.out(USAGE);
      return 0;
    }
    if (NOT_BUILT.includes(command)) {
      io.err(`${command}: not built yet\n`);
      return USAGE_EXIT_CODE;
    }
    if (command !== "doctor" && command !== "round") {
      io.err(`unknown command ${command}\n${USAGE}`);
      return USAGE_EXIT_CODE;
    }
    const cfg = deps.cfg ?? loadConfig();
    if (command === "doctor") {
      const checks = await runDoctor({
        cfg,
        exec: deps.exec ?? createExec(),
        env,
        fetch: deps.fetch ?? fetch,
        nodeVersion: deps.nodeVersion ?? process.version
      });
      io.out(scrubber.text(formatDoctor(checks)));
      return doctorExitCode(checks);
    }
    return await roundCommand(rest, io, deps, cfg, env);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${scrubber.text(error.message)}\n`);
      return USAGE_EXIT_CODE;
    }
    if (error instanceof LockHeldError) {
      io.err(`${scrubber.text(error.message)}\n`);
      return LOCK_HELD_EXIT_CODE;
    }
    io.err(`error: ${scrubber.text(messageOf(error))}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text)
  });
}
