import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { docsCandidate, sonarCandidate } from "./support/job-harness.ts";
import { gitIn, makeCloneFixture } from "./support/git-repo.ts";

const childFile = fileURLToPath(new URL("./support/round-child.ts", import.meta.url));
const NIGHT = "2026-12-18";
const POLL_MS = 25;
const WAIT_MS = 60_000;

interface Effect {
  what: string;
  pid: number;
  clean?: boolean;
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

function readEffects(npHome: string): Effect[] {
  const file = join(npHome, "effects.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Effect);
}

function count(effects: Effect[], what: string): number {
  return effects.filter((effect) => effect.what === what).length;
}

function startChild(npHome: string, mode: string) {
  const child = spawn(process.execPath, [childFile, npHome, mode], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => void (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => void (stderr += chunk.toString()));
  const exited = new Promise<Exit>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return { child, exited, output: () => ({ stdout, stderr }) };
}

function occurrences(text: string, line: string): number {
  return text.split("\n").filter((entry) => entry.trimEnd() === line).length;
}

test("a round killed in job_2 resumes without redoing finished work", { timeout: 120_000 }, async () => {
  const npHome = mkdtempSync(join(tmpdir(), "night-porter-"));
  try {
    const fixture = makeCloneFixture(npHome);
    const roundFolder = join(npHome, "state", NIGHT, "round-01");
    const checkpointFile = join(roundFolder, "checkpoint.json");

    const crashing = startChild(npHome, "crash");
    const started = Date.now();
    while (count(readEffects(npHome), "tirion sonar crash") === 0) {
      if (crashing.child.exitCode !== null || Date.now() - started > WAIT_MS) {
        crashing.child.kill("SIGKILL");
        throw new Error(`the round child never reached job_2: ${crashing.output().stderr}`);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    crashing.child.kill("SIGKILL");
    assert.deepEqual(await crashing.exited, { code: null, signal: "SIGKILL" });

    const saved = JSON.parse(readFileSync(checkpointFile, "utf8")) as { checkpoint: { completedNodeIds: string[]; nextNodeIds: string[] } };
    assert.deepEqual(saved.checkpoint.completedNodeIds, ["input", "observe", "plan", "vet", "job_1"]);
    assert.deepEqual(saved.checkpoint.nextNodeIds, ["job_2"]);
    assert.equal(existsSync(`${checkpointFile}.tmp`), false);
    const observesAfterCrash = count(readEffects(npHome), "observe");
    assert.ok(observesAfterCrash > 0);

    const resuming = startChild(npHome, "resume");
    const ended = await resuming.exited;
    assert.equal(ended.code, 0, resuming.output().stderr);
    assert.ok(resuming.output().stdout.includes("resumed succeeded"), resuming.output().stdout);

    const runLog = readFileSync(join(npHome, "runs", NIGHT, "run.log"), "utf8");
    assert.ok(runLog.includes("resuming round 1 from checkpoint: done [input, observe, plan, vet, job_1], next [job_2]"));

    const effects = readEffects(npHome);
    assert.equal(count(effects, "observe"), observesAfterCrash, "observe did not run again");
    assert.equal(count(effects, "foreman"), 1);
    assert.equal(count(effects, "tirion docs"), 1);
    assert.equal(count(effects, "tirion sonar crash"), 1);
    assert.equal(count(effects, "tirion sonar resume"), 1);
    assert.equal(effects.find((effect) => effect.what === "tirion sonar resume")?.clean, true);

    const messages = gitIn(fixture.cloneDir, "log", "--format=%B", `${fixture.baseSha}..HEAD`);
    assert.equal(occurrences(messages, `Nightshift-Job: ${docsCandidate().id}`), 1);
    assert.equal(occurrences(messages, `Nightshift-Job: ${sonarCandidate().id}`), 1);
    assert.equal(existsSync(join(fixture.cloneDir, "src/lib/half.ts")), false);

    const ghCalls = readFileSync(join(npHome, "gh-calls.txt"), "utf8").split("\n");
    assert.equal(ghCalls.filter((line) => line.includes("pr create")).length, 1);

    const finished = JSON.parse(readFileSync(checkpointFile, "utf8")) as { checkpoint: { phase: string } };
    assert.equal(finished.checkpoint.phase, "finished");
  } finally {
    rmSync(npHome, { recursive: true, force: true });
  }
});
