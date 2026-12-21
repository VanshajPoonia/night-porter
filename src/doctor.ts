import { existsSync } from "node:fs";
import type { Config } from "./config.ts";
import type { Exec, ExecResult } from "./exec.ts";

export type CheckStatus = "ok" | "todo" | "fail";

export interface DoctorCheck {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface DoctorDeps {
  cfg: Config;
  exec: Exec;
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  nodeVersion: string;
  platform: string;
}

const MIN_NODE_MAJOR = 24;
const SONAR_STATUS_URL = "https://sonarcloud.io/api/system/status";
const SONAR_TIMEOUT_MS = 15_000;
const POWER_AC = "'AC Power'";
const POWER_BATTERY = "'Battery Power'";
const LID_PATTERN = /"AppleClamshellState" = (Yes|No)/;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function check(name: string, status: CheckStatus, detail: string): DoctorCheck {
  return { name, status, detail };
}

async function guarded(name: string, run: () => Promise<DoctorCheck> | DoctorCheck): Promise<DoctorCheck> {
  try {
    return await run();
  } catch (error) {
    return check(name, "fail", messageOf(error));
  }
}

function checkNode(nodeVersion: string): DoctorCheck {
  const major = Number(/^v?(\d+)/.exec(nodeVersion)?.[1]);
  if (Number.isInteger(major) && major >= MIN_NODE_MAJOR) return check("node", "ok", nodeVersion);
  return check("node", "fail", `${nodeVersion} is older than v${MIN_NODE_MAJOR}`);
}

async function checkPnpm(exec: Exec): Promise<DoctorCheck> {
  const result = await exec.run("pnpm", ["--version"]);
  if (result.code === 0) return check("pnpm", "ok", result.stdout.trim());
  return check("pnpm", "fail", "cannot run pnpm");
}

async function checkGh(exec: Exec): Promise<DoctorCheck> {
  const result = await exec.run("gh", ["auth", "status"]);
  if (result.code === 0) return check("gh auth", "ok", "logged in");
  return check("gh auth", "fail", "not logged in");
}

async function checkTirion(cfg: Config, exec: Exec): Promise<DoctorCheck> {
  const result = await exec.run(cfg.tirionBin, ["--version"]);
  if (result.code === 0) return check("tirion", "ok", result.stdout.trim());
  return check("tirion", "fail", `cannot run ${cfg.tirionBin}`);
}

// A trimmed line of the form `Details <value>`, or undefined.
function detailOf(candidate: string): string | undefined {
  if (!candidate.startsWith("Details")) return undefined;
  const next = candidate["Details".length];
  if (next === undefined || next.trim() !== "") return undefined;
  const value = candidate.slice("Details".length).trim();
  return value === "" ? undefined : value;
}

async function checkVortex(cfg: Config, exec: Exec): Promise<DoctorCheck> {
  const result = await exec.run(cfg.tirionBin, ["vortex", "status"]);
  if (result.code === 0) return check("vortex", "ok", "connected");
  const lines = `${result.stdout}\n${result.stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const details = lines.map(detailOf).find((value) => value !== undefined);
  const line =
    details ?? lines.find((candidate) => candidate.startsWith("Vortex is")) ?? lines[0] ?? `exit ${result.code}`;
  return check("vortex", "todo", `not connected: ${line}`);
}

function checkKey(cfg: Config, env: Record<string, string | undefined>): DoctorCheck {
  const name = cfg.tirionKeyEnv;
  const value = env[name];
  if (value !== undefined && value !== "") return check("anthropic key", "ok", `${name} is set`);
  return check("anthropic key", "fail", `${name} not in env`);
}

async function checkSonar(fetchImpl: typeof fetch): Promise<DoctorCheck> {
  let response: Response;
  try {
    response = await fetchImpl(SONAR_STATUS_URL, { signal: AbortSignal.timeout(SONAR_TIMEOUT_MS) });
  } catch (error) {
    return check("sonarcloud", "fail", `request failed: ${messageOf(error)}`);
  }
  if (response.status !== 200) return check("sonarcloud", "fail", `HTTP ${response.status}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return check("sonarcloud", "fail", "response is not JSON");
  }
  const status = typeof body === "object" && body !== null ? (body as { status?: unknown }).status : undefined;
  if (status === "UP") return check("sonarcloud", "ok", "SonarCloud UP");
  return check("sonarcloud", "fail", `status ${typeof status === "string" ? status : "unknown"}`);
}

async function checkPower(exec: Exec, platform: string): Promise<DoctorCheck> {
  if (platform !== "darwin") return check("power", "todo", "not macOS, check power by hand");
  const result = await exec.run("pmset", ["-g", "ps"]);
  if (result.code !== 0) return check("power", "fail", "cannot read power state");
  if (result.stdout.includes(POWER_AC)) return check("power", "ok", "on AC power");
  if (result.stdout.includes(POWER_BATTERY)) return check("power", "fail", "on battery, plug in the charger");
  return check("power", "fail", "power source unknown");
}

async function checkLid(exec: Exec, platform: string): Promise<DoctorCheck> {
  if (platform !== "darwin") return check("lid", "todo", "not macOS, check the lid by hand");
  const result = await exec.run("ioreg", ["-r", "-k", "AppleClamshellState", "-d", "1"]);
  if (result.code !== 0) return check("lid", "fail", "cannot read lid state");
  const state = LID_PATTERN.exec(result.stdout)?.[1];
  if (state === "No") return check("lid", "ok", "lid open");
  if (state === "Yes") return check("lid", "fail", "lid closed, open it");
  return check("lid", "todo", "no lid found");
}

function gitFailure(result: ExecResult): boolean {
  return result.code !== 0;
}

async function checkClone(cfg: Config, exec: Exec): Promise<DoctorCheck> {
  const dir = cfg.cloneDir;
  if (!existsSync(dir)) return check("clone", "fail", "missing");
  const status = await exec.run("git", ["--no-optional-locks", "-C", dir, "status", "--porcelain"]);
  if (gitFailure(status)) return check("clone", "fail", "git status failed");
  if (status.stdout.trim() !== "") return check("clone", "fail", "has uncommitted changes");
  const branch = await exec.run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"]);
  const sha = await exec.run("git", ["-C", dir, "rev-parse", "--short", "HEAD"]);
  if (gitFailure(branch) || gitFailure(sha)) return check("clone", "fail", "git rev-parse failed");
  return check("clone", "ok", `${branch.stdout.trim()} at ${sha.stdout.trim()}, clean`);
}

export async function runDoctor(deps: DoctorDeps): Promise<DoctorCheck[]> {
  const { cfg, exec, env } = deps;
  return [
    await guarded("node", () => checkNode(deps.nodeVersion)),
    await guarded("pnpm", () => checkPnpm(exec)),
    await guarded("gh auth", () => checkGh(exec)),
    await guarded("tirion", () => checkTirion(cfg, exec)),
    await guarded("vortex", () => checkVortex(cfg, exec)),
    await guarded("anthropic key", () => checkKey(cfg, env)),
    await guarded("sonarcloud", () => checkSonar(deps.fetch)),
    await guarded("clone", () => checkClone(cfg, exec)),
    await guarded("power", () => checkPower(exec, deps.platform)),
    await guarded("lid", () => checkLid(exec, deps.platform))
  ];
}

export function formatDoctor(checks: DoctorCheck[]): string {
  const lines = checks.map((item) => `${item.status.padEnd(4)}  ${item.name}: ${item.detail}`);
  const count = (status: CheckStatus): number => checks.filter((item) => item.status === status).length;
  lines.push(`doctor: ${count("ok")} ok, ${count("todo")} todo, ${count("fail")} fail`);
  return `${lines.join("\n")}\n`;
}

export function doctorExitCode(checks: DoctorCheck[]): number {
  return checks.some((item) => item.status === "fail") ? 1 : 0;
}
