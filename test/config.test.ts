import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { ConfigError, assertInsideClone, assertNightId, isDryNight, loadConfig, nightBranch, nightDir, runDir, shiftLockPath } from "../src/config.ts";

const realTargetPath = fileURLToPath(new URL("../config/target.json", import.meta.url));
const realSettingsPath = fileURLToPath(new URL("../config/tirion-night.toml", import.meta.url));

function expectConfigError(run: () => unknown, message: string): void {
  assert.throws(run, (error: unknown) => error instanceof ConfigError && error.message === message);
}

function targetWithEdit(dir: string, edit: (json: Record<string, unknown>) => void): string {
  const json = JSON.parse(readFileSync(realTargetPath, "utf8")) as Record<string, unknown>;
  edit(json);
  const path = join(dir, "target.json");
  writeFileSync(path, JSON.stringify(json));
  return path;
}

function limitsOf(json: Record<string, unknown>): Record<string, unknown> {
  return json.limits as Record<string, unknown>;
}

test("loadConfig derives every path from the real target file and NP_HOME", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const cfg = loadConfig({ env: { NP_HOME: dir } });
    assert.equal(cfg.target.repo, "VanshajPoonia/spool");
    assert.equal(cfg.target.limits.maxFiles, 12);
    assert.equal(cfg.npHome, dir);
    assert.equal(cfg.cloneDir, join(dir, "spool"));
    assert.equal(cfg.stateDir, join(dir, "state"));
    assert.equal(cfg.tirionBin, join(homedir(), ".local", "bin", "tirion"));
    assert.equal(cfg.tirionSettingsPath, realSettingsPath);
    assert.equal(cfg.tirionKeyEnv, "NP_ANTHROPIC_API_KEY");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig uses NP_TIRION_BIN when it is set", () => {
  const cfg = loadConfig({ env: { NP_HOME: "/tmp/np-home", NP_TIRION_BIN: "/opt/tirion" } });
  assert.equal(cfg.tirionBin, "/opt/tirion");
});

test("loadConfig falls back to the home directory defaults when NP_HOME and NP_TIRION_BIN are unset", () => {
  const cfg = loadConfig({ env: {} });
  const npHome = join(homedir(), "nightshift-work");
  assert.equal(cfg.npHome, npHome);
  assert.equal(cfg.cloneDir, join(npHome, "spool"));
  assert.equal(cfg.stateDir, join(npHome, "state"));
  assert.equal(cfg.tirionBin, join(homedir(), ".local", "bin", "tirion"));
});

test("loadConfig rejects each invalid target field with a message naming it", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const load = (path: string) => () => loadConfig({ env: { NP_HOME: dir }, targetPath: path });

    const missingRepo = targetWithEdit(dir, (json) => delete json.repo);
    expectConfigError(load(missingRepo), "repo must be a non-empty string");

    const badRepo = targetWithEdit(dir, (json) => (json.repo = "spool"));
    expectConfigError(load(badRepo), "repo must be owner/name");

    const badPrefix = targetWithEdit(dir, (json) => (json.branchPrefix = "nightshift"));
    expectConfigError(load(badPrefix), "branchPrefix must end in /");

    const stringMaxFiles = targetWithEdit(dir, (json) => (limitsOf(json).maxFiles = "12"));
    expectConfigError(load(stringMaxFiles), "limits.maxFiles must be a positive integer");

    const zeroMaxFiles = targetWithEdit(dir, (json) => (limitsOf(json).maxFiles = 0));
    expectConfigError(load(zeroMaxFiles), "limits.maxFiles must be a positive integer");

    const zeroTirionCap = targetWithEdit(dir, (json) => (limitsOf(json).tirionCapUsd = 0));
    expectConfigError(load(zeroTirionCap), "limits.tirionCapUsd must be a positive number");

    const negativeNightCap = targetWithEdit(dir, (json) => (limitsOf(json).nightCapUsd = -1));
    expectConfigError(load(negativeNightCap), "limits.nightCapUsd must be a positive number");

    const missingLimits = targetWithEdit(dir, (json) => delete json.limits);
    expectConfigError(load(missingLimits), "limits must be an object");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig reads commitIdentity and defaults it to null", () => {
  assert.deepEqual(loadConfig({ env: {} }).target.commitIdentity, { name: "Night Porter", email: "74147463+VanshajPoonia@users.noreply.github.com" });
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const load = (path: string) => () => loadConfig({ env: { NP_HOME: dir }, targetPath: path });
    const missing = targetWithEdit(dir, (json) => delete json.commitIdentity);
    assert.equal(load(missing)().target.commitIdentity, null);
    const emptyName = targetWithEdit(dir, (json) => (json.commitIdentity = { name: " ", email: "a@example.invalid" }));
    expectConfigError(load(emptyName), "commitIdentity.name must not be empty");
    const noAt = targetWithEdit(dir, (json) => (json.commitIdentity = { name: "Night Porter", email: "nobody.example.invalid" }));
    expectConfigError(load(noAt), "commitIdentity.email must contain @");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig reads docsDrift.ignoreRoutes and defaults it to an empty list", () => {
  assert.deepEqual(loadConfig({ env: {} }).target.docsDrift.ignoreRoutes, ["/v/[variant]"]);
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const load = (path: string) => () => loadConfig({ env: { NP_HOME: dir }, targetPath: path });
    const missing = targetWithEdit(dir, (json) => delete json.docsDrift);
    assert.deepEqual(load(missing)().target.docsDrift.ignoreRoutes, []);
    const notObject = targetWithEdit(dir, (json) => (json.docsDrift = 5));
    expectConfigError(load(notObject), "docsDrift must be an object");
    const notList = targetWithEdit(dir, (json) => (json.docsDrift = { ignoreRoutes: "x" }));
    expectConfigError(load(notList), "docsDrift.ignoreRoutes must be an array of strings");
    const noSlash = targetWithEdit(dir, (json) => (json.docsDrift = { ignoreRoutes: ["v"] }));
    expectConfigError(load(noSlash), "docsDrift.ignoreRoutes entries must start with /");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("assertNightId accepts plain, dry and demo nights and rejects anything else", () => {
  assert.equal(assertNightId("2026-12-18"), "2026-12-18");
  assert.equal(assertNightId("2026-12-18-dry"), "2026-12-18-dry");
  assert.equal(assertNightId("2026-12-18-demo"), "2026-12-18-demo");
  for (const bad of ["../x", "2026-12-18/x", "today", ""]) {
    assert.throws(() => assertNightId(bad), ConfigError, `${JSON.stringify(bad)} should be rejected`);
  }
});

test("nightDir puts the night under stateDir and rejects a bad night id", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const cfg = loadConfig({ env: { NP_HOME: dir } });
    assert.equal(nightDir(cfg, "2026-12-18-dry"), join(dir, "state", "2026-12-18-dry"));
    assert.throws(() => nightDir(cfg, "../x"), ConfigError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shiftLockPath is one file directly under NP_HOME", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    assert.equal(shiftLockPath(loadConfig({ env: { NP_HOME: dir } })), join(dir, "shift.lock"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig sets runsDir from NP_RUNS_DIR or the repo runs folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    assert.equal(loadConfig({ env: { NP_HOME: dir } }).runsDir, fileURLToPath(new URL("../runs", import.meta.url)));
    const runs = join(dir, "runs");
    assert.equal(loadConfig({ env: { NP_HOME: dir, NP_RUNS_DIR: runs } }).runsDir, runs);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runDir, nightBranch and isDryNight use the night id", () => {
  const cfg = loadConfig({ env: { NP_HOME: "/tmp/np-home" } });
  assert.equal(runDir(cfg, "2026-12-18"), join(cfg.runsDir, "2026-12-18"));
  assert.equal(nightBranch(cfg, "2026-12-18"), "nightshift/2026-12-18");
  assert.equal(isDryNight("2026-12-18-dry"), true);
  assert.equal(isDryNight("2026-12-18"), false);
  assert.equal(isDryNight("2026-12-18-demo"), false);
  for (const check of [() => runDir(cfg, "nope"), () => nightBranch(cfg, "nope"), () => isDryNight("nope")]) {
    assert.throws(check, ConfigError);
  }
});

test("assertInsideClone accepts the clone and its children and rejects siblings, escapes and the parent", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const cfg = loadConfig({ env: { NP_HOME: dir } });
    const clone = join(dir, "spool");
    assert.equal(assertInsideClone(cfg, clone), clone);
    assert.equal(assertInsideClone(cfg, join(clone, "src", "index.ts")), join(clone, "src", "index.ts"));
    assert.throws(() => assertInsideClone(cfg, join(dir, "spool-evil")), ConfigError);
    assert.throws(() => assertInsideClone(cfg, join(clone, "..", "spool-evil")), ConfigError);
    assert.throws(() => assertInsideClone(cfg, join(clone, "..")), ConfigError);
    assert.throws(() => assertInsideClone(cfg, dir), ConfigError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
