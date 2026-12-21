import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { doctorExitCode, formatDoctor, runDoctor } from "../src/doctor.ts";
import type { DoctorCheck, DoctorDeps } from "../src/doctor.ts";
import type { ExecResult } from "../src/exec.ts";
import { createFakeExec } from "./support/fake-exec.ts";
import type { ExecCall, ScriptEntry } from "./support/fake-exec.ts";

const KEY_VALUE = "fake-anthropic-key-123456";
const VORTEX_STDOUT = readFileSync(new URL("./fixtures/vortex-status-stdout.txt", import.meta.url), "utf8");
const VORTEX_STDERR = readFileSync(new URL("./fixtures/vortex-status-stderr.txt", import.meta.url), "utf8");

interface Overrides {
  pnpm?: Partial<ExecResult>;
  gh?: Partial<ExecResult>;
  tirion?: Partial<ExecResult>;
  vortex?: Partial<ExecResult>;
  status?: Partial<ExecResult>;
  pmset?: Partial<ExecResult>;
  ioreg?: Partial<ExecResult>;
  platform?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  nodeVersion?: string;
  cloneExists?: boolean;
}

interface Setup {
  checks: DoctorCheck[];
  calls: ExecCall[];
}

const upFetch = (async () => new Response('{"status":"UP"}')) as typeof fetch;

function script(cfg: Config, o: Overrides): ScriptEntry[] {
  const isGit = (args: readonly string[], sub: string): boolean => args.includes(sub);
  return [
    { match: (cmd) => cmd === "pnpm", result: { stdout: "11.1.2\n", ...o.pnpm } },
    { match: (cmd) => cmd === "gh", result: { stdout: "Logged in to github.com account someone-private\n", ...o.gh } },
    { match: (cmd, args) => cmd === cfg.tirionBin && args[0] === "--version", result: { stdout: "tirion 0.9.1\n", ...o.tirion } },
    {
      match: (cmd, args) => cmd === cfg.tirionBin && args[0] === "vortex",
      result: { code: 1, stdout: VORTEX_STDOUT, stderr: VORTEX_STDERR, ...o.vortex }
    },
    { match: (cmd, args) => cmd === "git" && isGit(args, "status"), result: { stdout: "", ...o.status } },
    { match: (cmd, args) => cmd === "git" && args.includes("--abbrev-ref"), result: { stdout: "main\n" } },
    { match: (cmd, args) => cmd === "git" && args.includes("--short"), result: { stdout: "abc1234\n" } },
    {
      match: (cmd) => cmd === "pmset",
      result: { stdout: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4242)\t100%; charged\n", ...o.pmset }
    },
    { match: (cmd) => cmd === "ioreg", result: { stdout: '| |   "AppleClamshellState" = No\n', ...o.ioreg } }
  ];
}

async function setup(o: Overrides = {}): Promise<Setup> {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const cfg = loadConfig({ env: { NP_HOME: tmp } });
    if (o.cloneExists !== false) mkdirSync(cfg.cloneDir, { recursive: true });
    const fake = createFakeExec(script(cfg, o));
    const deps: DoctorDeps = {
      cfg,
      exec: fake.exec,
      env: o.env ?? { NP_ANTHROPIC_API_KEY: KEY_VALUE },
      fetch: o.fetch ?? upFetch,
      nodeVersion: o.nodeVersion ?? "v26.11.1",
      platform: o.platform ?? "darwin"
    };
    return { checks: await runDoctor(deps), calls: fake.calls };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const byName = (checks: DoctorCheck[], name: string): DoctorCheck => {
  const found = checks.find((item) => item.name === name);
  assert.ok(found, `check ${name} is missing`);
  return found;
};

test("all good: only vortex is a todo and the exit code is 0", async () => {
  const { checks } = await setup();
  assert.deepEqual(
    checks.map((item) => item.name),
    ["node", "pnpm", "gh auth", "tirion", "vortex", "anthropic key", "sonarcloud", "clone", "power", "lid"]
  );
  for (const item of checks) assert.equal(item.status, item.name === "vortex" ? "todo" : "ok", item.name);
  assert.equal(byName(checks, "vortex").detail, "not connected: Vortex is off in the settings for this folder");
  assert.equal(byName(checks, "node").detail, "v26.11.1");
  assert.equal(byName(checks, "clone").detail, "main at abc1234, clean");
  assert.equal(byName(checks, "power").detail, "on AC power");
  assert.equal(byName(checks, "lid").detail, "lid open");
  assert.equal(doctorExitCode(checks), 0);
  const text = formatDoctor(checks);
  assert.ok(text.endsWith("\n"));
  const lines = text.trimEnd().split("\n");
  assert.equal(lines[0], "ok    node: v26.11.1");
  assert.ok(lines[4].startsWith("todo  vortex: not connected: "));
  assert.equal(lines.at(-1), "doctor: 9 ok, 1 todo, 0 fail");
});

test("the real vortex output names the reason from stderr", async () => {
  const { checks } = await setup();
  const detail = byName(checks, "vortex").detail;
  assert.notEqual(detail, "not connected: Vortex");
  assert.ok(formatDoctor(checks).includes("todo  vortex: not connected: Vortex is off in the settings for this folder"));
});

test("formatDoctor pads the status to four characters plus two spaces", () => {
  const text = formatDoctor([{ name: "gh auth", status: "fail", detail: "not logged in" }]);
  assert.equal(text, "fail  gh auth: not logged in\ndoctor: 0 ok, 0 todo, 1 fail\n");
});

const failures: [string, string, Overrides][] = [
  ["pnpm", "pnpm", { pnpm: { code: 127 } }],
  ["gh auth", "gh auth", { gh: { code: 1 } }],
  ["tirion", "tirion", { tirion: { code: 127 } }],
  ["anthropic key missing", "anthropic key", { env: {} }],
  ["anthropic key empty", "anthropic key", { env: { NP_ANTHROPIC_API_KEY: "" } }],
  ["sonar 503", "sonarcloud", { fetch: (async () => new Response("down", { status: 503 })) as typeof fetch }],
  [
    "sonar throws",
    "sonarcloud",
    {
      fetch: (async () => {
        throw new Error("network unreachable");
      }) as typeof fetch
    }
  ],
  ["sonar not UP", "sonarcloud", { fetch: (async () => new Response('{"status":"DOWN"}')) as typeof fetch }],
  ["sonar not JSON", "sonarcloud", { fetch: (async () => new Response("<html>")) as typeof fetch }],
  ["clone missing", "clone", { cloneExists: false }],
  ["clone dirty", "clone", { status: { stdout: " M src/a.ts\n" } }],
  ["clone git error", "clone", { status: { code: 128 } }],
  ["node too old", "node", { nodeVersion: "v22.1.0" }],
  ["on battery", "power", { pmset: { stdout: "Now drawing from 'Battery Power'\n" } }],
  ["pmset fails", "power", { pmset: { code: 1 } }],
  ["lid closed", "lid", { ioreg: { stdout: '"AppleClamshellState" = Yes\n' } }],
  ["ioreg fails", "lid", { ioreg: { code: 1 } }]
];

for (const [title, name, overrides] of failures) {
  test(`failure on its own: ${title}`, async () => {
    const { checks } = await setup(overrides);
    for (const item of checks) {
      if (item.name === name) assert.equal(item.status, "fail", item.detail);
      else if (item.name !== "vortex") assert.equal(item.status, "ok", `${item.name}: ${item.detail}`);
    }
    assert.equal(doctorExitCode(checks), 1);
    assert.match(formatDoctor(checks).trimEnd().split("\n").at(-1) ?? "", /, 1 fail$/);
  });
}

test("details name the missing key and never print its value", async () => {
  const missing = await setup({ env: {} });
  assert.equal(byName(missing.checks, "anthropic key").detail, "NP_ANTHROPIC_API_KEY not in env");
  const set = await setup();
  assert.equal(byName(set.checks, "anthropic key").detail, "NP_ANTHROPIC_API_KEY is set");
  assert.ok(!formatDoctor(set.checks).includes(KEY_VALUE));
});

test("the gh output is never copied into a detail", async () => {
  const good = await setup();
  assert.equal(byName(good.checks, "gh auth").detail, "logged in");
  const bad = await setup({ gh: { code: 1, stderr: "account someone-private", stdout: "someone-private" } });
  assert.equal(byName(bad.checks, "gh auth").detail, "not logged in");
  assert.ok(!formatDoctor([...good.checks, ...bad.checks]).includes("someone-private"));
});

test("the clone check runs only status and two rev-parse calls", async () => {
  const { calls } = await setup();
  const git = calls.filter((call) => call.cmd === "git");
  assert.equal(git.length, 3);
  assert.deepEqual(
    git.map((call) => call.args.find((arg) => arg === "status" || arg === "rev-parse")),
    ["status", "rev-parse", "rev-parse"]
  );
  assert.ok(git[0].args.includes("--porcelain"));
  assert.equal(git[0].args[0], "--no-optional-locks");
});

test("on linux power and lid are todo and the exit code is 0", async () => {
  const { checks } = await setup({ platform: "linux" });
  assert.equal(byName(checks, "power").status, "todo");
  assert.equal(byName(checks, "lid").status, "todo");
  assert.equal(doctorExitCode(checks), 0);
});

test("ioreg with no clamshell line gives a lid todo", async () => {
  const { checks } = await setup({ ioreg: { stdout: "nothing here\n" } });
  assert.equal(byName(checks, "lid").status, "todo");
  assert.equal(byName(checks, "lid").detail, "no lid found");
});

test("the pmset output is never copied into a detail", async () => {
  const { checks } = await setup();
  assert.ok(!formatDoctor(checks).includes("id=4242"));
});

test("vortex falls back to the first non empty line and to exit 0 as ok", async () => {
  const other = await setup({ vortex: { stdout: "\n  something else\nmore\n", stderr: "" } });
  assert.equal(byName(other.checks, "vortex").detail, "not connected: something else");
  const on = await setup({ vortex: { code: 0, stdout: "Status enabled\n" } });
  assert.equal(byName(on.checks, "vortex").status, "ok");
  assert.equal(doctorExitCode(on.checks), 0);
});

test("a Details line of only spaces is not used and a normal one is, both fast", async () => {
  const started = performance.now();
  const hostile = await setup({ vortex: { stdout: "Vortex is off\nDetails" + " ".repeat(50000) + "\n" } });
  const hostileElapsed = performance.now() - started;
  assert.equal(byName(hostile.checks, "vortex").detail, "not connected: Vortex is off");
  assert.ok(hostileElapsed < 500, `took ${hostileElapsed} ms`);
  const normalStarted = performance.now();
  const normal = await setup({ vortex: { stdout: "Vortex is off\nDetails   gone away  \n" } });
  const normalElapsed = performance.now() - normalStarted;
  assert.equal(byName(normal.checks, "vortex").detail, "not connected: gone away");
  assert.ok(normalElapsed < 500, `took ${normalElapsed} ms`);
});

test("an unexpected error becomes a fail with its message", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const cfg = loadConfig({ env: { NP_HOME: tmp } });
    const fake = createFakeExec([]);
    const checks = await runDoctor({ cfg, exec: fake.exec, env: {}, fetch: upFetch, nodeVersion: "v26.0.0", platform: "darwin" });
    assert.equal(byName(checks, "pnpm").status, "fail");
    assert.match(byName(checks, "pnpm").detail, /no entry/);
    assert.equal(checks.length, 10);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
