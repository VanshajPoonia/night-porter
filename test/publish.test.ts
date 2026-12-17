import { gitIn } from "./support/git-repo.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { runJob } from "../src/jobs/runJob.ts";
import type { PlannedJob } from "../src/jobs/runJob.ts";
import { latestByJob, readJobs, readTip } from "../src/journal.ts";
import { Refused, assertAllowed, originMatches, prBody, prPath, publishRound, pushesPath } from "../src/publish.ts";
import type { PrRecord, PublishInput, PublishResult, PushRecord } from "../src/publish.ts";
import { readJsonFile, writeJsonAtomic } from "../src/statefiles.ts";
import { createJobHarness, docsCandidate } from "./support/job-harness.ts";
import type { JobHarness, JobHarnessOptions } from "./support/job-harness.ts";
import { createRemoteFake } from "./support/remote-fake.ts";
import type { RemoteFake } from "./support/remote-fake.ts";

const REPO = "VanshajPoonia/spool";
const BRANCH = "nightshift/2026-12-18";
const PR_URL = "https://github.com/VanshajPoonia/spool/pull/12";

interface Rig {
  h: JobHarness;
  remote: RemoteFake;
}

async function withRig(body: (rig: Rig) => Promise<void>, options?: JobHarnessOptions): Promise<void> {
  const h = await createJobHarness(options);
  try {
    await body({ h, remote: createRemoteFake(h.exec) });
  } finally {
    h.cleanup();
  }
}

// Runs one docs job per route, each writing its own file so a later replay never conflicts.
async function runNotes(h: JobHarness, round: number, routes: string[]): Promise<PlannedJob[]> {
  const jobs = routes.map((route) => docsCandidate([route]));
  h.writePlan(round, jobs);
  for (const [index, route] of routes.entries()) {
    const file = `note-${round}-${index}.md`;
    h.tirion.queue.push({ edit: (dir) => writeFileSync(join(dir, file), `${route}\n`) });
  }
  for (let slot = 1; slot <= jobs.length; slot += 1) await runJob(h.ctx(round), slot);
  return jobs;
}

function keepAll(jobs: PlannedJob[]): string {
  return JSON.stringify({ verdicts: jobs.map((job) => ({ id: job.id, keep: true, reason: "fine" })) });
}

function inputFor({ h, remote }: Rig, round: number, verdictAnswer: unknown): PublishInput {
  const env = { PATH: process.env.PATH, HOME: h.tmp };
  return { cfg: h.cfg, night: h.night, round, exec: remote.exec, scrubber: h.scrubber, log: h.log, verdictAnswer, env };
}

function publish(rig: Rig, round: number, verdictAnswer: unknown = "{}"): Promise<PublishResult> {
  return publishRound(inputFor(rig, round, verdictAnswer));
}

function head(h: JobHarness): string {
  return gitIn(h.fixture.cloneDir, "rev-parse", "HEAD").trim();
}

function pushCalls(remote: RemoteFake) {
  return remote.calls.filter((call) => call.cmd === "git" && call.args.includes("push"));
}

function ghCalls(remote: RemoteFake) {
  return remote.calls.filter((call) => call.cmd === "gh");
}

function remoteCalls(remote: RemoteFake) {
  return remote.calls.filter((call) => call.cmd === "gh" || call.args.includes("push") || call.args.includes("ls-remote"));
}

function runLog(h: JobHarness): string {
  return readFileSync(h.log.paths.log, "utf8");
}

function answerNewPr(remote: RemoteFake): void {
  remote.gh.push({ stdout: "[]" }, { stdout: `${PR_URL}\n` });
}

test("assertAllowed refuses everything but the night branch of the target", () => {
  const cfg = loadConfig({ env: { NP_HOME: join(tmpdir(), "night-porter-unused") } });
  const badBranches = [
    "main",
    "master",
    "nightshift/../main",
    "feature/x",
    "nightshift/2026-12-18-dry",
    "nightshift/2026-12-18 ",
    "nightshift/2026-12-18\nmain",
    "refs/heads/nightshift/2026-12-18",
    "nightshift/26-12-18"
  ];
  for (const branch of badBranches) {
    assert.throws(() => assertAllowed(REPO, branch, cfg), Refused, branch);
  }
  const badRepos = ["VanshajPoonia/night-porter", "vanshajpoonia/spool", "VanshajPoonia/spool.git", "Someone/spool"];
  for (const repo of badRepos) {
    assert.throws(() => assertAllowed(repo, BRANCH, cfg), Refused, repo);
  }
  assert.doesNotThrow(() => assertAllowed(REPO, BRANCH, cfg));
  assert.doesNotThrow(() => assertAllowed(REPO, `${BRANCH}-demo`, cfg));
  assert.equal(new Refused("x").name, "Refused");
});

test("a refused branch makes no push and no gh call", async () => {
  const editTarget = (json: Record<string, unknown>): void => {
    json.branchPrefix = "feature/";
  };
  await withRig(async (rig) => {
    const jobs = await runNotes(rig.h, 1, ["/a"]);
    const result = await publish(rig, 1, keepAll(jobs));
    assert.match(result.refused ?? "", /is not a night branch/);
    assert.equal(result.pushed, false);
    assert.equal(remoteCalls(rig.remote).length, 0);
    assert.match(runLog(rig.h), /publish refused: /);
  }, { editTarget });
});

test("originMatches accepts only the target repo on GitHub", () => {
  const good = [
    "https://github.com/VanshajPoonia/spool.git",
    "https://github.com/VanshajPoonia/spool",
    "git@github.com:VanshajPoonia/spool.git",
    "ssh://git@github.com/VanshajPoonia/spool.git"
  ];
  for (const url of good) assert.equal(originMatches(url, REPO), true, url);
  const bad = ["https://github.com/someone/spool.git", "https://github.com/VanshajPoonia/spool-fork.git", "https://gitlab.com/VanshajPoonia/spool.git"];
  for (const url of bad) assert.equal(originMatches(url, REPO), false, url);
});

test("a clone whose origin is another repo pushes nothing", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    remote.origin = "https://github.com/someone/spool.git";
    const result = await publish(rig, 1, keepAll(jobs));
    assert.match(result.refused ?? "", /is not/);
    assert.equal(result.pushed, false);
    assert.equal(pushCalls(remote).length, 0);
    assert.equal(ghCalls(remote).length, 0);
    assert.match(runLog(h), /publish refused: /);
  });
});

test("a dry night publishes nothing", async () => {
  await withRig(async (rig) => {
    const jobs = await runNotes(rig.h, 1, ["/a"]);
    const result = await publish(rig, 1, keepAll(jobs));
    assert.equal(result.pushNote, "dry night");
    assert.equal(remoteCalls(rig.remote).length, 0);
    assert.match(runLog(rig.h), /dry run: publish skipped/);
  }, { night: "2026-12-18-dry" });
});

test("the first push leases on an absent branch and opens one draft PR", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    answerNewPr(remote);
    const result = await publish(rig, 1, keepAll(jobs));
    assert.equal(result.pushed, true);
    assert.equal(result.inspector, "ok");
    const pushes = pushCalls(remote);
    assert.equal(pushes.length, 1);
    assert.deepEqual(pushes[0].args, ["push", `--force-with-lease=refs/heads/${BRANCH}:`, "origin", `HEAD:refs/heads/${BRANCH}`]);
    const records = readJsonFile<PushRecord[]>(pushesPath(h.dir)) ?? [];
    assert.deepEqual(records.map((record) => record.sha), [head(h)]);
    const calls = ghCalls(remote);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args.slice(0, 2), ["pr", "list"]);
    assert.deepEqual(calls[1].args.slice(0, 2), ["pr", "create"]);
    const create = calls[1].args;
    assert.ok(create.includes("--draft"));
    assert.equal(create[create.indexOf("--base") + 1], "main");
    assert.equal(create[create.indexOf("--head") + 1], BRANCH);
    assert.equal(create[create.indexOf("-R") + 1], REPO);
    assert.deepEqual(readJsonFile<PrRecord>(prPath(h.dir)), { number: 12, url: PR_URL });
    assert.deepEqual(result.pr, { number: 12, url: PR_URL });
  });
});

test("the next push leases on the last pushed sha and edits the PR", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const first = await runNotes(h, 1, ["/a"]);
    answerNewPr(remote);
    await publish(rig, 1, keepAll(first));
    const firstSha = head(h);
    const second = await runNotes(h, 2, ["/b"]);
    remote.gh.push({ stdout: JSON.stringify([{ number: 12, url: PR_URL }]) }, {});
    const result = await publish(rig, 2, keepAll(second));
    assert.equal(result.pushed, true);
    const pushes = pushCalls(remote);
    assert.equal(pushes.length, 2);
    assert.equal(pushes[1].args[1], `--force-with-lease=refs/heads/${BRANCH}:${firstSha}`);
    const edits = ghCalls(remote).filter((call) => call.args[1] === "edit");
    const creates = ghCalls(remote).filter((call) => call.args[1] === "create");
    assert.equal(edits.length, 1);
    assert.equal(edits[0].args[2], "12");
    assert.equal(creates.length, 1);
    const body = readFileSync(join(h.dir, "round-02", "pr-body.md"), "utf8");
    assert.ok(body.includes(second[0].title));
    assert.ok(body.includes(first[0].title));
  });
});

test("no new commit means no push and no gh call", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    answerNewPr(remote);
    await publish(rig, 1, keepAll(jobs));
    const before = remoteCalls(remote).length;
    const result = await publish(rig, 1, keepAll(jobs));
    assert.equal(result.pushNote, "nothing new to push");
    assert.equal(result.pushed, false);
    assert.equal(remoteCalls(remote).length, before);
    assert.deepEqual(result.pr, { number: 12, url: PR_URL });
  });
});

test("no commit at all means no push", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    h.writePlan(1, [docsCandidate(["/a"])]);
    h.tirion.queue.push({});
    await runJob(h.ctx(1), 1);
    assert.equal(readJobs(h.dir).at(-1)?.status, "failed");
    const result = await publish(rig, 1, "{}");
    assert.equal(result.pushNote, "no commits on the branch yet");
    assert.equal(result.inspector, "none");
    assert.equal(remoteCalls(remote).length, 0);
    assert.equal(head(h), h.fixture.baseSha);
  });
});

test("the push cap holds", async () => {
  const editTarget = (json: Record<string, unknown>): void => {
    const limits = json.limits as Record<string, unknown>;
    limits.maxPushesPerNight = 1;
  };
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const earlier: PushRecord[] = [{ sha: "a".repeat(40), at: "2026-12-18T20:00:00.000Z" }];
    writeJsonAtomic(pushesPath(h.dir), earlier);
    writeJsonAtomic(prPath(h.dir), { number: 12, url: PR_URL });
    const jobs = await runNotes(h, 1, ["/a"]);
    const result = await publish(rig, 1, keepAll(jobs));
    assert.equal(remoteCalls(remote).length, 0);
    assert.equal(result.pushed, false);
    assert.match(result.pushNote ?? "", /push cap of 1 reached/);
  }, { editTarget });
});

test("a push that landed before a restart is recorded once", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    const tip = head(h);
    remote.push.push({ code: 1, stderr: "stale info" });
    remote.lsRemote.push({ stdout: `${tip}\trefs/heads/${BRANCH}\n` });
    answerNewPr(remote);
    const result = await publish(rig, 1, keepAll(jobs));
    assert.equal(pushCalls(remote).length, 1);
    assert.equal(result.pushed, true);
    const records = readJsonFile<PushRecord[]>(pushesPath(h.dir)) ?? [];
    assert.deepEqual(records.map((record) => record.sha), [tip]);
    assert.match(runLog(h), /push already landed before a restart, recorded/);
  });
});

test("a failed push that did not land records nothing", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    remote.push.push({ code: 1, stderr: "one\ntwo\nthree\nfour\n" });
    remote.lsRemote.push({ stdout: "" });
    const result = await publish(rig, 1, keepAll(jobs));
    assert.equal(result.pushed, false);
    assert.equal(result.pushNote, "push failed: two | three | four");
    assert.equal(readJsonFile<PushRecord[]>(pushesPath(h.dir)), null);
    assert.equal(ghCalls(remote).length, 0);
  });
});

test("a PR that already exists is edited, not created twice", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    remote.gh.push(
      { stdout: "[]" },
      { code: 1, stderr: `a pull request for branch "${BRANCH}" already exists` },
      { stdout: JSON.stringify([{ number: 12, url: PR_URL }]) },
      {}
    );
    const result = await publish(rig, 1, keepAll(jobs));
    const calls = ghCalls(remote);
    assert.equal(calls.filter((call) => call.args[1] === "create").length, 1);
    assert.equal(calls.filter((call) => call.args[1] === "edit").length, 1);
    assert.deepEqual(result.pr, { number: 12, url: PR_URL });
  });
});

test("a gh failure sets no PR record and is retried next round", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    remote.gh.push({ stdout: "[]" }, { code: 1, stderr: "boom" });
    const result = await publish(rig, 1, keepAll(jobs));
    assert.equal(result.pr, null);
    assert.equal(readJsonFile<PrRecord>(prPath(h.dir)), null);
    answerNewPr(remote);
    const again = await publish(rig, 1, keepAll(jobs));
    assert.equal(again.pushNote, "nothing new to push");
    assert.deepEqual(again.pr, { number: 12, url: PR_URL });
  });
});

test("the Inspector's drop takes the commit off the branch", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a", "/b"]);
    const oldHead = head(h);
    const answer = JSON.stringify({
      verdicts: [
        { id: jobs[0].id, keep: false, reason: "touches too much" },
        { id: jobs[1].id, keep: true, reason: "fine" }
      ]
    });
    answerNewPr(remote);
    const result = await publish(rig, 1, answer);
    assert.deepEqual(result.dropped, [{ id: jobs[0].id, reason: "touches too much" }]);
    const messages = gitIn(h.fixture.cloneDir, "log", "--format=%B", `${h.fixture.baseSha}..HEAD`);
    assert.ok(messages.includes(`Nightshift-Job: ${jobs[1].id}`));
    assert.ok(!messages.includes(`Nightshift-Job: ${jobs[0].id}`));
    const latest = latestByJob(readJobs(h.dir));
    assert.equal(latest.get(jobs[0].id)?.status, "dropped");
    assert.equal(latest.get(jobs[0].id)?.reason, "Inspector: touches too much");
    assert.equal(latest.get(jobs[1].id)?.status, "committed");
    assert.equal(latest.get(jobs[1].id)?.sha, head(h));
    assert.notEqual(head(h), oldHead);
    assert.equal(readTip(h.dir), head(h));
    const records = readJsonFile<PushRecord[]>(pushesPath(h.dir)) ?? [];
    assert.deepEqual(records.map((record) => record.sha), [head(h)]);
    assert.match(runLog(h), /inspector dropped /);
  });
});

test("a garbage Inspector answer keeps every green job", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    const oldHead = head(h);
    answerNewPr(remote);
    const result = await publish(rig, 1, "I could not decide");
    assert.equal(result.inspector, "fallback");
    assert.ok(result.inspectorNote?.startsWith("Inspector gave no usable answer"));
    assert.deepEqual(result.dropped, []);
    assert.equal(head(h), oldHead);
    assert.equal(latestByJob(readJobs(h.dir)).get(jobs[0].id)?.status, "committed");
  });
});

test("prBody lists the jobs or says none yet", () => {
  assert.match(prBody("2026-12-18", []), /- none yet/);
  const job = docsCandidate(["/a"]);
  const record = {
    ...job,
    night: "2026-12-18",
    round: 1,
    slot: 1,
    status: "committed" as const,
    reason: null,
    sha: "b".repeat(40),
    checks: [{ name: "lint", status: "ok" as const, code: 0, ms: 1, tail: "" }],
    diff: null,
    tirion: null,
    why: null,
    startedAt: "x",
    endedAt: "y"
  };
  assert.ok(prBody("2026-12-18", [record]).includes(`- ${job.title} (\`${job.id}\`), checks: lint ok`));
});

test("the PR body is written under the round folder", async () => {
  await withRig(async (rig) => {
    const { h, remote } = rig;
    const jobs = await runNotes(h, 1, ["/a"]);
    answerNewPr(remote);
    await publish(rig, 1, keepAll(jobs));
    const create = ghCalls(remote)[1].args;
    assert.equal(create[create.indexOf("--body-file") + 1], join(h.dir, "round-01", "pr-body.md"));
    assert.match(readFileSync(join(h.dir, "round-01", "pr-body.md"), "utf8"), /^Night Porter made this draft pull request/);
  });
});
