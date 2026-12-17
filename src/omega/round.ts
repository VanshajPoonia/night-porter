import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import type { AgentWorkflow, JsonObject, ModelProvider, ToolDefinition } from "@future-agi/omega-core";
import { createCheckpointSaver, latestRound, roundDir } from "../checkpoint.ts";
import type { SavedCheckpoint } from "../checkpoint.ts";
import { nightDir } from "../config.ts";
import type { Config } from "../config.ts";
import type { Exec } from "../exec.ts";
import { buildCandidates, candidateBrief } from "../jobs/candidates.ts";
import type { Candidate } from "../jobs/candidates.ts";
import { planPath, runJob } from "../jobs/runJob.ts";
import type { JobContext, PlannedJob, RoundPlan } from "../jobs/runJob.ts";
import { appendRound, finishedSubjects, finishedTonight, latestByJob, readJobs, readNightInfo, readRounds, readTip } from "../journal.ts";
import type { RoundRecord } from "../journal.ts";
import type { NightLedger } from "../ledger.ts";
import { observe } from "../observe/index.ts";
import type { Observers } from "../observe/index.ts";
import { publishRound } from "../publish.ts";
import type { PublishResult } from "../publish.ts";
import type { RunLog } from "../runlog.ts";
import type { Scrubber } from "../scrub.ts";
import { readJsonFile, writeJsonAtomic } from "../statefiles.ts";
import { foremanSpec, inspectorSpec, parseForemanAnswer } from "./agents.ts";
import type { TirionRunner } from "./tirion.ts";

export interface RoundContext {
  cfg: Config;
  night: string;
  exec: Exec;
  env: Record<string, string | undefined>;
  scrubber: Scrubber;
  log: RunLog;
  ledger: NightLedger;
  model: ModelProvider;
  tirion: TirionRunner;
  observers?: Partial<Observers>;
  fetch?: typeof fetch;
  flakyRuns?: number;
  now?: () => Date;
  identity?: { name: string; email: string };
}

export interface RoundOutcome {
  round: number;
  status: string;
  resumed: boolean;
  record: RoundRecord | null;
}

type Args = Record<string, unknown>;
type Choice = Pick<RoundPlan, "source" | "note" | "jobs" | "skipped">;

const FALLBACK_JOBS = 3;

export function roundWorkflow(modelId: string): AgentWorkflow {
  const night = "{{input.night}}";
  const round = "{{input.round}}";
  const modelStep = { retry: { maxAttempts: 2, backoffMs: 2000 }, onError: () => ({ update: { failed: true } }) };
  return defineWorkflow({
    id: "night-round",
    name: "Night round",
    steps: [
      inputStep(),
      toolStep("observe", "observe_round", { arguments: { night, round } }),
      agentStep("plan", foremanSpec(modelId), { input: "{{nodes.observe.content.foremanBrief}}", ...modelStep }),
      toolStep("vet", "vet_plan", { arguments: { night, round, answer: "{{nodes.plan.content}}" } }),
      toolStep("job_1", "run_job", { arguments: { night, round, slot: 1 }, failOnError: false }),
      toolStep("job_2", "run_job", { arguments: { night, round, slot: 2 }, failOnError: false }),
      toolStep("job_3", "run_job", { arguments: { night, round, slot: 3 }, failOnError: false }),
      agentStep("inspect", inspectorSpec(modelId), { input: "{{nodes.job_3.content.inspectBrief}}", ...modelStep }),
      toolStep("publish", "publish_round", { arguments: { night, round, answer: "{{nodes.inspect.content}}" } }),
      toolStep("record", "record_round", { arguments: { night, round } }),
      outputStep("final", { inputFrom: "nodes.record.content" })
    ]
  }).workflow;
}

function candidatesPath(dir: string, round: number): string {
  return join(roundDir(dir, round), "candidates.json");
}

function publishPath(dir: string, round: number): string {
  return join(roundDir(dir, round), "publish.json");
}

function nowOf(ctx: RoundContext): Date {
  return (ctx.now ?? (() => new Date()))();
}

export function roundDoneLine(record: RoundRecord): string {
  const count = (status: string): number => record.jobs.filter((job) => job.status === status).length;
  const pushed = record.pushed ? "yes" : "no";
  return `round ${record.round} done: ${count("committed")} committed, ${count("failed")} failed, ${count("skipped")} skipped, ${count("dropped")} dropped, pushed ${pushed}`;
}

async function observeRound(ctx: RoundContext, round: number): Promise<unknown> {
  const { cfg, night } = ctx;
  const dir = nightDir(cfg, night);
  const { exec, scrubber, env, fetch, flakyRuns, observers, now } = ctx;
  const result = await observe({ cfg, night, round, exec, scrubber, env, fetch, flakyRuns, observers, now });
  const records = readJobs(dir);
  const set = buildCandidates(result.observations, {
    finished: finishedTonight(records),
    finishedSubjects: finishedSubjects(records),
    forbiddenPaths: cfg.target.limits.forbiddenPaths
  });
  writeJsonAtomic(candidatesPath(dir, round), { round, candidates: set.candidates, left: set.left }, scrubber);
  ctx.log.line(`observe done: ${set.candidates.length} candidates`, round);
  return { file: result.file, candidates: set.candidates.length, foremanBrief: `${result.foremanBrief}\n\n${candidateBrief(set.candidates, records)}` };
}

function choosePlan(ctx: RoundContext, candidates: Candidate[], answer: unknown): Choice {
  const cap = ctx.cfg.target.limits.tirionCapUsd;
  if (!ctx.ledger.canAfford(cap, cap)) return { source: "none", note: "night spend cap reached", jobs: [], skipped: [] };
  const parsed = parseForemanAnswer(answer, candidates.map((candidate) => candidate.id));
  if (!parsed.ok) {
    const jobs = candidates.slice(0, FALLBACK_JOBS).map((candidate): PlannedJob => ({ ...candidate, why: null }));
    return { source: "fallback", note: `Foreman answer rejected: ${parsed.reason}`, jobs, skipped: [] };
  }
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate] as const));
  const jobs = parsed.jobs.flatMap((entry) => {
    const candidate = byId.get(entry.id);
    return candidate === undefined ? [] : [{ ...candidate, why: entry.why }];
  });
  return { source: "foreman", note: null, jobs, skipped: parsed.skipped };
}

function planSummary(plan: RoundPlan): { source: string; jobs: string[] } {
  return { source: plan.source, jobs: plan.jobs.map((job) => job.id) };
}

async function vetPlan(ctx: RoundContext, round: number, answer: unknown): Promise<unknown> {
  const { cfg, night } = ctx;
  const dir = nightDir(cfg, night);
  const existing = readJsonFile<RoundPlan>(planPath(dir, round));
  if (existing !== null) return planSummary(existing);
  const saved = readJsonFile<{ candidates: Candidate[] }>(candidatesPath(dir, round));
  if (saved === null) throw new Error(`candidates.json is missing for round ${round}`);
  const baseTip = readTip(dir) ?? readNightInfo(dir)?.baseSha;
  if (baseTip === undefined) throw new Error("night branch not prepared");
  const choice = choosePlan(ctx, saved.candidates, answer);
  const plan: RoundPlan = { night, round, ...choice, baseTip, createdAt: nowOf(ctx).toISOString() };
  writeJsonAtomic(planPath(dir, round), plan, ctx.scrubber);
  const summary = planSummary(plan);
  ctx.log.line(`plan: ${plan.source}, jobs ${summary.jobs.length === 0 ? "none" : summary.jobs.join(", ")}`, round);
  if (plan.note !== null) ctx.log.line(`plan note: ${plan.note}`, round);
  return summary;
}

function jobContext(ctx: RoundContext, round: number): JobContext {
  const { cfg, night, exec, scrubber, log, ledger, tirion, env, now, identity } = ctx;
  return { cfg, night, round, exec, scrubber, log, ledger, tirion, env, now, identity };
}

async function publishStep(ctx: RoundContext, round: number, answer: unknown): Promise<PublishResult> {
  const { cfg, night, exec, scrubber, log, env, now } = ctx;
  const result = await publishRound({ cfg, night, round, exec, scrubber, log, verdictAnswer: answer, env, now });
  writeJsonAtomic(publishPath(nightDir(cfg, night), round), result, scrubber);
  return result;
}

function buildRecord(ctx: RoundContext, round: number): RoundRecord {
  const dir = nightDir(ctx.cfg, ctx.night);
  const plan = readJsonFile<RoundPlan>(planPath(dir, round));
  const published = readJsonFile<PublishResult>(publishPath(dir, round));
  const latest = latestByJob(readJobs(dir).filter((record) => record.round === round));
  return {
    night: ctx.night,
    round,
    at: nowOf(ctx).toISOString(),
    planSource: plan?.source ?? "none",
    planNote: plan?.note ?? null,
    inspector: published?.inspector ?? "none",
    inspectorNote: published?.inspectorNote ?? null,
    jobs: (plan?.jobs ?? []).map((job) => ({ id: job.id, status: latest.get(job.id)?.status ?? "empty" })),
    pushed: published?.pushed ?? false,
    pushNote: published?.pushNote ?? null,
    prNumber: published?.pr?.number ?? null
  };
}

function recordRound(ctx: RoundContext, round: number): RoundRecord {
  const dir = nightDir(ctx.cfg, ctx.night);
  const existing = readRounds(dir).findLast((record) => record.round === round);
  if (existing !== undefined) return existing;
  const record = buildRecord(ctx, round);
  appendRound(dir, record, ctx.scrubber);
  ctx.log.line(roundDoneLine(record), round);
  return record;
}

function defineTool(ctx: RoundContext, name: string, description: string, run: (args: Args) => unknown): ToolDefinition {
  return tool({
    name,
    description,
    inputSchema: {},
    // Omega saves tool results in the checkpoint, so each result is scrubbed as JSON text before parsing back.
    execute: async (args: Args) => JSON.parse(ctx.scrubber.text(JSON.stringify(await run(args)))) as JsonObject
  });
}

export function createRoundTools(ctx: RoundContext, round: number): ToolDefinition[] {
  const roundOf = (args: Args): number => Number(args.round ?? round);
  return [
    defineTool(ctx, "observe_round", "Observe the night and build the candidate jobs.", (args) => observeRound(ctx, roundOf(args))),
    defineTool(ctx, "vet_plan", "Check the Foreman answer against the candidates and write the plan.", (args) => vetPlan(ctx, roundOf(args), args.answer)),
    defineTool(ctx, "run_job", "Run one planned job slot.", (args) => runJob(jobContext(ctx, roundOf(args)), Number(args.slot))),
    defineTool(ctx, "publish_round", "Apply the Inspector verdicts and publish the night branch.", (args) => publishStep(ctx, roundOf(args), args.answer)),
    defineTool(ctx, "record_round", "Write the round record.", (args) => recordRound(ctx, roundOf(args)))
  ];
}

function createRunner(ctx: RoundContext, round: number): AgentWorkflowRunner {
  const dir = nightDir(ctx.cfg, ctx.night);
  const tools = new ToolRegistry();
  for (const definition of createRoundTools(ctx, round)) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(ctx.model) });
  const save = createCheckpointSaver(dir, { night: ctx.night, round });
  return new AgentWorkflowRunner({
    runtime,
    agents: [foremanSpec(ctx.model.id), inspectorSpec(ctx.model.id)],
    onEvent: (event) => {
      save(event);
      if (event.kind !== "workflow.checkpointed") ctx.log.event({ kind: event.kind, workflowRunId: event.workflowRunId });
    }
  });
}

export async function runRound(ctx: RoundContext, options: { round?: number; resume?: SavedCheckpoint } = {}): Promise<RoundOutcome> {
  const dir = nightDir(ctx.cfg, ctx.night);
  const { resume } = options;
  const round = resume?.round ?? options.round ?? (latestRound(dir) ?? 0) + 1;
  const runner = createRunner(ctx, round);
  const workflow = roundWorkflow(ctx.model.id);
  let run;
  if (resume === undefined) {
    ctx.log.line(`round ${round} started`, round);
    run = await runner.run(workflow, { input: { night: ctx.night, round } });
  } else {
    const { completedNodeIds, nextNodeIds } = resume.checkpoint;
    ctx.log.line(`resuming round ${round} from checkpoint: done [${completedNodeIds.join(", ")}], next [${nextNodeIds.join(", ")}]`, round);
    run = await runner.resume(workflow, { input: resume.checkpoint.state.input }, { checkpoint: resume.checkpoint });
  }
  const record = readRounds(dir).findLast((entry) => entry.round === round) ?? null;
  return { round, status: run.status, resumed: resume !== undefined, record };
}
