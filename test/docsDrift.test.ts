import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  observeDocsDrift,
  PACKAGE_MANAGER_BUILTINS,
  readmeCommands,
  readmeRoutes,
  routesFromPagePaths,
  scriptNameOf,
} from "../src/observe/docsDrift.ts";

const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/spool-docs", import.meta.url));

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "night-porter-"));
}

function writeAt(root: string, relative: string, text: string): void {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

test("fixture folder gives the real answer", () => {
  const drift = observeDocsDrift({ cloneDir: FIXTURE_DIR });
  assert.deepEqual(drift.routesInSource, [
    "/",
    "/board",
    "/board/discover",
    "/board/following",
    "/board/orgs",
    "/board/plan",
    "/board/programs",
    "/board/programs/gsoc",
    "/board/programs/yc",
    "/board/repos",
    "/board/repos/[owner]/[name]",
    "/board/settings",
    "/v/[variant]",
  ]);
  assert.deepEqual(drift.routesInReadme, [
    "/",
    "/board",
    "/board/discover",
    "/board/following",
    "/board/orgs",
    "/board/programs",
    "/board/programs/yc",
    "/board/repos",
    "/board/repos/[owner]/[name]",
    "/board/settings",
  ]);
  assert.deepEqual(drift.missingFromReadme, ["/board/plan", "/board/programs/gsoc", "/v/[variant]"]);
  assert.deepEqual(drift.notInSource, []);
  assert.deepEqual(drift.commandsInReadme, ["pnpm install", "pnpm dev", "pnpm test", "pnpm typecheck"]);
  assert.deepEqual(drift.unknownCommands, []);
  assert.deepEqual(drift.undocumentedScripts, ["build", "lint", "start"]);
  assert.deepEqual(drift.ignoredRoutes, []);
  assert.equal(drift.routeFiles["/board/plan"], "src/app/board/plan/page.tsx");
  assert.equal(drift.routeFiles["/"], "src/app/page.tsx");
  assert.equal(drift.routeFiles["/v/[variant]"], "src/app/v/[variant]/page.tsx");
});

test("routesFromPagePaths handles root, nesting and params", () => {
  assert.deepEqual(routesFromPagePaths(["src/app/page.tsx"]), ["/"]);
  assert.deepEqual(routesFromPagePaths(["src/app/board/page.tsx"]), ["/board"]);
  assert.deepEqual(routesFromPagePaths(["src/app/board/repos/[owner]/[name]/page.tsx"]), [
    "/board/repos/[owner]/[name]",
  ]);
});

test("routesFromPagePaths drops groups and slots, keeps catch-alls", () => {
  assert.deepEqual(routesFromPagePaths(["src/app/(marketing)/about/page.tsx"]), ["/about"]);
  assert.deepEqual(routesFromPagePaths(["src/app/board/@modal/page.tsx"]), ["/board"]);
  assert.deepEqual(routesFromPagePaths(["src/app/docs/[...slug]/page.tsx"]), ["/docs/[...slug]"]);
  assert.deepEqual(routesFromPagePaths(["src/app/docs/[[...rest]]/page.js"]), ["/docs/[[...rest]]"]);
});

test("routesFromPagePaths accepts app without src and removes duplicates", () => {
  assert.deepEqual(routesFromPagePaths(["app/settings/page.ts"]), ["/settings"]);
  assert.deepEqual(
    routesFromPagePaths(["src/app/b/page.tsx", "src/app/(g)/b/page.tsx", "src/app/a/page.tsx"]),
    ["/a", "/b"],
  );
});

test("readmeRoutes cleans query strings and trailing slashes", () => {
  const readme = [
    "| Route | What it does |",
    "| --- | --- |",
    "| `/board?demo=1` | demo |",
    "| `/settings/` | settings |",
    "| `/` | home |",
    "| `/a#top` | anchor |",
    "",
    "text",
  ].join("\n");
  assert.deepEqual(readmeRoutes(readme), ["/", "/a", "/board", "/settings"]);
});

test("readmeRoutes accepts cells without backticks and ignores a second table", () => {
  const readme = [
    "| route | what |",
    "| --- | --- |",
    "| /one | x |",
    "| not a route | y |",
    "",
    "| Route | What |",
    "| --- | --- |",
    "| `/two` | z |",
  ].join("\n");
  assert.deepEqual(readmeRoutes(readme), ["/one"]);
});

test("readmeRoutes gives an empty list without a Route table", () => {
  assert.deepEqual(readmeRoutes("| Variable | Used for |\n| --- | --- |\n| `/x` | y |\n"), []);
  assert.deepEqual(readmeRoutes("no tables here"), []);
});

test("readmeCommands cuts comments and keeps order", () => {
  const readme = [
    "## Run it",
    "",
    "```bash",
    "# a comment line",
    "pnpm install",
    "pnpm dev          # http://localhost:3000",
    "pnpm run build",
    "npm test",
    "npx something",
    "echo hi",
    "pnpm install",
    "```",
    "",
    "### Sub heading",
    "",
    "```",
    "yarn lint",
    "```",
    "",
    "## Deploy",
    "",
    "```bash",
    "pnpm deploy-now",
    "```",
  ].join("\n");
  assert.deepEqual(readmeCommands(readme), [
    "pnpm install",
    "pnpm dev",
    "pnpm run build",
    "npm test",
    "npx something",
    "yarn lint",
  ]);
});

test("readmeCommands ignores commands before the section and without a heading", () => {
  assert.deepEqual(readmeCommands("```bash\npnpm test\n```\n"), []);
  assert.deepEqual(readmeCommands("# Setup\n\n```bash\npnpm test\n```\n"), []);
  assert.deepEqual(readmeCommands("```bash\npnpm before\n```\n\n# RUN IT\n\n```bash\npnpm test\n```\n"), ["pnpm test"]);
});

test("scriptNameOf reads script names", () => {
  assert.equal(scriptNameOf("pnpm dev"), "dev");
  assert.equal(scriptNameOf("pnpm run build"), "build");
  assert.equal(scriptNameOf("npm run lint"), "lint");
  assert.equal(scriptNameOf("yarn test"), "test");
  assert.equal(scriptNameOf("yarn run start"), "start");
  assert.equal(scriptNameOf("npm test"), "test");
  assert.equal(scriptNameOf("pnpm --silent test"), "test");
  assert.equal(scriptNameOf("npx something"), null);
  assert.equal(scriptNameOf(""), null);
  assert.equal(scriptNameOf("pnpm"), null);
  assert.equal(scriptNameOf("pnpm --help"), null);
  assert.equal(scriptNameOf("pnpm run"), null);
});

test("PACKAGE_MANAGER_BUILTINS holds install but not scripts", () => {
  assert.ok(PACKAGE_MANAGER_BUILTINS.has("install"));
  assert.ok(!PACKAGE_MANAGER_BUILTINS.has("test"));
});

const README_WITH_COMMANDS = [
  "# App",
  "",
  "## Run it",
  "",
  "```bash",
  "pnpm install",
  "pnpm lintx",
  "pnpm test",
  "```",
  "",
  "| Route | What |",
  "| --- | --- |",
  "| `/` | home |",
  "",
].join("\n");

test("observeDocsDrift reports unknown commands but not builtins", () => {
  const dir = tempDir();
  try {
    writeAt(dir, "README.md", README_WITH_COMMANDS);
    writeAt(dir, "package.json", JSON.stringify({ scripts: { test: "x", lint: "y" } }));
    writeAt(dir, "src/app/page.tsx", "");
    writeAt(dir, "src/app/node_modules/pkg/page.tsx", "");
    const drift = observeDocsDrift({ cloneDir: dir });
    assert.deepEqual(drift.unknownCommands, ["pnpm lintx"]);
    assert.deepEqual(drift.undocumentedScripts, ["lint"]);
    assert.deepEqual(drift.routesInSource, ["/"]);
    assert.deepEqual(drift.missingFromReadme, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("observeDocsDrift falls back to the app folder", () => {
  const dir = tempDir();
  try {
    writeAt(dir, "README.md", README_WITH_COMMANDS);
    writeAt(dir, "package.json", "{}");
    writeAt(dir, "app/page.tsx", "");
    assert.deepEqual(observeDocsDrift({ cloneDir: dir }).routesInSource, ["/"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("observeDocsDrift throws for a missing README, package.json or app folder", () => {
  const dir = tempDir();
  try {
    writeAt(dir, "package.json", "{}");
    writeAt(dir, "src/app/page.tsx", "");
    assert.throws(() => observeDocsDrift({ cloneDir: dir }), /README\.md/);
    writeAt(dir, "README.md", "# App\n");
    rmSync(join(dir, "package.json"));
    assert.throws(() => observeDocsDrift({ cloneDir: dir }), /package\.json/);
    writeAt(dir, "package.json", "{}");
    rmSync(join(dir, "src"), { recursive: true });
    assert.throws(() => observeDocsDrift({ cloneDir: dir }), /app folder/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an ignored route is not reported missing", () => {
  const drift = observeDocsDrift({ cloneDir: FIXTURE_DIR, ignoreRoutes: ["/v/[variant]"] });
  assert.deepEqual(drift.missingFromReadme, ["/board/plan", "/board/programs/gsoc"]);
  assert.deepEqual(drift.ignoredRoutes, ["/v/[variant]"]);
  assert.ok(drift.routesInSource.includes("/v/[variant]"));
});

test("an ignored README route with no page is not in notInSource", () => {
  const dir = tempDir();
  try {
    writeAt(dir, "README.md", "| Route | What |\n| --- | --- |\n| `/` | home |\n| `/old` | gone |\n");
    writeAt(dir, "package.json", "{}");
    writeAt(dir, "src/app/page.tsx", "");
    assert.deepEqual(observeDocsDrift({ cloneDir: dir }).notInSource, ["/old"]);
    const drift = observeDocsDrift({ cloneDir: dir, ignoreRoutes: ["/old"] });
    assert.deepEqual(drift.notInSource, []);
    assert.deepEqual(drift.ignoredRoutes, ["/old"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function timedCommands(readme: string): { commands: string[]; elapsed: number } {
  const started = performance.now();
  const commands = readmeCommands(readme);
  return { commands, elapsed: performance.now() - started };
}

test("readmeCommands heading detection stays fast on hostile lines", () => {
  const hostile = ["#" + " ".repeat(50000), "## " + "#".repeat(50000), "##" + "x".repeat(50000)];
  for (const line of hostile) {
    const readme = `## Run it\n\n\`\`\`\npnpm dev\n\`\`\`\n\n${line}\n\n\`\`\`\npnpm test\n\`\`\`\n`;
    // A line of hashes closes the section, the other lines are plain text and keep it open.
    const expected = line.startsWith("## ") ? ["pnpm dev"] : ["pnpm dev", "pnpm test"];
    const { commands, elapsed } = timedCommands(readme);
    assert.deepEqual(commands, expected);
    assert.ok(elapsed < 500, `took ${elapsed} ms`);
  }
});

test("readmeCommands recognises closing hashes and rejects seven hashes", () => {
  const body = "\n```\npnpm dev\n```\n";
  assert.deepEqual(readmeCommands("## Run it ##" + body), ["pnpm dev"]);
  assert.deepEqual(readmeCommands("## Run it#" + body), ["pnpm dev"]);
  assert.deepEqual(readmeCommands("####### Run it" + body), []);
  assert.deepEqual(readmeCommands("##Run it" + body), []);
});

test("readmeCommands comment cut stays fast on long whitespace", () => {
  for (const tail of [" ".repeat(50000), " ".repeat(50000) + "# note"]) {
    const readme = `## Run it\n\n\`\`\`\npnpm dev${tail}\n\`\`\`\n`;
    const { commands, elapsed } = timedCommands(readme);
    assert.deepEqual(commands, ["pnpm dev"]);
    assert.ok(elapsed < 500, `took ${elapsed} ms`);
  }
});
