import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nightDir, runDir } from "./config.ts";
import type { Config } from "./config.ts";
import { createScrubber } from "./scrub.ts";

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
  const { cfg, night, hours, cliPath, env } = options;
  const start = options.spawn ?? spawn;
  const output = openOutputFile(cfg, night);
  const args = [cliPath, "night", "--night", night, "--hours", String(hours)];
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
