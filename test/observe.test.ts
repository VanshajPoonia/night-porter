import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { observe, buildForemanBrief } from "../src/observe/index.ts";
import type { Observations, Observers } from "../src/observe/index.ts";
import { parseOutdated, planDeps } from "../src/observe/deps.ts";
import type { DepsObservation } from "../src/observe/deps.ts";
import { observeDocsDrift } from "../src/observe/docsDrift.ts";
import type { DocsDrift } from "../src/observe/docsDrift.ts";
import type { FlakyObservation } from "../src/observe/flaky.ts";
import type { PrChecksObservation } from "../src/observe/prChecks.ts";
import { observeSonar } from "../src/observe/sonar.ts";
import type { SonarObservation } from "../src/observe/sonar.ts";
import { createScrubber } from "../src/scrub.ts";
import { createFakeExec } from "./support/fake-exec.ts";

const fixtureUrl = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
const fixture = (name: string): string => readFileSync(fixtureUrl(name), "utf8");
const GATE_NONE = fixture("sonar-gate-none.json");
const ISSUES = fixture("sonar-issues-spool.json");
const DOCS_DIR = fileURLToPath(new URL("./fixtures/spool-docs", import.meta.url));
const NIGHT = "2026-12-18";
const FAKE_HOME = "/home/fake-night-user";
const SECRET = "sonar-secret-token-98765";

interface FetchCall {
  url: URL;
  headers: Headers;
}

function fakeFetch(): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, headers: new Headers(init?.headers) });
    return new Response(url.pathname.includes("qualitygates") ? GATE_NONE : ISSUES, { status: 200 });
  };
  return { fetch: impl as typeof fetch, calls };
}

async function sonarFacts(): Promise<SonarObservation> {
  return observeSonar({ projectKey: "VanshajPoonia_spool", fetch: fakeFetch().fetch });
}

function depsFacts(): DepsObservation {
  return planDeps(parseOutdated(fixture("pnpm-outdated.json")), JSON.parse(fixture("spool-docs/package.json")));
}

function flakyFacts(): FlakyObservation {
  return {
    command: ["pnpm", "test"],
    runs: 3,
    runsWithResults: 3,
    failedRuns: 0,
    unparsedRuns: 0,
    tests: { a: { pass: 3, fail: 0 } },
    flaky: [],
    alwaysFailing: [],
    totalTestRuns: 96
  };
}

function noPr(): PrChecksObservation {
  return {
    available: true,
    branch: `nightshift/${NIGHT}`,
    pr: null,
    checks: [],
    summary: { pass: 0, fail: 0, pending: 0, skipping: 0, cancel: 0, unknown: 0 },
    note: `no open PR for nightshift/${NIGHT} yet`
  };
}

function withPr(pr: number): PrChecksObservation {
  return {
    available: true,
    branch: `nightshift/${NIGHT}`,
    pr,
    checks: [
      { name: "lint", state: "SUCCESS", bucket: "pass" },
      { name: "build", state: "SUCCESS", bucket: "pass" },
      { name: "e2e", state: "FAILURE", bucket: "fail" }
    ],
    summary: { pass: 2, fail: 1, pending: 0, skipping: 0, cancel: 0, unknown: 0 },
    note: null
  };
}

async function fullObservers(pr: PrChecksObservation = noPr()): Promise<Observers> {
  const sonar = await sonarFacts();
  const docs = observeDocsDrift({ cloneDir: DOCS_DIR });
  return {
    deps: async () => depsFacts(),
    docsDrift: async () => docs,
    flaky: async () => flakyFacts(),
    prChecks: async () => pr,
    sonar: async () => sonar
  };
}

interface Fixture {
  tmp: string;
  cfg: Config;
}

function setup(): Fixture {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  return { tmp, cfg: loadConfig({ env: { NP_HOME: tmp } }) };
}

function scrubber(env: Record<string, string | undefined> = {}) {
  return createScrubber({ env, home: FAKE_HOME });
}

const nothing = createFakeExec([]).exec;

test("happy path writes the file and returns the brief", async () => {
  const { tmp, cfg } = setup();
  try {
    const result = await observe({
      cfg,
      night: NIGHT,
      round: 1,
      exec: nothing,
      scrubber: scrubber(),
      observers: await fullObservers(),
      now: () => new Date("2026-12-17T22:00:00.000Z")
    });
    const dir = join(tmp, "state", NIGHT);
    assert.deepEqual(readdirSync(dir), ["observations-01.json"]);
    assert.equal(result.file, join(dir, "observations-01.json"));
    const parsed = JSON.parse(readFileSync(result.file, "utf8")) as Observations;
    assert.equal(parsed.night, NIGHT);
    assert.equal(parsed.round, 1);
    assert.equal(parsed.at, "2026-12-17T22:00:00.000Z");
    assert.equal(parsed.sonarPr, null);
    for (const text of ["/board/plan", "typescript 5.9.3 to 7.0.2", "(group next)", "0 flaky in", "no night PR yet"]) {
      assert.ok(result.foremanBrief.includes(text), `brief misses ${text}`);
    }
    assert.ok(result.foremanBrief.startsWith(`Night ${NIGHT} round 1 (2026-12-17T22:00:00.000Z)`));
    assert.equal(existsSync(`${result.file}.tmp`), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a night PR feeds the PR sonar section", async () => {
  const { tmp, cfg } = setup();
  try {
    const sonarCalls: (number | undefined)[] = [];
    const observers = { ...(await fullObservers(withPr(7))), sonar: async (pr?: number) => {
      sonarCalls.push(pr);
      return sonarFacts();
    } };
    const result = await observe({ cfg, night: NIGHT, round: 1, exec: nothing, scrubber: scrubber(), observers });
    assert.deepEqual(sonarCalls, [undefined, 7]);
    assert.notEqual(result.observations.sonarPr, null);
    assert.ok(result.foremanBrief.includes("3 checks: 2 pass, 1 fail"));
    assert.ok(result.foremanBrief.includes("fail: e2e"));
    assert.equal(result.foremanBrief.includes("no night PR yet"), false);

    sonarCalls.length = 0;
    const without = await observe({
      cfg,
      night: NIGHT,
      round: 2,
      exec: nothing,
      scrubber: scrubber(),
      observers: { ...observers, prChecks: async () => noPr() }
    });
    assert.deepEqual(sonarCalls, [undefined]);
    assert.equal(without.observations.sonarPr, null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("observers run one after another in a fixed order", async () => {
  const { tmp, cfg } = setup();
  try {
    const log: string[] = [];
    let running = 0;
    let overlap = false;
    const step = async <T>(name: string, value: T): Promise<T> => {
      log.push(name);
      running += 1;
      if (running > 1) overlap = true;
      await new Promise<void>((resolve) => setImmediate(resolve));
      running -= 1;
      return value;
    };
    const sonar = await sonarFacts();
    const docs = observeDocsDrift({ cloneDir: DOCS_DIR });
    await observe({
      cfg,
      night: NIGHT,
      round: 1,
      exec: nothing,
      scrubber: scrubber(),
      observers: {
        prChecks: () => step("prChecks", withPr(7)),
        sonar: (pr) => step(pr === undefined ? "sonar" : "sonarPr", sonar),
        deps: () => step("deps", depsFacts()),
        docsDrift: () => step("docsDrift", docs),
        flaky: () => step("flaky", flakyFacts())
      }
    });
    assert.deepEqual(log, ["prChecks", "sonar", "sonarPr", "deps", "docsDrift", "flaky"]);
    assert.equal(overlap, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a throwing observer becomes an unavailable section", async () => {
  const { tmp, cfg } = setup();
  try {
    const observers: Observers = {
      ...(await fullObservers()),
      deps: async () => {
        throw new Error("pnpm exploded");
      },
      sonar: async () => {
        throw new Error("sonar exploded");
      }
    };
    const result = await observe({ cfg, night: NIGHT, round: 1, exec: nothing, scrubber: scrubber(), observers });
    assert.deepEqual(result.observations.deps, { available: false, reason: "pnpm exploded" });
    assert.deepEqual(result.observations.sonar, { available: false, reason: "sonar exploded" });
    assert.equal(result.observations.docsDrift.available, true);
    assert.equal(result.observations.flaky.available, true);
    assert.ok(result.foremanBrief.includes("unavailable: pnpm exploded"));
    assert.ok(result.foremanBrief.includes("unavailable: sonar exploded"));
    assert.ok(existsSync(result.file));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the file never holds a secret or the home path", async () => {
  const { tmp, cfg } = setup();
  try {
    const env = { SONAR_TOKEN: SECRET };
    const observers: Observers = {
      ...(await fullObservers()),
      deps: async () => {
        throw new Error(`token ${SECRET} at ${FAKE_HOME}/spool`);
      },
      sonar: async () => ({ available: false, reason: `refused ${SECRET}` })
    };
    const result = await observe({ cfg, night: NIGHT, round: 1, exec: nothing, scrubber: scrubber(env), env, observers });
    const text = readFileSync(result.file, "utf8");
    assert.equal(text.includes(SECRET), false);
    assert.equal(text.includes(FAKE_HOME), false);
    assert.ok(text.includes("[secret]"));
    assert.equal(result.foremanBrief.includes(SECRET), false);
    assert.equal(result.foremanBrief.includes(FAKE_HOME), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a second call replaces the file whole and another round uses another file", async () => {
  const { tmp, cfg } = setup();
  try {
    const observers = await fullObservers();
    const first = await observe({ cfg, night: NIGHT, round: 1, exec: nothing, scrubber: scrubber(), observers });
    const long = "x".repeat(5000);
    await observe({
      cfg,
      night: NIGHT,
      round: 1,
      exec: nothing,
      scrubber: scrubber(),
      observers: { ...observers, deps: async () => { throw new Error(long); } }
    });
    assert.ok(readFileSync(first.file, "utf8").includes(long));
    const again = await observe({ cfg, night: NIGHT, round: 1, exec: nothing, scrubber: scrubber(), observers });
    assert.equal(again.file, first.file);
    const content = readFileSync(first.file, "utf8");
    assert.equal(content.includes(long), false);
    assert.doesNotThrow(() => JSON.parse(content));
    const second = await observe({ cfg, night: NIGHT, round: 2, exec: nothing, scrubber: scrubber(), observers });
    assert.ok(second.file.endsWith("observations-02.json"));
    assert.deepEqual(readdirSync(join(tmp, "state", NIGHT)), ["observations-01.json", "observations-02.json"]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("bad night and bad round throw", async () => {
  const { tmp, cfg } = setup();
  try {
    const observers = await fullObservers();
    const base = { cfg, exec: nothing, scrubber: scrubber(), observers };
    await assert.rejects(observe({ ...base, night: "nope", round: 1 }), { name: "ConfigError" });
    await assert.rejects(observe({ ...base, night: NIGHT, round: 0 }), /round/);
    await assert.rejects(observe({ ...base, night: NIGHT, round: 1.5 }), /round/);
    assert.equal(existsSync(join(tmp, "state")), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

function baseObservations(): Observations {
  const docs: DocsDrift = {
    routesInSource: [],
    routesInReadme: [],
    missingFromReadme: [],
    notInSource: [],
    commandsInReadme: [],
    unknownCommands: [],
    undocumentedScripts: [],
    ignoredRoutes: [],
    routeFiles: {}
  };
  return {
    night: NIGHT,
    round: 1,
    at: "2026-12-17T22:00:00.000Z",
    deps: { available: true, safe: [], held: [] },
    docsDrift: { available: true, ...docs },
    flaky: { available: true, ...flakyFacts() },
    prChecks: noPr(),
    sonar: { available: false, reason: "no token" },
    sonarPr: null
  };
}

test("buildForemanBrief cuts, reports unavailable, names held reasons and prints none", () => {
  const brief = baseObservations();
  const text = buildForemanBrief(brief);
  assert.ok(text.includes("safe bumps: none"));
  assert.ok(text.includes("held for a person: none"));
  assert.ok(text.includes("README route table is missing: none"));
  assert.ok(text.includes("README routes not in source: none"));
  assert.ok(text.includes("README commands that match no script: none"));
  assert.ok(text.includes("unavailable: no token"));
  assert.ok(text.includes("no open PR for nightshift/2026-12-18 yet"));
  assert.equal(text.includes("|"), false);

  const cut = buildForemanBrief(brief, { maxChars: 80 });
  assert.ok(cut.length <= 80);
  assert.ok(cut.endsWith("\n[cut]"));

  const held = buildForemanBrief({
    ...brief,
    deps: {
      available: true,
      safe: [],
      held: [
        { name: "a", from: "1.0.0", to: "2.0.0", reason: "major", detail: "" },
        { name: "b", from: "0.1.0", to: "0.2.0", reason: "zero-minor", detail: "" },
        { name: "c", from: "1.0.0", to: "2.0.0-rc.1", reason: "prerelease", detail: "" },
        { name: "d", from: "1.0.0", to: "1.1.0", reason: "group", detail: "" },
        { name: "e", from: "1.0.0", to: "1.1.0", reason: "specifier", detail: "" },
        { name: "f", from: "1.0.0", to: "1.1.0", reason: "not-in-package-json", detail: "" }
      ]
    }
  });
  for (const word of ["(major)", "(0.x minor)", "(prerelease)", "(held with group)", "(specifier not simple)", "(not in package.json)"]) {
    assert.ok(held.includes(word), `brief misses ${word}`);
  }
});

test("buildForemanBrief shows the Sonar summary with at most 5 top files", async () => {
  const sonar = await sonarFacts();
  assert.equal(sonar.available, true);
  if (!sonar.available) return;
  const topFiles = Array.from({ length: 8 }, (_, i) => ({ file: `f${i}.ts`, count: 1 }));
  const text = buildForemanBrief({ ...baseObservations(), sonar: { ...sonar, issues: { ...sonar.issues, topFiles } } });
  assert.ok(text.includes("gate NONE, 28 issues at medium impact or above, top files: f0.ts (1)"));
  assert.ok(text.includes("f4.ts (1)"));
  assert.equal(text.includes("f5.ts"), false);
});

test("default observers run end to end over the fake exec and fetch", async () => {
  const { tmp, cfg } = setup();
  try {
    mkdirSync(join(cfg.cloneDir, "src", "app"), { recursive: true });
    writeFileSync(join(cfg.cloneDir, "package.json"), JSON.stringify({ scripts: { test: "x" }, dependencies: {} }));
    writeFileSync(join(cfg.cloneDir, "README.md"), "# Spool\n\n| Route | What |\n| --- | --- |\n| `/` | home |\n");
    writeFileSync(join(cfg.cloneDir, "src", "app", "page.tsx"), "export default function Page() { return null; }\n");
    mkdirSync(join(cfg.cloneDir, "src", "app", "v", "[variant]"), { recursive: true });
    writeFileSync(join(cfg.cloneDir, "src", "app", "v", "[variant]", "page.tsx"), "export default function Variant() { return null; }\n");
    const fake = createFakeExec([
      { match: (cmd) => cmd === "gh", result: { stdout: "[]" } },
      { match: (_cmd, args) => args[0] === "outdated", result: { stdout: "{}" } },
      { match: (_cmd, args) => args[0] === "test", result: { stdout: "✔ one (1ms)\n✔ two (1ms)\n" } }
    ]);
    for (const token of [undefined, SECRET]) {
      const net = fakeFetch();
      const env = { SONAR_TOKEN: token };
      const result = await observe({
        cfg,
        night: NIGHT,
        round: 1,
        exec: fake.exec,
        scrubber: scrubber(env),
        env,
        fetch: net.fetch
      });
      assert.equal(result.observations.prChecks.available, true);
      assert.equal(result.observations.sonar.available, true);
      assert.equal(result.observations.sonarPr, null);
      assert.equal(result.observations.deps.available, true);
      assert.equal(result.observations.docsDrift.available, true);
      const docs = result.observations.docsDrift;
      if (token === undefined && docs.available) {
        assert.equal(docs.missingFromReadme.includes("/v/[variant]"), false);
        assert.deepEqual(docs.ignoredRoutes, ["/v/[variant]"]);
      }
      assert.equal(result.observations.flaky.available, true);
      assert.ok(result.foremanBrief.includes("0 flaky in 6 test runs (3 runs of 2 tests)"));
      assert.equal(net.calls.length, 2);
      for (const call of net.calls) {
        assert.equal(call.headers.get("Authorization"), token === undefined ? null : `Bearer ${token}`);
      }
    }
    const local = fake.calls.filter((call) => call.cmd !== "gh");
    assert.equal(local.length, 8);
    for (const call of local) assert.equal(call.options?.cwd, cfg.cloneDir);
    assert.equal(fake.calls.filter((call) => call.cmd === "gh").length, 2);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
