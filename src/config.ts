import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type TargetConfig = {
  repo: string;
  baseBranch: string;
  branchPrefix: string;
  sonarProjectKey: string;
  commitIdentity: { name: string; email: string } | null;
  docsDrift: { ignoreRoutes: string[] };
  checks: { lint: string[]; typecheck: string[]; test: string[]; build: string[] };
  limits: {
    maxFiles: number;
    maxChangedLines: number;
    forbiddenPaths: string[];
    tirionTimeoutSec: number;
    tirionCapUsd: number;
    nightCapUsd: number;
    maxPushesPerNight: number;
    tickMinutes: number;
  };
};

export type Config = {
  target: TargetConfig;
  npHome: string;
  cloneDir: string;
  stateDir: string;
  runsDir: string;
  tirionBin: string;
  tirionSettingsPath: string;
  tirionKeyEnv: string;
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const NIGHT_ID = /^\d{4}-\d{2}-\d{2}(-dry|-demo)?$/;
const defaultTargetPath = fileURLToPath(new URL("../config/target.json", import.meta.url));

export function loadConfig(options: { env?: Record<string, string | undefined>; targetPath?: string } = {}): Config {
  const env = options.env ?? process.env;
  const targetPath = resolve(options.targetPath ?? defaultTargetPath);
  const target = parseTarget(readJson(targetPath));
  const npHome = env.NP_HOME ? resolve(env.NP_HOME) : join(homedir(), "nightshift-work");
  return {
    target,
    npHome,
    cloneDir: join(npHome, "spool"),
    stateDir: join(npHome, "state"),
    runsDir: env.NP_RUNS_DIR ? resolve(env.NP_RUNS_DIR) : resolve(dirname(targetPath), "..", "runs"),
    tirionBin: env.NP_TIRION_BIN || join(homedir(), ".local", "bin", "tirion"),
    tirionSettingsPath: resolve(dirname(targetPath), "tirion-night.toml"),
    tirionKeyEnv: "NP_ANTHROPIC_API_KEY"
  };
}

export function assertNightId(night: string): string {
  if (!NIGHT_ID.test(night)) {
    throw new ConfigError(`night id must look like 2026-12-18 with an optional -dry or -demo suffix, got ${JSON.stringify(night)}`);
  }
  return night;
}

export function nightDir(cfg: Config, night: string): string {
  return join(cfg.stateDir, assertNightId(night));
}

export function runDir(cfg: Config, night: string): string {
  return join(cfg.runsDir, assertNightId(night));
}

export function nightBranch(cfg: Config, night: string): string {
  return `${cfg.target.branchPrefix}${assertNightId(night)}`;
}

export function isDryNight(night: string): boolean {
  return assertNightId(night).endsWith("-dry");
}

// One lock per machine: it guards the clone, which every night shares.
export function shiftLockPath(cfg: Config): string {
  return join(cfg.npHome, "shift.lock");
}

export function assertInsideClone(cfg: Config, path: string): string {
  const resolved = resolve(path);
  const rel = relative(resolve(cfg.cloneDir), resolved);
  const inside = rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  if (!inside) throw new ConfigError(`${resolved} is outside the clone ${cfg.cloneDir}`);
  return resolved;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`cannot read target config ${path}: ${reason}`);
  }
}

function parseTarget(raw: unknown): TargetConfig {
  const root = asRecord(raw, "target config");
  const repo = readString(root, "repo", "");
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new ConfigError("repo must be owner/name");
  const branchPrefix = readString(root, "branchPrefix", "");
  if (!branchPrefix.endsWith("/")) throw new ConfigError("branchPrefix must end in /");
  const checks = asRecord(root.checks, "checks");
  const limits = asRecord(root.limits, "limits");
  const docsDrift: Record<string, unknown> = root.docsDrift === undefined ? { ignoreRoutes: [] } : asRecord(root.docsDrift, "docsDrift");
  const ignoreRoutes = readStringList(docsDrift, "ignoreRoutes", "docsDrift");
  if (!ignoreRoutes.every((route) => route.startsWith("/"))) throw new ConfigError("docsDrift.ignoreRoutes entries must start with /");
  return {
    repo,
    baseBranch: readString(root, "baseBranch", ""),
    branchPrefix,
    sonarProjectKey: readString(root, "sonarProjectKey", ""),
    commitIdentity: parseCommitIdentity(root.commitIdentity),
    docsDrift: { ignoreRoutes },
    checks: {
      lint: readCommand(checks, "lint", "checks"),
      typecheck: readCommand(checks, "typecheck", "checks"),
      test: readCommand(checks, "test", "checks"),
      build: readCommand(checks, "build", "checks")
    },
    limits: {
      maxFiles: readPositiveInteger(limits, "maxFiles", "limits"),
      maxChangedLines: readPositiveInteger(limits, "maxChangedLines", "limits"),
      forbiddenPaths: readStringList(limits, "forbiddenPaths", "limits"),
      tirionTimeoutSec: readPositiveInteger(limits, "tirionTimeoutSec", "limits"),
      tirionCapUsd: readPositiveNumber(limits, "tirionCapUsd", "limits"),
      nightCapUsd: readPositiveNumber(limits, "nightCapUsd", "limits"),
      maxPushesPerNight: readPositiveInteger(limits, "maxPushesPerNight", "limits"),
      tickMinutes: readPositiveInteger(limits, "tickMinutes", "limits")
    }
  };
}

function parseCommitIdentity(value: unknown): { name: string; email: string } | null {
  if (value === undefined) return null;
  const identity = asRecord(value, "commitIdentity");
  if (typeof identity.name === "string" && identity.name.trim() === "") throw new ConfigError("commitIdentity.name must not be empty");
  const name = readString(identity, "name", "commitIdentity");
  const email = readString(identity, "email", "commitIdentity");
  if (!email.includes("@")) throw new ConfigError("commitIdentity.email must contain @");
  return { name, email };
}

function fieldName(prefix: string, key: string): string {
  return prefix === "" ? key : `${prefix}.${key}`;
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function readString(parent: Record<string, unknown>, key: string, prefix: string): string {
  const value = parent[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(`${fieldName(prefix, key)} must be a non-empty string`);
  }
  return value;
}

function readStringList(parent: Record<string, unknown>, key: string, prefix: string): string[] {
  const value = parent[key];
  if (!Array.isArray(value) || !value.every(isString)) {
    throw new ConfigError(`${fieldName(prefix, key)} must be an array of strings`);
  }
  return [...value];
}

function readCommand(parent: Record<string, unknown>, key: string, prefix: string): string[] {
  const value = readStringList(parent, key, prefix);
  if (value.length === 0) throw new ConfigError(`${fieldName(prefix, key)} must not be empty`);
  return value;
}

function readPositiveInteger(parent: Record<string, unknown>, key: string, prefix: string): number {
  const value = parent[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`${fieldName(prefix, key)} must be a positive integer`);
  }
  return value;
}

function readPositiveNumber(parent: Record<string, unknown>, key: string, prefix: string): number {
  const value = parent[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new ConfigError(`${fieldName(prefix, key)} must be a positive number`);
  }
  return value;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}
