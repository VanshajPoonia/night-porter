import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "../exec.ts";

export interface OutdatedEntry {
  name: string;
  current: string;
  latest: string;
  dependencyType: string;
}

export interface DepBump {
  name: string;
  from: string;
  to: string;
  specifier: string;
  style: "exact" | "caret" | "tilde";
  dependencyType: string;
  group: string | null;
}

export type HeldReason = "major" | "zero-minor" | "prerelease" | "group" | "specifier" | "not-in-package-json";

export interface HeldDep {
  name: string;
  from: string;
  to: string;
  reason: HeldReason;
  detail: string;
}

export interface DepsObservation {
  safe: DepBump[];
  held: HeldDep[];
}

export interface PackageJsonDeps {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export const GROUPS: Record<string, readonly string[]> = {
  next: ["next", "eslint-config-next"],
  react: ["react", "react-dom", "@types/react"],
  three: ["three", "@types/three"]
};

const DEFAULT_TIMEOUT_MS = 120_000;
const TAIL_CHARS = 300;
const NOT_VALID = "pnpm outdated output is not valid";
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const CARET_SPECIFIER = /^\^\d+(?:\.\d+){0,2}$/;
const TILDE_SPECIFIER = /^~\d+\.\d+\.\d+$/;
const EXACT_SPECIFIER = /^\d+\.\d+\.\d+$/;

interface Version {
  major: number;
  minor: number;
  patch: number;
  prerelease: boolean;
}

export function parseOutdated(text: string): OutdatedEntry[] {
  if (text.trim() === "") return [];
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith("{"));
  const json = start === -1 ? text : lines.slice(start).join("\n");
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new Error(`${NOT_VALID} JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${NOT_VALID}: expected a JSON object keyed by package name`);
  }
  const entries: OutdatedEntry[] = [];
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== "object" || value === null) continue;
    const record = value as Record<string, unknown>;
    if (typeof record.current !== "string" || typeof record.latest !== "string") continue;
    const dependencyType = typeof record.dependencyType === "string" ? record.dependencyType : "";
    entries.push({ name, current: record.current, latest: record.latest, dependencyType });
  }
  return entries;
}

function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text);
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] !== undefined
  };
}

function isNewer(latest: Version, current: Version): boolean {
  if (latest.major !== current.major) return latest.major > current.major;
  if (latest.minor !== current.minor) return latest.minor > current.minor;
  return latest.patch > current.patch;
}

function specifierStyle(specifier: string): DepBump["style"] | null {
  if (CARET_SPECIFIER.test(specifier)) return "caret";
  if (TILDE_SPECIFIER.test(specifier)) return "tilde";
  if (EXACT_SPECIFIER.test(specifier)) return "exact";
  return null;
}

function groupOf(name: string): string | null {
  for (const [group, members] of Object.entries(GROUPS)) {
    if (members.includes(name)) return group;
  }
  return null;
}

function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function held(entry: OutdatedEntry, reason: HeldReason, detail: string): HeldDep {
  return { name: entry.name, from: entry.current, to: entry.latest, reason, detail };
}

type Verdict = { kind: "skip" } | { kind: "safe"; bump: DepBump } | { kind: "held"; dep: HeldDep };

function judge(entry: OutdatedEntry, pkg: PackageJsonDeps): Verdict {
  const specifier = pkg.dependencies?.[entry.name] ?? pkg.devDependencies?.[entry.name];
  if (specifier === undefined) {
    return { kind: "held", dep: held(entry, "not-in-package-json", `${entry.name} is not in package.json`) };
  }
  const style = specifierStyle(specifier);
  if (style === null) {
    return { kind: "held", dep: held(entry, "specifier", `unsupported specifier ${specifier}`) };
  }
  const current = parseVersion(entry.current);
  const latest = parseVersion(entry.latest);
  if (current === null || latest === null) {
    return { kind: "held", dep: held(entry, "specifier", `version ${entry.current} to ${entry.latest} is not major.minor.patch`) };
  }
  if (latest.prerelease) {
    return { kind: "held", dep: held(entry, "prerelease", `latest ${entry.latest} is a prerelease`) };
  }
  if (current.prerelease) {
    return { kind: "held", dep: held(entry, "prerelease", `current ${entry.current} is a prerelease, ${entry.latest} is out`) };
  }
  if (!isNewer(latest, current)) return { kind: "skip" };
  if (latest.major !== current.major) {
    return { kind: "held", dep: held(entry, "major", `major ${current.major} to ${latest.major}`) };
  }
  if (current.major === 0 && latest.minor !== current.minor) {
    return { kind: "held", dep: held(entry, "zero-minor", `0.x minor bump ${entry.current} to ${entry.latest}`) };
  }
  if (current.major === 0 && current.minor === 0) {
    return { kind: "held", dep: held(entry, "zero-minor", `0.0.x bump ${entry.current} to ${entry.latest}`) };
  }
  const specifierValue = style === "exact" ? latestCore(latest) : style === "caret" ? `^${latestCore(latest)}` : `~${latestCore(latest)}`;
  return {
    kind: "safe",
    bump: {
      name: entry.name,
      from: entry.current,
      to: entry.latest,
      specifier: specifierValue,
      style,
      dependencyType: entry.dependencyType,
      group: groupOf(entry.name)
    }
  };
}

function latestCore(version: Version): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

export function planDeps(entries: OutdatedEntry[], pkg: PackageJsonDeps): DepsObservation {
  const safe: DepBump[] = [];
  const heldDeps: HeldDep[] = [];
  for (const entry of entries) {
    const verdict = judge(entry, pkg);
    if (verdict.kind === "safe") safe.push(verdict.bump);
    else if (verdict.kind === "held") heldDeps.push(verdict.dep);
  }

  const heldByGroup = new Map<string, string[]>();
  for (const dep of heldDeps) {
    const group = groupOf(dep.name);
    if (group === null) continue;
    heldByGroup.set(group, [...(heldByGroup.get(group) ?? []), dep.name]);
  }

  const remaining: DepBump[] = [];
  for (const bump of safe) {
    const blockers = bump.group === null ? undefined : heldByGroup.get(bump.group);
    if (blockers === undefined || blockers.length === 0) {
      remaining.push(bump);
      continue;
    }
    const blocker = [...blockers].sort(compare)[0];
    heldDeps.push({
      name: bump.name,
      from: bump.from,
      to: bump.to,
      reason: "group",
      detail: `held with group member ${blocker}`
    });
  }

  remaining.sort((a, b) => compare(a.group ?? a.name, b.group ?? b.name) || compare(a.name, b.name));
  heldDeps.sort((a, b) => compare(a.name, b.name));
  return { safe: remaining, held: heldDeps };
}

export async function observeDeps(
  exec: Exec,
  options: { cloneDir: string; timeoutMs?: number }
): Promise<DepsObservation> {
  const result = await exec.run("pnpm", ["outdated", "--json"], {
    cwd: options.cloneDir,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  });
  if (result.timedOut || (result.code !== 0 && result.code !== 1)) {
    const reason = result.timedOut ? "timed out" : "failed";
    throw new Error(`pnpm outdated ${reason} with code ${result.code}: ${result.stderr.slice(-TAIL_CHARS)}`);
  }
  const pkg = JSON.parse(readFileSync(join(options.cloneDir, "package.json"), "utf8")) as PackageJsonDeps;
  return planDeps(parseOutdated(result.stdout), pkg);
}
