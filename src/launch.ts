import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertNightId, nightDir, runDir } from "./config.ts";
import type { Config } from "./config.ts";
import { createScrubber } from "./scrub.ts";

export const MIN_HOURS = 0.25;
export const MAX_HOURS = 9;

const NIGHT_PARTS = /^(\d{4})-(\d{2})-(\d{2})(-dry|-demo)?$/;
const SUFFIXES = ["-dry", "-demo"] as const;

// Rebuilds the id from numbers and a fixed suffix, so no raw command line text reaches spawn.
function nightArg(night: string): string {
  const parts = NIGHT_PARTS.exec(assertNightId(night));
  if (parts === null) throw new Error(`night id ${JSON.stringify(night)} is not a date`);
  const pad = (value: string, width: number): string => String(Number(value)).padStart(width, "0");
  const suffix = SUFFIXES.find((item) => item === parts[4]) ?? "";
  return `${pad(parts[1], 4)}-${pad(parts[2], 2)}-${pad(parts[3], 2)}${suffix}`;
}

function hoursArg(hours: number): string {
  if (!(hours >= MIN_HOURS && hours <= MAX_HOURS)) throw new Error(`hours must be from ${MIN_HOURS} to ${MAX_HOURS}, got ${hours}`);
  return String(hours);
}

export interface LaunchOptions {
  cfg: Config;
  night: string;
  hours: number;
  cliPath: string;
  env: Record<string, string | undefined>;
  spawn?: typeof spawn;
  out(text: string): void;
}

// The output file lives outside the state folder because a crash stack trace can hold full paths.
function openOutputFile(cfg: Config, night: string): { path: string; fd: number } {
  const dir = join(cfg.npHome, "logs");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${night}-shift.out`);
  return { path, fd: openSync(path, "a") };
}

export function launchNight(options: LaunchOptions): number {
  const { cfg, cliPath, env } = options;
  const night = nightArg(options.night);
  const args = [cliPath, "night", "--night", night, "--hours", hoursArg(options.hours)];
  const start = options.spawn ?? spawn;
  const output = openOutputFile(cfg, night);
  // A detached child leads its own process group, so one kill of the group stops the shift and Tirion.
  const child = start(process.execPath, args, { detached: true, stdio: ["ignore", output.fd, output.fd], env });
  child.unref();
  closeSync(output.fd);
  const { pid } = child;
  if (pid === undefined) throw new Error("could not start the night shift");
  mkdirSync(nightDir(cfg, night), { recursive: true });
  writeFileSync(join(nightDir(cfg, night), "shift.pid"), String(pid));
  start("caffeinate", ["-i", "-w", String(pid)], { detached: true, stdio: "ignore" }).unref();
  const scrubber = createScrubber({ env });
  options.out(`${scrubber.text(`night porter on duty: pid ${pid} (its process group too)`)}\n`);
  options.out(`${scrubber.text(`run log: ${runDir(cfg, night)}/run.log`)}\n`);
  options.out(`${scrubber.text(`output: ${output.path}`)}\n`);
  return pid;
}
