import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from "@future-agi/omega-core";

export interface SavedCheckpoint {
  night: string;
  round: number;
  workflowRunId: string;
  checkpoint: AgentWorkflowCheckpoint;
}

const ROUND_FOLDER = /^round-(\d+)$/;
const CHECKPOINT_FILE = "checkpoint.json";

export function roundDir(nightDirPath: string, round: number): string {
  return join(nightDirPath, `round-${String(round).padStart(2, "0")}`);
}

// Write to a tmp file, fsync, then rename so a crash leaves the previous checkpoint whole.
export function saveCheckpoint(nightDirPath: string, saved: SavedCheckpoint): void {
  const dir = roundDir(nightDirPath, saved.round);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, CHECKPOINT_FILE);
  const tmp = `${target}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, JSON.stringify(saved));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, target);
  const line = {
    night: saved.night,
    round: saved.round,
    workflowRunId: saved.workflowRunId,
    phase: saved.checkpoint.phase,
    superstep: saved.checkpoint.superstep,
    next: saved.checkpoint.nextNodeIds
  };
  appendFileSync(join(nightDirPath, "checkpoints.jsonl"), `${JSON.stringify(line)}\n`);
}

// Errors are not caught: a failing disk must fail the run at that checkpoint.
export function createCheckpointSaver(
  nightDirPath: string,
  meta: { night: string; round: number }
): (event: AgentWorkflowStreamEvent) => void {
  return (event) => {
    if (event.kind !== "workflow.checkpointed") return;
    if (event.checkpoint === undefined) throw new Error("workflow.checkpointed event carried no checkpoint");
    saveCheckpoint(nightDirPath, {
      night: meta.night,
      round: meta.round,
      workflowRunId: event.workflowRunId,
      checkpoint: event.checkpoint
    });
  };
}

export function loadCheckpoint(roundDirPath: string): SavedCheckpoint | null {
  const file = join(roundDirPath, CHECKPOINT_FILE);
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`invalid checkpoint JSON in ${file}: ${reason}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`checkpoint ${file} must be a JSON object`);
  }
  const record = raw as Record<string, unknown>;
  const checkpoint = record.checkpoint;
  if (
    typeof record.night !== "string" ||
    typeof record.round !== "number" ||
    typeof record.workflowRunId !== "string" ||
    typeof checkpoint !== "object" ||
    checkpoint === null ||
    Array.isArray(checkpoint)
  ) {
    throw new Error(`checkpoint ${file} is missing night, round, workflowRunId or checkpoint`);
  }
  return {
    night: record.night,
    round: record.round,
    workflowRunId: record.workflowRunId,
    checkpoint: checkpoint as AgentWorkflowCheckpoint
  };
}

export function latestRound(nightDirPath: string): number | null {
  if (!existsSync(nightDirPath)) return null;
  let best: number | null = null;
  for (const name of readdirSync(nightDirPath)) {
    const match = ROUND_FOLDER.exec(name);
    if (match === null || !statSync(join(nightDirPath, name)).isDirectory()) continue;
    const round = Number(match[1]);
    if (best === null || round > best) best = round;
  }
  return best;
}

export function findResumable(
  nightDirPath: string,
  night: string
): { saved: SavedCheckpoint; roundDirPath: string } | null {
  const round = latestRound(nightDirPath);
  if (round === null) return null;
  const roundDirPath = roundDir(nightDirPath, round);
  const saved = loadCheckpoint(roundDirPath);
  if (saved === null || saved.checkpoint.phase === "finished") return null;
  if (saved.night !== night) {
    archiveForeignCheckpoint(nightDirPath, roundDirPath);
    return null;
  }
  return { saved, roundDirPath };
}

// Move the round folder aside; a foreign checkpoint is never deleted.
export function archiveForeignCheckpoint(nightDirPath: string, roundDirPath: string): string {
  const archiveDir = join(nightDirPath, "archive");
  mkdirSync(archiveDir, { recursive: true });
  const target = join(archiveDir, `${basename(roundDirPath)}-${Date.now()}`);
  renameSync(roundDirPath, target);
  return target;
}
