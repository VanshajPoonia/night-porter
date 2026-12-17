import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { observeDeps, parseOutdated, planDeps } from "../src/observe/deps.ts";
import type { OutdatedEntry } from "../src/observe/deps.ts";
import { createFakeExec } from "./support/fake-exec.ts";

const OUTDATED_TEXT = readFileSync(new URL("./fixtures/pnpm-outdated.json", import.meta.url), "utf8");
const SPOOL_PACKAGE_TEXT = readFileSync(new URL("./fixtures/spool-docs/package.json", import.meta.url), "utf8");

function entry(name: string, current: string, latest: string, dependencyType = "dependencies"): OutdatedEntry {
  return { name, current, latest, dependencyType };
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "night-porter-"));
}

test("real fixtures give the expected safe bumps", () => {
  const plan = planDeps(parseOutdated(OUTDATED_TEXT), JSON.parse(SPOOL_PACKAGE_TEXT));
  assert.deepEqual(
    plan.safe.map((bump) => [bump.name, bump.from, bump.to, bump.specifier, bump.group]),
    [
      ["gsap", "3.15.0", "3.15.1", "^3.15.1", null],
      ["lucide-react", "1.55.0", "1.92.0", "^1.92.0", null],
      ["eslint-config-next", "16.4.6", "16.5.2", "16.5.2", "next"],
      ["next", "16.4.6", "16.5.2", "16.5.2", "next"],
      ["playwright-core", "1.64.0", "1.66.0", "^1.66.0", null],
      ["@types/react", "19.3.0", "19.3.4", "^19.3.4", "react"],
      ["react", "19.3.0", "19.3.1", "19.3.1", "react"],
      ["react-dom", "19.3.0", "19.3.1", "19.3.1", "react"]
    ]
  );
  assert.deepEqual(
    plan.held.map((dep) => [dep.name, dep.reason]),
    [
      ["@types/node", "major"],
      ["@types/three", "zero-minor"],
      ["eslint", "major"],
      ["three", "zero-minor"],
      ["typescript", "major"]
    ]
  );
  const three = plan.held.find((dep) => dep.name === "three");
  assert.equal(three?.detail, "0.x minor bump 0.180.0 to 0.187.0");
  assert.equal(plan.held.find((dep) => dep.name === "eslint")?.detail, "major 9 to 10");
});

test("a held group member holds the other safe members", () => {
  const pkg = { dependencies: { react: "19.3.0", "react-dom": "19.3.0" }, devDependencies: { "@types/react": "^19" } };
  const plan = planDeps(
    [entry("react", "19.3.0", "20.0.0"), entry("react-dom", "19.3.0", "19.3.1"), entry("@types/react", "19.3.0", "19.3.4")],
    pkg
  );
  assert.deepEqual(plan.safe, []);
  assert.deepEqual(
    plan.held.map((dep) => [dep.name, dep.reason]),
    [
      ["@types/react", "group"],
      ["react", "major"],
      ["react-dom", "group"]
    ]
  );
  assert.equal(plan.held[2]?.detail, "held with group member react");
});

test("a group does not hold a member that is not outdated", () => {
  const pkg = { dependencies: { react: "19.3.0", "react-dom": "19.3.0" } };
  const plan = planDeps([entry("react-dom", "19.3.0", "19.3.1")], pkg);
  assert.equal(plan.safe.length, 1);
  assert.equal(plan.safe[0]?.group, "react");
  assert.deepEqual(plan.held, []);
});

test("a prerelease latest is held", () => {
  const plan = planDeps([entry("left-pad", "1.0.0", "1.1.0-beta.1")], { dependencies: { "left-pad": "^1.0.0" } });
  assert.deepEqual(plan.safe, []);
  assert.equal(plan.held[0]?.reason, "prerelease");
});

test("a prerelease current with its stable release is held", () => {
  const plan = planDeps([entry("left-pad", "2.0.0-rc.1", "2.0.0")], { dependencies: { "left-pad": "^2" } });
  assert.deepEqual(plan.safe, []);
  assert.deepEqual(plan.held, [
    { name: "left-pad", from: "2.0.0-rc.1", to: "2.0.0", reason: "prerelease", detail: "current 2.0.0-rc.1 is a prerelease, 2.0.0 is out" }
  ]);
});

test("a prerelease current with a newer stable minor is held, not safe", () => {
  const plan = planDeps([entry("left-pad", "2.0.0-rc.1", "2.1.0")], { dependencies: { "left-pad": "^2" } });
  assert.deepEqual(plan.safe, []);
  assert.equal(plan.held[0]?.reason, "prerelease");
});

test("0.0.x bumps are held and 0.x patch bumps are safe", () => {
  const pkg = { dependencies: { tiny: "0.0.3", small: "0.4.1" } };
  const plan = planDeps([entry("tiny", "0.0.3", "0.0.4"), entry("small", "0.4.1", "0.4.2")], pkg);
  assert.deepEqual(
    plan.held.map((dep) => [dep.name, dep.reason]),
    [["tiny", "zero-minor"]]
  );
  assert.deepEqual(
    plan.safe.map((bump) => [bump.name, bump.specifier, bump.style]),
    [["small", "0.4.2", "exact"]]
  );
});

test("tilde and caret styles keep their prefix", () => {
  const pkg = { dependencies: { a: "~1.2.3", b: "^1.2" } };
  const plan = planDeps([entry("a", "1.2.3", "1.2.9"), entry("b", "1.2.0", "1.3.0")], pkg);
  assert.deepEqual(
    plan.safe.map((bump) => [bump.name, bump.specifier, bump.style]),
    [
      ["a", "~1.2.9", "tilde"],
      ["b", "^1.3.0", "caret"]
    ]
  );
});

test("unsupported specifiers are held", () => {
  const specifiers = ["workspace:*", "latest", "*", ">=1 <2", "npm:other@1.0.0"];
  for (const specifier of specifiers) {
    const plan = planDeps([entry("pkg", "1.0.0", "1.0.1")], { dependencies: { pkg: specifier } });
    assert.deepEqual(plan.safe, [], specifier);
    assert.equal(plan.held[0]?.reason, "specifier", specifier);
  }
});

test("a name missing from package.json is held", () => {
  const plan = planDeps([entry("ghost", "1.0.0", "1.0.1")], {});
  assert.equal(plan.held[0]?.reason, "not-in-package-json");
});

test("a downgrade or equal version is skipped", () => {
  const pkg = { dependencies: { a: "^2.0.0", b: "^2.0.0" } };
  const plan = planDeps([entry("a", "2.1.0", "2.0.0"), entry("b", "2.0.0", "2.0.0")], pkg);
  assert.deepEqual(plan, { safe: [], held: [] });
});

test("empty input gives empty arrays", () => {
  assert.deepEqual(planDeps([], {}), { safe: [], held: [] });
});

test("parseOutdated handles empty and bad text", () => {
  assert.deepEqual(parseOutdated(""), []);
  assert.deepEqual(parseOutdated("  \n"), []);
  assert.deepEqual(parseOutdated("{}"), []);
  assert.throws(() => parseOutdated("not json"), /^Error: pnpm outdated output is not valid/);
  assert.throws(() => parseOutdated("[]"), /^Error: pnpm outdated output is not valid/);
  assert.throws(() => parseOutdated("null"), /^Error: pnpm outdated output is not valid/);
  assert.throws(() => parseOutdated("42"), /^Error: pnpm outdated output is not valid/);
});

test("warning lines before the JSON are skipped", () => {
  // The warning line is made up in the shape pnpm prints.
  assert.deepEqual(
    parseOutdated("[WARN] Request took 12000ms: https://registry.npmjs.org/react\n" + OUTDATED_TEXT),
    parseOutdated(OUTDATED_TEXT)
  );
});

test("two warning lines and a blank line before the JSON are skipped", () => {
  // The warning lines are made up in the shape pnpm prints.
  assert.deepEqual(
    parseOutdated("[WARN] Request took 12000ms: https://registry.npmjs.org/react\n[WARN] Request took 9000ms: https://registry.npmjs.org/next\n\n" + OUTDATED_TEXT),
    parseOutdated(OUTDATED_TEXT)
  );
});

test("parseOutdated skips entries without current or latest", () => {
  const text = JSON.stringify({
    a: { current: "1.0.0", dependencyType: "dependencies" },
    b: { latest: "1.0.0" },
    c: { current: "1.0.0", latest: "1.0.1", dependencyType: "devDependencies" }
  });
  assert.deepEqual(parseOutdated(text), [entry("c", "1.0.0", "1.0.1", "devDependencies")]);
});

test("observeDeps reads the outdated output and package.json", async () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, "package.json"), SPOOL_PACKAGE_TEXT);
    const fake = createFakeExec([{ match: (cmd) => cmd === "pnpm", result: { code: 1, stdout: OUTDATED_TEXT } }]);
    const plan = await observeDeps(fake.exec, { cloneDir: dir });
    assert.equal(plan.safe.length, 8);
    assert.equal(plan.held.length, 5);
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0]?.cmd, "pnpm");
    assert.deepEqual(fake.calls[0]?.args, ["outdated", "--json"]);
    assert.equal(fake.calls[0]?.options?.cwd, dir);
    assert.equal(fake.calls[0]?.options?.timeoutMs, 120_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("observeDeps gives empty arrays when nothing is outdated", async () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, "package.json"), SPOOL_PACKAGE_TEXT);
    const fake = createFakeExec([{ match: () => true, result: { code: 0, stdout: "" } }]);
    assert.deepEqual(await observeDeps(fake.exec, { cloneDir: dir, timeoutMs: 5 }), { safe: [], held: [] });
    assert.equal(fake.calls[0]?.options?.timeoutMs, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("observeDeps throws on another exit code", async () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, "package.json"), SPOOL_PACKAGE_TEXT);
    const stderr = "x".repeat(400) + "registry unreachable";
    const fake = createFakeExec([{ match: () => true, result: { code: 2, stderr } }]);
    await assert.rejects(observeDeps(fake.exec, { cloneDir: dir }), (error: Error) => {
      assert.match(error.message, /code 2/);
      assert.ok(error.message.endsWith(stderr.slice(-300)));
      assert.ok(!error.message.includes("x".repeat(300) + "x"));
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("observeDeps throws on a timeout", async () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, "package.json"), SPOOL_PACKAGE_TEXT);
    const fake = createFakeExec([{ match: () => true, result: { code: 124, timedOut: true, stderr: "slow" } }]);
    await assert.rejects(observeDeps(fake.exec, { cloneDir: dir }), /timed out with code 124: slow/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
