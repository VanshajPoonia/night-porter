import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from "@future-agi/omega-core";
import { createCheckpointSaver } from "../../src/checkpoint.ts";

export type Effect = { readonly step: string };
export type SavedCheckpoint = { readonly workflowRunId: string; readonly checkpoint: AgentWorkflowCheckpoint };

const effectsFile = (dir: string): string => join(dir, "effects.jsonl");
const checkpointFile = (dir: string): string => join(dir, "checkpoint.json");

// Every tool appends one JSON line here so a test can count how often each step ran.
export function readEffects(dir: string): Effect[] {
  if (!existsSync(effectsFile(dir))) return [];
  return readFileSync(effectsFile(dir), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Effect);
}

export function createTools(dir: string, options: { hangStep2?: boolean } = {}) {
  const make = (name: string, hang: boolean) =>
    tool({
      name,
      description: `Spike step ${name}.`,
      inputSchema: {},
      execute: async () => {
        appendFileSync(effectsFile(dir), `${JSON.stringify({ step: name })}\n`);
        // Never resolves; the interval keeps the child process alive until it is killed.
        if (hang) await new Promise(() => setInterval(() => {}, 1_000));
        return { step: name, done: true };
      }
    });
  return [make("step_1", false), make("step_2", options.hangStep2 === true), make("step_3", false)];
}

export function spikeWorkflow() {
  return defineWorkflow({
    id: "spike-workflow",
    name: "Spike workflow",
    steps: [
      inputStep(),
      toolStep("step_1", "step_1"),
      toolStep("step_2", "step_2"),
      toolStep("step_3", "step_3"),
      outputStep("final")
    ]
  }).workflow;
}

// The runner awaits onEvent, so each checkpoint is on disk before the next superstep; the rename keeps the last one intact.
export function checkpointSaver(dir: string) {
  return (event: AgentWorkflowStreamEvent): void => {
    if (event.kind !== "workflow.checkpointed") return;
    writeFileSync(`${checkpointFile(dir)}.tmp`, JSON.stringify({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }));
    renameSync(`${checkpointFile(dir)}.tmp`, checkpointFile(dir));
  };
}

export const readSavedCheckpoint = (dir: string): SavedCheckpoint =>
  JSON.parse(readFileSync(checkpointFile(dir), "utf8")) as SavedCheckpoint;

export function createRunner(
  dir: string,
  options: { hangStep2?: boolean; onEvent?: (event: AgentWorkflowStreamEvent) => void } = {}
): AgentWorkflowRunner {
  const tools = new ToolRegistry();
  for (const definition of createTools(dir, options)) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry() });
  return new AgentWorkflowRunner({ runtime, onEvent: options.onEvent ?? checkpointSaver(dir) });
}

// Load the last saved checkpoint and continue from it; completed nodes are not run again.
export async function resumeFromDisk(dir: string) {
  const { checkpoint } = readSavedCheckpoint(dir);
  return createRunner(dir).resume(spikeWorkflow(), { input: checkpoint.state.input }, { checkpoint });
}

if (process.argv[2] === "--run-with-hanging-step-2") {
  const dir = process.argv[3];
  if (dir === undefined) throw new Error("usage: spike-workflow.ts --run-with-hanging-step-2 <dir>");
  await createRunner(dir, { hangStep2: true }).run(spikeWorkflow(), { input: { orderId: "spike-1" } });
}

if (process.argv[2] === "--run-with-saver-and-hanging-step-2") {
  const [dir, nightDirPath, night] = process.argv.slice(3);
  if (dir === undefined || nightDirPath === undefined || night === undefined) {
    throw new Error("usage: spike-workflow.ts --run-with-saver-and-hanging-step-2 <dir> <nightDir> <night>");
  }
  const onEvent = createCheckpointSaver(nightDirPath, { night, round: 1 });
  await createRunner(dir, { hangStep2: true, onEvent }).run(spikeWorkflow(), { input: { orderId: "spike-1" } });
}
