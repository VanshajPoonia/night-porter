import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createScrubber, SECRET_ENV_NAMES } from "../src/scrub.ts";

const HOME = "/home/porter-tester";
const HEX_SHA = "0123456789abcdef0123456789abcdef01234567";
const HEX_SECRET = "fedcba9876543210fedcba9876543210fedcba98";
const ANTHROPIC_SECRET = "fake-anthropic-key-0001";
const SONAR_SECRET = "fake-sonar-token-0002";
const GITHUB_SECRET = "fake-github-token-0003";

test("each secret name is masked", () => {
  const env: Record<string, string> = {};
  SECRET_ENV_NAMES.forEach((name, i) => (env[name] = `fake-secret-value-${i}`));
  const scrubber = createScrubber({ env, home: HOME });
  for (const name of SECRET_ENV_NAMES) {
    assert.equal(scrubber.text(`value=${env[name]}`), "value=[secret]");
  }
});

test("home path is replaced by ~, also inside a longer path", () => {
  const scrubber = createScrubber({ env: {}, home: HOME });
  assert.equal(scrubber.text(`${HOME}/projects/night-porter/runs`), "~/projects/night-porter/runs");
});

test("createScrubber defaults home to os.homedir()", () => {
  const scrubber = createScrubber({ env: {} });
  assert.equal(scrubber.text(`${homedir()}/x`), "~/x");
});

test("a longer secret containing a shorter one is fully masked", () => {
  const env = { ANTHROPIC_API_KEY: "fake-key-abcdefgh", SONAR_TOKEN: "fake-key" };
  const scrubber = createScrubber({ env, home: HOME });
  assert.equal(scrubber.text("fake-key-abcdefgh and fake-key"), "[secret] and [secret]");
});

test("a short secret value is left untouched", () => {
  const env = { SONAR_TOKEN: "abc" };
  const scrubber = createScrubber({ env, home: HOME });
  assert.equal(scrubber.text("abc"), "abc");
});

test("a configured 40 hex secret is masked while a different 40 hex sha passes", () => {
  const env = { GH_TOKEN: HEX_SECRET };
  const scrubber = createScrubber({ env, home: HOME });
  assert.equal(scrubber.text(`${HEX_SECRET} ${HEX_SHA}`), `[secret] ${HEX_SHA}`);
});

test("unset and empty env values do nothing", () => {
  const env = { ANTHROPIC_API_KEY: undefined, GH_TOKEN: "" };
  const scrubber = createScrubber({ env, home: HOME });
  assert.equal(scrubber.text("nothing to see here"), "nothing to see here");
});

test("json masks a secret in nested objects, arrays and with a double quote", () => {
  const secret = 'fake "quoted" secret';
  const scrubber = createScrubber({ env: { NP_ANTHROPIC_API_KEY: secret }, home: HOME });
  const out = scrubber.json({ a: { b: secret }, list: [secret, 1] });
  assert.equal(out, JSON.stringify({ a: { b: "[secret]" }, list: ["[secret]", 1] }));
});

test("regex special characters in a secret are plain text", () => {
  const scrubber = createScrubber({ env: { SONAR_TOKEN: "a.b*c+d?e" }, home: HOME });
  assert.equal(scrubber.text("a.b*c+d?e and aXbbc"), "[secret] and aXbbc");
});

test("scrubbed files under state/ and runs/ contain no secret or home path", () => {
  const secrets = [ANTHROPIC_SECRET, SONAR_SECRET, GITHUB_SECRET];
  const env = {
    NP_ANTHROPIC_API_KEY: ANTHROPIC_SECRET,
    SONAR_TOKEN: SONAR_SECRET,
    GITHUB_TOKEN: GITHUB_SECRET
  };
  const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const scrubber = createScrubber({ env, home: HOME });
    const files: Record<string, string> = {
      "state/run.json": scrubber.json({
        key: ANTHROPIC_SECRET,
        cwd: `${HOME}/repo`,
        nested: [{ token: GITHUB_SECRET }]
      }),
      "state/plan/step.json": scrubber.json({ token: SONAR_SECRET }),
      "runs/round-1/log.txt": scrubber.text(`using ${secrets.join(" ")} from ${HOME}/night-porter\n`)
    };
    for (const [rel, content] of Object.entries(files)) {
      const path = join(dir, rel);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }

    const written = readdirSync(dir, { recursive: true }).map(String);
    const regular = written.filter((rel) => statSync(join(dir, rel)).isFile());
    assert.equal(regular.length, Object.keys(files).length);
    for (const rel of regular) {
      const content = readFileSync(join(dir, rel), "utf8");
      for (const secret of secrets) assert.equal(content.includes(secret), false, `${rel} holds a secret`);
      assert.equal(content.includes(HOME), false, `${rel} holds the home path`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
