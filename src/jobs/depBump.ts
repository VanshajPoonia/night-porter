import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DepBump } from "../observe/deps.ts";

const SECTIONS = ["dependencies", "devDependencies"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function specifierIn(pkg: Record<string, unknown>, section: string, name: string): string | undefined {
  const deps = pkg[section];
  const found = isRecord(deps) ? deps[name] : undefined;
  return typeof found === "string" ? found : undefined;
}

// The named section first, then the other one that holds the package.
function currentSpecifier(pkg: Record<string, unknown>, bump: DepBump): string | undefined {
  for (const section of [bump.dependencyType, ...SECTIONS]) {
    const found = specifierIn(pkg, section, bump.name);
    if (found !== undefined) return found;
  }
  return undefined;
}

function editOnce(text: string, name: string, search: string, replacement: string): string {
  const at = text.indexOf(search);
  if (at < 0 || text.indexOf(search, at + 1) >= 0) throw new Error(`cannot edit package.json for ${name}`);
  return `${text.slice(0, at)}${replacement}${text.slice(at + search.length)}`;
}

// Edits the specifier text in place, so the formatting and key order of package.json stay the same.
export function applyBumps(cloneDir: string, bumps: readonly DepBump[]): string[] {
  const path = join(cloneDir, "package.json");
  let text = readFileSync(path, "utf8");
  const parsed: unknown = JSON.parse(text);
  const pkg = isRecord(parsed) ? parsed : {};
  const edited: string[] = [];
  for (const bump of bumps) {
    const old = currentSpecifier(pkg, bump);
    if (old === bump.specifier) continue;
    if (old === undefined) throw new Error(`cannot edit package.json for ${bump.name}`);
    const name = JSON.stringify(bump.name);
    text = editOnce(text, bump.name, `${name}: ${JSON.stringify(old)}`, `${name}: ${JSON.stringify(bump.specifier)}`);
    edited.push(bump.name);
  }
  writeFileSync(path, text);
  return edited;
}
