import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { assertInsideClone, nightBranch, nightDir } from "../config.ts";
import type { Config } from "../config.ts";
import type { Exec, ExecResult } from "../exec.ts";
import { readNightInfo, writeNightInfo, writeTip } from "../journal.ts";
import type { NightInfo } from "../journal.ts";

export class CloneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloneError";
  }
}

export interface CloneOptions {
  cfg: Config;
  exec: Exec;
  env?: Record<string, string | undefined>;
}

export const GIT_TIMEOUT_MS = 60_000;
export const FETCH_TIMEOUT_MS = 120_000;
export const INSTALL_TIMEOUT_MS = 600_000;

const TAIL_LINES = 5;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const KEPT_ENV = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TERM", "PNPM_HOME"];

function stderrTail(result: ExecResult): string {
  const lines = result.stderr.split("\n").filter((line) => line.trim() !== "");
  return lines.slice(-TAIL_LINES).join(" | ");
}

function failed(result: ExecResult): boolean {
  return result.timedOut || result.code !== 0;
}

export async function git(opts: CloneOptions, args: string[], timeoutMs = GIT_TIMEOUT_MS, input?: string): Promise<string> {
  const result = await opts.exec.run("git", args, { cwd: opts.cfg.cloneDir, timeoutMs, input });
  if (failed(result)) throw new CloneError(`git ${args.join(" ")} failed (exit ${result.code}): ${stderrTail(result)}`);
  return result.stdout;
}

export async function assertCloneRoot(opts: CloneOptions): Promise<void> {
  const { cfg } = opts;
  assertInsideClone(cfg, cfg.cloneDir);
  if (!existsSync(join(cfg.cloneDir, ".git"))) throw new CloneError(`not a git clone: ${cfg.cloneDir}`);
  const top = realpathSync((await git(opts, ["rev-parse", "--show-toplevel"])).trim());
  if (top !== realpathSync(cfg.cloneDir)) throw new CloneError(`not the clone root: ${cfg.cloneDir}`);
}

export async function headSha(opts: CloneOptions): Promise<string> {
  return (await git(opts, ["rev-parse", "HEAD"])).trim();
}

export async function currentBranch(opts: CloneOptions): Promise<string> {
  return (await git(opts, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
}

export async function isClean(opts: CloneOptions): Promise<boolean> {
  return (await git(opts, ["--no-optional-locks", "status", "--porcelain"])).trim() === "";
}

// Spool's commands get only this env, so no key or token reaches them.
export function checkEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of KEPT_ENV) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  out.CI = "1";
  out.NEXT_TELEMETRY_DISABLED = "1";
  return out;
}

// The flag is always explicit because CI=1 makes pnpm freeze the lockfile by default.
export async function installDeps(opts: CloneOptions, frozen: boolean): Promise<void> {
  const args = ["install", frozen ? "--frozen-lockfile" : "--no-frozen-lockfile"];
  const result = await opts.exec.run("pnpm", args, {
    cwd: opts.cfg.cloneDir,
    env: checkEnv(opts.env ?? process.env),
    timeoutMs: INSTALL_TIMEOUT_MS
  });
  if (failed(result)) throw new CloneError(`pnpm install failed (exit ${result.code}): ${stderrTail(result)}`);
}

async function resumeNightBranch(opts: CloneOptions, branch: string): Promise<void> {
  const current = await currentBranch(opts);
  if (current !== branch) {
    if (!(await isClean(opts))) throw new CloneError(`clone is on ${current} with uncommitted changes`);
    await git(opts, ["switch", branch]);
  }
  await installDeps(opts, true);
}

async function branchExists(opts: CloneOptions, branch: string): Promise<boolean> {
  const args = ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`];
  const result = await opts.exec.run("git", args, { cwd: opts.cfg.cloneDir });
  return result.code === 0;
}

async function startNightBranch(opts: CloneOptions, night: string, now: () => Date): Promise<NightInfo> {
  const { cfg } = opts;
  const branch = nightBranch(cfg, night);
  if (!(await isClean(opts))) throw new CloneError("clone has uncommitted changes, a person should look");
  if (await branchExists(opts, branch)) {
    throw new CloneError(`branch ${branch} exists but night.json is missing, a person should look`);
  }
  const base = cfg.target.baseBranch;
  await git(opts, ["fetch", "origin", base], FETCH_TIMEOUT_MS);
  await git(opts, ["switch", "--no-track", "-c", branch, `origin/${base}`]);
  const baseSha = await headSha(opts);
  const info = { night, branch, baseSha, startedAt: now().toISOString() };
  const dir = nightDir(cfg, night);
  writeNightInfo(dir, info);
  writeTip(dir, baseSha);
  await installDeps(opts, true);
  return info;
}

export async function prepareNightBranch(opts: CloneOptions, night: string, now: () => Date = () => new Date()): Promise<NightInfo> {
  await assertCloneRoot(opts);
  const info = readNightInfo(nightDir(opts.cfg, night));
  if (info === null) return startNightBranch(opts, night, now);
  await resumeNightBranch(opts, nightBranch(opts.cfg, night));
  return info;
}

export async function resetClone(opts: CloneOptions, night: string, sha: string): Promise<void> {
  if (!SHA_PATTERN.test(sha)) throw new CloneError(`bad sha ${sha}`);
  await assertCloneRoot(opts);
  const branch = nightBranch(opts.cfg, night);
  const current = await currentBranch(opts);
  if (current !== branch) throw new CloneError(`clone is on ${current}, not ${branch}`);
  await git(opts, ["reset", "--hard", sha]);
  await git(opts, ["clean", "-fd"]);
  await installDeps(opts, true);
}

// Whole trailer lines only, so one job id never matches a longer id that starts with it.
export async function findJobCommit(opts: CloneOptions, baseSha: string, id: string): Promise<string | null> {
  const out = await git(opts, ["log", "-z", "--format=%H%n%B", `${baseSha}..HEAD`]);
  const trailer = `Nightshift-Job: ${id}`;
  for (const record of out.split("\0")) {
    const [sha, ...message] = record.trim().split("\n");
    if (sha !== "" && message.some((line) => line.trimEnd() === trailer)) return sha;
  }
  return null;
}
