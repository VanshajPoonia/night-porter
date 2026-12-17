import { commitFile, gitIn, makeCloneFixture } from "./support/git-repo.ts";
import type { CloneFixture } from "./support/git-repo.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import {
  commitMessage,
  commitStaged,
  findJobCommit,
  parseNumstatZ,
  prepareNightBranch,
  rebuildBranch,
  stageAll
} from "../src/jobs/clone.ts";
import type { CloneOptions } from "../src/jobs/clone.ts";
import { createCompositeExec } from "./support/composite-exec.ts";
import type { CompositeExec } from "./support/composite-exec.ts";
import { createFakeExec } from "./support/fake-exec.ts";

const NIGHT = "2026-12-18";
const BRANCH = `nightshift/${NIGHT}`;
const ID = "docs-drift/routes-1a2b3c4d";
const IDENTITY_ENV = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"];

interface Setup {
  fixture: CloneFixture;
  composite: CompositeExec;
  opts: CloneOptions;
}

function setup(tmp: string): Setup {
  const fixture = makeCloneFixture(tmp);
  const cfg = loadConfig({ env: { NP_HOME: tmp, NP_RUNS_DIR: join(tmp, "runs") } });
  const fake = createFakeExec([{ match: (cmd) => cmd === "pnpm", result: { code: 0 } }]);
  const composite = createCompositeExec(fake);
  const env = { PATH: process.env.PATH, HOME: tmp };
  return { fixture, composite, opts: { cfg, exec: composite.exec, env } };
}

async function withSetup(body: (s: Setup) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const s = setup(tmp);
    await prepareNightBranch(s.opts, NIGHT);
    await body(s);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function write(cloneDir: string, path: string, data: string | Buffer): void {
  const full = join(cloneDir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
}

function trailerCommit(cloneDir: string, path: string, text: string, name: string): string {
  return commitFile(cloneDir, path, text, commitMessage({ title: name, id: `job/${name}`, lines: [] }));
}

test("stageAll counts added, changed, deleted and binary files", async () => {
  await withSetup(async (s) => {
    const { cloneDir } = s.fixture;
    write(cloneDir, "src/new.ts", "one\ntwo\nthree\n");
    write(cloneDir, "README.md", "# Spool\n\n| Route | What it does |\n| --- | --- |\n| `/` | Home page |\n| `/board` | The board |\n");
    rmSync(join(cloneDir, "src/lib/a.ts"));
    write(cloneDir, "img.bin", Buffer.from([0, 1, 2, 0]));
    write(cloneDir, "docs/with space.md", "hi\n");
    const entries = await stageAll(s.opts);
    const byPath = new Map(entries.map((entry) => [entry.path, entry]));
    assert.equal(entries.length, 5);
    assert.deepEqual(byPath.get("src/new.ts"), { path: "src/new.ts", added: 3, deleted: 0, binary: false });
    assert.deepEqual(byPath.get("README.md"), { path: "README.md", added: 1, deleted: 1, binary: false });
    assert.deepEqual(byPath.get("src/lib/a.ts"), { path: "src/lib/a.ts", added: 0, deleted: 1, binary: false });
    assert.deepEqual(byPath.get("img.bin"), { path: "img.bin", added: 0, deleted: 0, binary: true });
    assert.deepEqual(byPath.get("docs/with space.md"), { path: "docs/with space.md", added: 1, deleted: 0, binary: false });
  });
});

test("parseNumstatZ handles an empty diff", () => {
  assert.deepEqual(parseNumstatZ(""), []);
});

test("commitMessage builds subject, body and trailer", () => {
  const title = `${"a".repeat(60)}\n${"b".repeat(40)}`;
  const text = commitMessage({ title, id: ID, lines: ["first\nline", "second"] });
  const subject = text.split("\n")[0];
  assert.equal(subject.length, 72);
  assert.ok(!subject.includes("\n"));
  assert.ok(text.includes("\n\nfirst line\nsecond\n\n"));
  assert.ok(text.endsWith(`\n\nNightshift-Job: ${ID}\n`));
  for (const id of ["", "docs drift/x", "Docs/x", "docs-drift/a\nb", "docs-drift/"]) {
    assert.throws(() => commitMessage({ title: "t", id, lines: [] }), /bad job id/);
  }
});

test("commitStaged commits unsigned with the trailer last", async () => {
  await withSetup(async (s) => {
    const { cloneDir } = s.fixture;
    write(cloneDir, "src/lib/b.ts", "export const b = 2;\n");
    await stageAll(s.opts);
    const sha = await commitStaged(s.opts, commitMessage({ title: "Add b", id: ID, lines: ["why"] }));
    assert.equal(sha, gitIn(cloneDir, "rev-parse", "HEAD").trim());
    assert.ok(gitIn(cloneDir, "log", "-1", "--format=%B").trim().endsWith(`Nightshift-Job: ${ID}`));
    const call = s.composite.calls.find((c) => c.cmd === "git" && c.args.includes("commit"));
    assert.ok(call?.args.includes("commit.gpgsign=false"));
    assert.ok(call?.args.includes("--no-verify"));
    assert.ok(call?.args.includes("-F"));
  });
});

test("commitStaged uses the given identity", async () => {
  const saved = IDENTITY_ENV.map((key) => [key, process.env[key]] as const);
  for (const key of IDENTITY_ENV) delete process.env[key];
  try {
    await withSetup(async (s) => {
      write(s.fixture.cloneDir, "src/lib/b.ts", "export const b = 2;\n");
      await stageAll(s.opts);
      const identity = { name: "Night Porter", email: "night-porter@example.invalid" };
      await commitStaged(s.opts, commitMessage({ title: "Add b", id: ID, lines: [] }), identity);
      assert.equal(gitIn(s.fixture.cloneDir, "log", "-1", "--format=%an").trim(), "Night Porter");
    });
  } finally {
    for (const [key, value] of saved) if (value !== undefined) process.env[key] = value;
  }
});

test("the fixture commits without any identity in the environment", () => {
  const keys = [...IDENTITY_ENV, "GIT_CONFIG_SYSTEM"];
  const saved = keys.map((key) => [key, process.env[key]] as const);
  for (const key of IDENTITY_ENV) delete process.env[key];
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  const tmp = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const fixture = makeCloneFixture(tmp);
    assert.equal(gitIn(fixture.cloneDir, "log", "-1", "--format=%an").trim(), "Night Porter Test");
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("findJobCommit finds a commit made by commitStaged", async () => {
  await withSetup(async (s) => {
    const { cloneDir, baseSha } = s.fixture;
    write(cloneDir, "src/lib/b.ts", "export const b = 2;\n");
    await stageAll(s.opts);
    await commitStaged(s.opts, commitMessage({ title: "Add b", id: ID, lines: [] }));
    assert.equal(await findJobCommit(s.opts, baseSha, ID), gitIn(cloneDir, "rev-parse", "HEAD").trim());
  });
});

test("rebuildBranch drops the middle commit and keeps the order", async () => {
  await withSetup(async (s) => {
    const { cloneDir, baseSha } = s.fixture;
    const shaA = trailerCommit(cloneDir, "a.txt", "a\n", "a");
    trailerCommit(cloneDir, "b.txt", "b\n", "b");
    const shaC = trailerCommit(cloneDir, "c.txt", "c\n", "c");
    const result = await rebuildBranch(s.opts, NIGHT, baseSha, [shaA, shaC]);
    assert.equal(result.kept.length, 2);
    assert.deepEqual(result.conflicted, []);
    const subjects = gitIn(cloneDir, "log", "--reverse", "--format=%s", `${baseSha}..HEAD`).trim().split("\n");
    assert.deepEqual(subjects, ["a", "c"]);
    assert.equal(existsSync(join(cloneDir, "b.txt")), false);
    assert.equal(await findJobCommit(s.opts, baseSha, "job/a"), result.kept[0]);
    assert.equal(await findJobCommit(s.opts, baseSha, "job/c"), result.kept[1]);
    assert.equal(result.tip, gitIn(cloneDir, "rev-parse", "HEAD").trim());
    assert.equal(gitIn(cloneDir, "rev-parse", "--abbrev-ref", "HEAD").trim(), BRANCH);
  });
});

test("rebuildBranch skips a commit that no longer applies", async () => {
  await withSetup(async (s) => {
    const { cloneDir, baseSha } = s.fixture;
    const shaA = trailerCommit(cloneDir, "f.txt", "a\n", "a");
    trailerCommit(cloneDir, "f.txt", "a\nx\n", "b");
    const shaC = trailerCommit(cloneDir, "f.txt", "a\ny\n", "c");
    const result = await rebuildBranch(s.opts, NIGHT, baseSha, [shaA, shaC]);
    assert.equal(result.kept.length, 1);
    assert.deepEqual(result.conflicted, [shaC]);
    assert.equal(gitIn(cloneDir, "status", "--porcelain").trim(), "");
    assert.equal(existsSync(join(cloneDir, ".git", "CHERRY_PICK_HEAD")), false);
    assert.equal(gitIn(cloneDir, "rev-parse", "HEAD").trim(), result.kept[0]);
    assert.equal(result.tip, result.kept[0]);
    const installs = s.composite.calls.filter((call) => call.cmd === "pnpm");
    assert.deepEqual(installs[installs.length - 1].args, ["install", "--frozen-lockfile"]);
  });
});
