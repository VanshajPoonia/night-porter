import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { assertInsideClone, nightBranch, nightDir } from "../config.ts";
import type { Config } from "../config.ts";
import type { Exec, ExecResult } from "../exec.ts";
import { readNightInfo, readTip, writeNightInfo, writeTip } from "../journal.ts";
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

export interface NumstatEntry {
  path: string;
  added: number;
  deleted: number;
  binary: boolean;
}

export const JOB_ID = /^[a-z][a-z-]*\/[A-Za-z0-9@._+\/-]{1,180}$/;

const TAIL_LINES = 5;
const SUBJECT_MAX = 72;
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

async function resumeNightBranch(opts: CloneOptions, night: string, tip: string): Promise<void> {
  const branch = nightBranch(opts.cfg, night);
  const current = await currentBranch(opts);
  if (current !== branch) {
    if (!(await isClean(opts))) throw new CloneError(`clone is on ${current} with uncommitted changes`);
    await git(opts, ["switch", branch]);
  }
  // A killed job leaves half edited files, so a frozen install would fail on them.
  if (!(await isClean(opts))) return resetClone(opts, night, tip);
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
  await resumeNightBranch(opts, night, readTip(nightDir(opts.cfg, night)) ?? info.baseSha);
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

function parseNumstatPiece(piece: string): NumstatEntry {
  const first = piece.indexOf("\t");
  const second = piece.indexOf("\t", first + 1);
  const added = piece.slice(0, first);
  const deleted = piece.slice(first + 1, second);
  const path = piece.slice(second + 1);
  if (first < 0 || second < 0) throw new CloneError(`bad numstat entry ${JSON.stringify(piece)}`);
  if (added === "-" && deleted === "-") return { path, added: 0, deleted: 0, binary: true };
  return { path, added: Number(added), deleted: Number(deleted), binary: false };
}

// Parses `git diff --numstat -z` output, one `<added>\t<deleted>\t<path>\0` entry each.
export function parseNumstatZ(text: string): NumstatEntry[] {
  return text.split("\0").filter((piece) => piece !== "").map(parseNumstatPiece);
}

export async function stageAll(opts: CloneOptions): Promise<NumstatEntry[]> {
  await assertCloneRoot(opts);
  await git(opts, ["add", "-A"]);
  return parseNumstatZ(await git(opts, ["diff", "--cached", "--numstat", "--no-renames", "-z", "HEAD"]));
}

export function commitMessage(input: { title: string; id: string; lines: string[] }): string {
  const { title, id, lines } = input;
  if (!JOB_ID.test(id)) throw new CloneError(`bad job id ${JSON.stringify(id)}`);
  const subject = title.replace(/\s+/g, " ").trim().slice(0, SUBJECT_MAX);
  const body = lines.map((line) => `${line.replace(/\r?\n|\r/g, " ")}\n`).join("");
  return `${subject}\n\n${body === "" ? "" : `${body}\n`}Nightshift-Job: ${id}\n`;
}

// Commits are never signed, because a signing key may need a passphrase at night.
export async function commitStaged(
  opts: CloneOptions,
  message: string,
  identity?: { name: string; email: string }
): Promise<string> {
  await assertCloneRoot(opts);
  const identityArgs = identity ? ["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`] : [];
  const args = ["-c", "commit.gpgsign=false", ...identityArgs, "commit", "--no-verify", "-F", "-"];
  await git(opts, args, GIT_TIMEOUT_MS, message);
  return headSha(opts);
}

async function cherryPick(opts: CloneOptions, sha: string): Promise<boolean> {
  const args = ["-c", "commit.gpgsign=false", "cherry-pick", sha];
  const result = await opts.exec.run("git", args, { cwd: opts.cfg.cloneDir, timeoutMs: GIT_TIMEOUT_MS });
  if (!failed(result)) return true;
  await opts.exec.run("git", ["cherry-pick", "--abort"], { cwd: opts.cfg.cloneDir, timeoutMs: GIT_TIMEOUT_MS });
  return false;
}

// Rebuilds the night branch from baseTip with only the kept commits, in order.
export async function rebuildBranch(
  opts: CloneOptions,
  night: string,
  baseTip: string,
  keepShas: string[]
): Promise<{ tip: string; kept: string[]; conflicted: string[] }> {
  await resetClone(opts, night, baseTip);
  const kept: string[] = [];
  const conflicted: string[] = [];
  for (const sha of keepShas) {
    if (await cherryPick(opts, sha)) kept.push(await headSha(opts));
    else conflicted.push(sha);
  }
  await installDeps(opts, true);
  return { tip: await headSha(opts), kept, conflicted };
}
