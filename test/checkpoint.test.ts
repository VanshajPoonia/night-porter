import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from "@future-agi/omega-core";
import {
  archiveForeignCheckpoint,
  createCheckpointSaver,
  findResumable,
  latestRound,
  loadCheckpoint,
  roundDir,
  saveCheckpoint
} from "../src/checkpoint.ts";
import type { SavedCheckpoint } from "../src/checkpoint.ts";
import { createRunner, readEffects, spikeWorkflow } from "./support/spike-workflow.ts";

const workflowFile = fileURLToPath(new URL("./support/spike-workflow.ts", import.meta.url));

function withTempDir(body: (dir: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "night-porter-"));
    try {
      await body(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

function fakeCheckpoint(phase: string, superstep = 0, nextNodeIds: string[] = ["step_2"]): AgentWorkflowCheckpoint {
  return {
    id: `cp-${superstep}`,
    phase,
    superstep,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedNodeIds: ["input"],
    scheduledNodeIds: [],
    matchedEdgeIds: [],
    nextNodeIds,
    state: {}
  } as unknown as AgentWorkflowCheckpoint;
}

function fakeSaved(night: string, round: number, phase = "after_superstep"): SavedCheckpoint {
  return { night, round, workflowRunId: "run-1", checkpoint: fakeCheckpoint(phase) };
}

test("roundDir pads the round to two digits", () => {
  assert.equal(roundDir("/n", 3), join("/n", "round-03"));
  assert.equal(roundDir("/n", 12), join("/n", "round-12"));
});

test("saveCheckpoint leaves no tmp file, writes valid JSON and appends one log line per call", withTempDir((dir) => {
  const saved = fakeSaved("2026-01-01", 1);
  saveCheckpoint(dir, saved);
  saveCheckpoint(dir, { ...saved, checkpoint: fakeCheckpoint("finished", 1, []) });

  const round = roundDir(dir, 1);
  assert.deepEqual(readdirSync(round), ["checkpoint.json"]);
  const onDisk = JSON.parse(readFileSync(join(round, "checkpoint.json"), "utf8")) as SavedCheckpoint;
  assert.equal(onDisk.night, "2026-01-01");
  assert.equal(onDisk.checkpoint.phase, "finished");

  const lines = readFileSync(join(dir, "checkpoints.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0] as string), {
    night: "2026-01-01",
    round: 1,
    workflowRunId: "run-1",
    phase: "after_superstep",
    superstep: 0,
    next: ["step_2"]
  });
}));

test("a stale tmp file does not affect loadCheckpoint and the previous checkpoint stays intact", withTempDir((dir) => {
  saveCheckpoint(dir, fakeSaved("2026-01-01", 1));
  const round = roundDir(dir, 1);
  writeFileSync(join(round, "checkpoint.json.tmp"), '{"night":"2026-01-01","round":1,"workfl');
  const loaded = loadCheckpoint(round);
  assert.equal(loaded?.workflowRunId, "run-1");
  assert.equal(loaded?.checkpoint.phase, "after_superstep");
  assert.equal(existsSync(join(round, "checkpoint.json.tmp")), true);
}));

test("loadCheckpoint returns null when missing and throws naming the file on bad input", withTempDir((dir) => {
  assert.equal(loadCheckpoint(dir), null);
  const file = join(dir, "checkpoint.json");
  writeFileSync(file, "{not json");
  assert.throws(() => loadCheckpoint(dir), (error: unknown) => error instanceof Error && error.message.includes(file));
  writeFileSync(file, "[]");
  assert.throws(() => loadCheckpoint(dir), /checkpoint\.json/);
  for (const field of ["night", "round", "workflowRunId", "checkpoint"]) {
    const record: Record<string, unknown> = { ...fakeSaved("2026-01-01", 1) };
    delete record[field];
    writeFileSync(file, JSON.stringify(record));
    assert.throws(() => loadCheckpoint(dir), (error: unknown) => error instanceof Error && error.message.includes(file), field);
  }
}));

test("latestRound ignores non round folders and picks 10 over 9", withTempDir((dir) => {
  assert.equal(latestRound(join(dir, "missing")), null);
  assert.equal(latestRound(dir), null);
  mkdirSync(join(dir, "archive"));
  mkdirSync(join(dir, "round-x"));
  writeFileSync(join(dir, "round-99"), "a file, not a folder");
  assert.equal(latestRound(dir), null);
  mkdirSync(join(dir, "round-09"));
  assert.equal(latestRound(dir), 9);
  mkdirSync(join(dir, "round-10"));
  assert.equal(latestRound(dir), 10);
}));

test("findResumable returns null for no rounds, no checkpoint and a finished phase", withTempDir((dir) => {
  assert.equal(findResumable(dir, "2026-01-01"), null);
  mkdirSync(roundDir(dir, 1));
  assert.equal(findResumable(dir, "2026-01-01"), null);
  saveCheckpoint(dir, fakeSaved("2026-01-01", 1, "finished"));
  assert.equal(findResumable(dir, "2026-01-01"), null);
}));

test("findResumable returns an after_superstep checkpoint of the same night", withTempDir((dir) => {
  saveCheckpoint(dir, fakeSaved("2026-01-01", 1, "finished"));
  saveCheckpoint(dir, fakeSaved("2026-01-01", 2));
  const found = findResumable(dir, "2026-01-01");
  assert.equal(found?.roundDirPath, roundDir(dir, 2));
  assert.equal(found?.saved.checkpoint.phase, "after_superstep");
}));

test("findResumable archives another night's checkpoint and returns null", withTempDir((dir) => {
  saveCheckpoint(dir, fakeSaved("2026-01-01", 1));
  assert.equal(findResumable(dir, "2026-01-02"), null);
  assert.equal(existsSync(roundDir(dir, 1)), false);
  const archived = readdirSync(join(dir, "archive"));
  assert.equal(archived.length, 1);
  assert.match(archived[0] as string, /^round-01-\d+$/);
  assert.equal(loadCheckpoint(join(dir, "archive", archived[0] as string))?.night, "2026-01-01");
}));

test("archiveForeignCheckpoint moves the folder and returns the new path", withTempDir((dir) => {
  saveCheckpoint(dir, fakeSaved("2026-01-01", 4));
  const target = archiveForeignCheckpoint(dir, roundDir(dir, 4));
  assert.equal(target.startsWith(join(dir, "archive", "round-04-")), true);
  assert.equal(existsSync(join(target, "checkpoint.json")), true);
}));

test("createCheckpointSaver ignores events that are not workflow.checkpointed", withTempDir((dir) => {
  const saver = createCheckpointSaver(dir, { night: "2026-01-01", round: 1 });
  saver({ kind: "workflow.started" } as unknown as AgentWorkflowStreamEvent);
  assert.deepEqual(readdirSync(dir), []);
  saver({
    kind: "workflow.checkpointed",
    workflowRunId: "run-9",
    checkpoint: fakeCheckpoint("after_superstep")
  } as unknown as AgentWorkflowStreamEvent);
  assert.equal(loadCheckpoint(roundDir(dir, 1))?.workflowRunId, "run-9");
}));

test("a full run through the real runner ends with a finished checkpoint on disk", withTempDir(async (dir) => {
  const nightDirPath = join(dir, "night");
  const onEvent = createCheckpointSaver(nightDirPath, { night: "2026-01-01", round: 1 });
  const result = await createRunner(dir, { onEvent }).run(spikeWorkflow(), { input: { orderId: "o-1" } });
  assert.equal(result.status, "succeeded");
  const saved = loadCheckpoint(roundDir(nightDirPath, 1));
  assert.equal(saved?.checkpoint.phase, "finished");
  assert.equal(findResumable(nightDirPath, "2026-01-01"), null);
}));

test("a SIGKILLed run is found by findResumable and resumes without re-running step 1", withTempDir(async (dir) => {
  const nightDirPath = join(dir, "night");
  const night = "2026-01-01";
  const child = spawn(
    process.execPath,
    [workflowFile, "--run-with-saver-and-hanging-step-2", dir, nightDirPath, night],
    { stdio: "ignore" }
  );
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal }))
  );
  const started = Date.now();
  while (!readEffects(dir).some((e) => e.step === "step_2")) {
    if (child.exitCode !== null || Date.now() - started > 30_000) {
      child.kill("SIGKILL");
      throw new Error("the workflow child never reached step_2");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  child.kill("SIGKILL");
  assert.deepEqual(await exited, { code: null, signal: "SIGKILL" });

  const found = findResumable(nightDirPath, night);
  assert.notEqual(found, null);
  const { saved } = found as NonNullable<typeof found>;
  assert.equal(saved.checkpoint.nextNodeIds.includes("step_2"), true);

  const onEvent = createCheckpointSaver(nightDirPath, { night, round: saved.round });
  const resumed = await createRunner(dir, { onEvent }).resume(
    spikeWorkflow(),
    { input: saved.checkpoint.state.input },
    { checkpoint: saved.checkpoint }
  );
  assert.equal(resumed.status, "succeeded");
  const count = (step: string) => readEffects(dir).filter((e) => e.step === step).length;
  assert.equal(count("step_1"), 1);
  assert.equal(count("step_3"), 1);
  assert.equal(findResumable(nightDirPath, night), null);
}));
