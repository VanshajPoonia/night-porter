import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { compareText } from "./sort.ts";

export const PACKAGE_MANAGER_BUILTINS: Set<string> = new Set([
  "install",
  "i",
  "add",
  "remove",
  "rm",
  "update",
  "up",
  "upgrade",
  "exec",
  "dlx",
  "create",
  "init",
  "ci",
  "link",
  "unlink",
  "outdated",
  "audit",
  "store",
  "rebuild",
  "prune",
  "dedupe",
  "fetch",
  "import",
  "licenses",
  "list",
  "ls",
  "why",
  "publish",
  "pack",
  "env",
  "setup",
  "self-update",
]);

export interface DocsDrift {
  routesInSource: string[];
  routesInReadme: string[];
  missingFromReadme: string[];
  notInSource: string[];
  commandsInReadme: string[];
  unknownCommands: string[];
  undocumentedScripts: string[];
  ignoredRoutes: string[];
  routeFiles: Record<string, string>;
}

const PAGE_FILE = /^page\.(tsx|ts|jsx|js)$/;
const COMMAND_PREFIXES = ["pnpm ", "npm run ", "npm test", "yarn ", "npx "];

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort(compareText);
}

export function routesFromPagePaths(paths: string[]): string[] {
  const routes: string[] = [];
  for (const raw of paths) {
    let path = raw.replaceAll("\\", "/");
    while (path.startsWith("./")) path = path.slice(2);
    if (path.startsWith("src/app/")) path = path.slice("src/app/".length);
    else if (path.startsWith("app/")) path = path.slice("app/".length);
    const segments = path.split("/").filter((segment) => segment !== "");
    const file = segments.pop();
    if (file === undefined || !PAGE_FILE.test(file)) continue;
    const kept = segments.filter((segment) => !/^\(.*\)$/.test(segment) && !segment.startsWith("@"));
    routes.push("/" + kept.join("/"));
  }
  return sortedUnique(routes);
}

function tableCells(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|")) body = body.slice(0, -1);
  return body.split("|").map((cell) => cell.trim());
}

function cleanCell(cell: string): string {
  return cell.replaceAll("`", "").trim();
}

function isTableLine(line: string): boolean {
  return line.trim().startsWith("|");
}

export function readmeRoutes(readme: string): string[] {
  const lines = readme.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!isTableLine(line)) continue;
    if (i > 0 && isTableLine(lines[i - 1] ?? "")) continue;
    if (cleanCell(tableCells(line)[0] ?? "").toLowerCase() === "route") {
      start = i;
      break;
    }
  }
  if (start < 0) return [];
  const routes: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!isTableLine(line)) break;
    let cell = cleanCell(tableCells(line)[0] ?? "");
    if (!cell.startsWith("/")) continue;
    const cut = cell.search(/[?#]/);
    if (cut >= 0) cell = cell.slice(0, cut);
    if (cell.length > 1 && cell.endsWith("/")) cell = cell.slice(0, -1);
    if (cell === "") cell = "/";
    routes.push(cell);
  }
  return sortedUnique(routes);
}

function parseHeading(line: string): { level: number; text: string } | null {
  let level = 0;
  while (line[level] === "#") level += 1;
  if (level < 1 || level > 6) return null;
  const next = line[level];
  if (next === undefined || next.trim() !== "") return null;
  let text = line.slice(level).trim();
  while (text.endsWith("#")) text = text.slice(0, -1);
  return { level, text: text.trim() };
}

export function readmeCommands(readme: string): string[] {
  const lines = readme.split(/\r?\n/);
  let level = 0;
  let inFence = false;
  let fenceMarker = "";
  let inSection = false;
  const commands: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const fence = /^(```+|~~~+)/.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? "";
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) {
        inFence = false;
      }
      continue;
    }
    if (inFence) {
      if (!inSection) continue;
      const commentAt = line.search(/\s#/);
      const command = (commentAt >= 0 ? line.slice(0, commentAt) : line).trim();
      if (COMMAND_PREFIXES.some((prefix) => command.startsWith(prefix))) commands.push(command);
      continue;
    }
    const heading = parseHeading(line);
    if (heading === null) continue;
    if (inSection) {
      if (heading.level <= level) break;
    } else if (heading.text.toLowerCase() === "run it") {
      inSection = true;
      level = heading.level;
    }
  }
  return [...new Set(commands)];
}

export function scriptNameOf(command: string): string | null {
  const words = command.trim().split(/\s+/).filter((word) => word !== "");
  const tool = words[0];
  const rest = words.slice(1);
  if (tool === "npm") {
    if (rest[0] === "test") return "test";
    if (rest[0] !== "run") return null;
    return rest.slice(1).find((word) => !word.startsWith("-")) ?? null;
  }
  if (tool === "pnpm" || tool === "yarn") {
    const first = rest.find((word) => !word.startsWith("-"));
    if (first === undefined) return null;
    if (first !== "run") return first;
    const afterRun = rest.slice(rest.indexOf(first) + 1);
    return afterRun.find((word) => !word.startsWith("-")) ?? null;
  }
  return null;
}

function collectPages(root: string, relative: string, found: string[]): void {
  const entries = readdirSync(join(root, relative), { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const next = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) collectPages(root, next, found);
    else if (PAGE_FILE.test(entry.name)) found.push(next);
  }
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function scriptNamesOf(packageText: string): string[] {
  const parsed: unknown = JSON.parse(packageText);
  if (typeof parsed !== "object" || parsed === null) return [];
  const scripts: unknown = (parsed as { scripts?: unknown }).scripts;
  if (typeof scripts !== "object" || scripts === null) return [];
  return Object.keys(scripts);
}

export function observeDocsDrift(options: { cloneDir: string; ignoreRoutes?: string[] }): DocsDrift {
  const { cloneDir, ignoreRoutes = [] } = options;
  const readmePath = join(cloneDir, "README.md");
  const packagePath = join(cloneDir, "package.json");
  if (!existsSync(readmePath)) throw new Error(`README.md not found: ${readmePath}`);
  if (!existsSync(packagePath)) throw new Error(`package.json not found: ${packagePath}`);
  const srcApp = join(cloneDir, "src", "app");
  const plainApp = join(cloneDir, "app");
  let appDir: string;
  let prefix: string;
  if (isDirectory(srcApp)) {
    appDir = srcApp;
    prefix = "src/app";
  } else if (isDirectory(plainApp)) {
    appDir = plainApp;
    prefix = "app";
  } else {
    throw new Error(`app folder not found: ${srcApp} or ${plainApp}`);
  }
  const pages: string[] = [];
  collectPages(appDir, "", pages);

  const pagePaths = pages.map((page) => `${prefix}/${page}`);
  const routesInSource = routesFromPagePaths(pagePaths);
  const routeFiles: Record<string, string> = {};
  for (const path of [...pagePaths].sort(compareText)) {
    const route = routesFromPagePaths([path])[0];
    if (route === undefined || Object.hasOwn(routeFiles, route)) continue;
    routeFiles[route] = path;
  }
  const readme = readFileSync(readmePath, "utf8");
  const routesInReadme = readmeRoutes(readme);
  const commandsInReadme = readmeCommands(readme);
  const scriptNames = scriptNamesOf(readFileSync(packagePath, "utf8"));

  const sourceSet = new Set(routesInSource);
  const readmeSet = new Set(routesInReadme);
  const scriptSet = new Set(scriptNames);
  const referenced = new Set<string>();
  const unknownCommands: string[] = [];
  for (const command of commandsInReadme) {
    const name = scriptNameOf(command);
    if (name === null) continue;
    referenced.add(name);
    if (!scriptSet.has(name) && !PACKAGE_MANAGER_BUILTINS.has(name)) unknownCommands.push(command);
  }

  const ignoredSet = new Set(ignoreRoutes);
  const ignoredRoutes = sortedUnique(ignoreRoutes.filter((route) => sourceSet.has(route) || readmeSet.has(route)));
  return {
    routesInSource,
    routesInReadme,
    missingFromReadme: routesInSource.filter((route) => !readmeSet.has(route) && !ignoredSet.has(route)),
    notInSource: routesInReadme.filter((route) => !sourceSet.has(route) && !ignoredSet.has(route)),
    commandsInReadme,
    unknownCommands,
    undocumentedScripts: sortedUnique(scriptNames.filter((name) => !referenced.has(name))),
    ignoredRoutes,
    routeFiles,
  };
}
