import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createScrubber } from "../src/scrub.ts";
import { readJsonFile, readJsonLines, writeJsonAtomic } from "../src/statefiles.ts";

const SECRET = "planted-secret-123456";
const HOME = "/home/fake-user";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "night-porter-"));
}

test("writeJsonAtomic then readJsonFile gives the value back with no temp file left", () => {
  const dir = tempDir();
  try {
    const folder = join(dir, "nested");
    const path = join(folder, "value.json");
    writeJsonAtomic(path, { a: 1, b: [2] });
    assert.deepEqual(readJsonFile(path), { a: 1, b: [2] });
    assert.equal(readFileSync(path, "utf8"), '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}\n');
    assert.deepEqual(readdirSync(folder), ["value.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeJsonAtomic masks secrets and the home path when given a scrubber", () => {
  const dir = tempDir();
  try {
    const scrubber = createScrubber({ env: { SONAR_TOKEN: SECRET }, home: HOME });
    const path = join(dir, "masked.json");
    writeJsonAtomic(path, { note: `token ${SECRET} at ${HOME}/x` }, scrubber);
    assert.deepEqual(readJsonFile(path), { note: "token [secret] at ~/x" });
    assert.ok(!readFileSync(path, "utf8").includes(SECRET));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readJsonFile is null for a missing path and throws with the path for bad JSON", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "missing.json");
    assert.equal(readJsonFile(path), null);
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{nope");
    assert.throws(() => readJsonFile(broken), (error: unknown) => error instanceof Error && error.message.includes(broken));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readJsonLines skips blank lines and a torn last line", () => {
  const dir = tempDir();
  try {
    assert.deepEqual(readJsonLines(join(dir, "missing.jsonl")), []);
    const path = join(dir, "torn.jsonl");
    writeFileSync(path, '{"a":1}\n\n{"a":2}\n{"a":\n');
    assert.deepEqual(readJsonLines(path), [{ a: 1 }, { a: 2 }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readJsonLines throws with the line number for a bad line that is not last", () => {
  const dir = tempDir();
  try {
    const path = join(dir, "bad.jsonl");
    writeFileSync(path, '{"a":1}\noops\n{"a":2}\n');
    assert.throws(() => readJsonLines(path), (error: unknown) => error instanceof Error && error.message.includes("line 2"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
