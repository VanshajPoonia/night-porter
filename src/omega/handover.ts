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
import type { Config } from "../config.ts";
import { writeReport } from "../report/deliver.ts";
import { buildFacts } from "../report/facts.ts";
import type { ReportFacts } from "../report/facts.ts";
import { guardProse } from "../report/proseGuard.ts";
import { assertEveryFailureListed, plainProse, renderReport } from "../report/render.ts";
import type { ReportProse } from "../report/render.ts";
import type { RunLog } from "../runlog.ts";
import type { Scrubber } from "../scrub.ts";
import { clerkSpec, parseClerkAnswer } from "./agents.ts";

export interface HandoverContext {
  cfg: Config;
  night: string;
  scrubber: Scrubber;
  log: RunLog;
  model: ModelProvider | null;
}

export interface HandoverResult {
  reportPath: string;
  headline: string;
  clerk: "ok" | "fallback" | "off";
}

type Args = Record<string, unknown>;

const BRIEF_LIMIT = 3000;
const CUT_MARK = "[cut]";
const REASON_LIMIT = 160;
const NO_ANSWER_NOTE = "the Clerk gave no usable answer, so these notes are plain";

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function listOrNone(items: string[]): string {
  return items.length === 0 ? "none" : items.join("; ");
}

function failedEntry(record: ReportFacts["notMade"][number]): string {
  const reason = oneLine(record.reason ?? "no reason recorded").slice(0, REASON_LIMIT);
  return `${oneLine(record.title)} (${record.status}: ${reason})`;
}

function jobLines(facts: ReportFacts): string[] {
  const { committed, notMade, landed } = facts;
  return [
    `Jobs committed: ${landed.committed}. On the pull request: ${landed.pushed}. Waiting on the local branch: ${landed.waiting}. ${listOrNone(committed.map((record) => oneLine(record.title)))}`,
    `Jobs that did not: ${notMade.length}. ${listOrNone(notMade.map(failedEntry))}`
  ];
}

function prLines(facts: ReportFacts): string[] {
  return [`Pull request: ${facts.pr === null ? "none yet" : `#${facts.pr.number}`}. SonarQube gate on it: ${facts.prGate?.status ?? "not computed yet"}.`];
}

function leftLines(facts: ReportFacts): string[] {
  const what = facts.left.map((item) => oneLine(item.what)).join("; ");
  return [`Left for a person: ${facts.left.length} items, all of them listed in the report. ${what}`.trimEnd()];
}

function statLines(facts: ReportFacts): string[] {
  const { flake, duty } = facts;
  return [
    `Flake watch: ${flake.flaky.length} flaky in ${flake.testRuns} test runs over ${flake.samples} samples.`,
    `Interruptions: ${duty.resumes.length} resumes, ${facts.modelNotes.length} model notes.`,
    ...duty.gapsOver25.map((gap) => `Gap: ${gap.minutes} min from ${gap.from} to ${gap.to}.`),
    "Spend: in the stats table only, do not quote it.",
    `On duty from ${duty.from ?? "unknown"} to ${duty.to ?? "unknown"}, ${duty.rounds} rounds.`
  ];
}

export function factsBrief(facts: ReportFacts): string {
  const lines = [`Night ${facts.night} on ${facts.repo}, branch ${facts.branch}.`, ...jobLines(facts), ...prLines(facts), ...statLines(facts), ...leftLines(facts)];
  const text = lines.join("\n");
  return text.length < BRIEF_LIMIT ? text : `${text.slice(0, BRIEF_LIMIT - CUT_MARK.length - 2)}\n${CUT_MARK}`;
}

export function handoverWorkflow(modelId: string): AgentWorkflow {
  const night = "{{input.night}}";
  return defineWorkflow({
    id: "night-handover",
    name: "Night handover",
    steps: [
      inputStep(),
      toolStep("facts", "report_facts", { arguments: { night } }),
      agentStep("write", clerkSpec(modelId), {
        input: "{{nodes.facts.content.brief}}",
        retry: { maxAttempts: 2, backoffMs: 2000 },
        onError: () => ({ update: { failed: true } })
      }),
      toolStep("deliver", "deliver_report", { arguments: { night, answer: "{{nodes.write.content}}" } }),
      outputStep("final", { inputFrom: "nodes.deliver.content" })
    ]
  }).workflow;
}

function proseFor(facts: ReportFacts, answer: unknown): ReportProse {
  const plain = plainProse(facts);
  const parsed = parseClerkAnswer(answer);
  if (!parsed.ok) {
    facts.clerk = NO_ANSWER_NOTE;
    return plain;
  }
  const prose = { headline: parsed.headline, notes: parsed.notes, tomorrow: parsed.tomorrow.length > 0 ? parsed.tomorrow : plain.tomorrow };
  const guarded = guardProse(facts, prose, plain);
  facts.clerkDrops = guarded.dropped;
  return guarded.prose;
}

function writeFinal(ctx: HandoverContext, facts: ReportFacts, prose: ReportProse): string {
  const markdown = assertEveryFailureListed(renderReport(facts, prose), facts);
  return writeReport(ctx.cfg, ctx.night, markdown, facts, ctx.scrubber).reportPath;
}

function deliver(ctx: HandoverContext, answer: unknown): HandoverResult {
  const facts = buildFacts(ctx.cfg, ctx.night);
  const prose = proseFor(facts, answer);
  const reportPath = writeFinal(ctx, facts, prose);
  return { reportPath, headline: prose.headline, clerk: facts.clerk === null ? "ok" : "fallback" };
}

function deliverPlain(ctx: HandoverContext): HandoverResult {
  const facts = buildFacts(ctx.cfg, ctx.night);
  const prose = plainProse(facts);
  return { reportPath: writeFinal(ctx, facts, prose), headline: prose.headline, clerk: "off" };
}

function defineTool(ctx: HandoverContext, name: string, description: string, run: (args: Args) => unknown): ToolDefinition {
  return tool({
    name,
    description,
    inputSchema: {},
    // Each result is scrubbed as JSON text before it goes back to Omega.
    execute: async (args: Args) => JSON.parse(ctx.scrubber.text(JSON.stringify(await run(args)))) as JsonObject
  });
}

function createRunner(ctx: HandoverContext, model: ModelProvider, written: { path: string }): AgentWorkflowRunner {
  const tools = new ToolRegistry();
  const facts = (): unknown => ({ brief: factsBrief(buildFacts(ctx.cfg, ctx.night)) });
  const report = (args: Args): unknown => {
    const result = deliver(ctx, args.answer);
    written.path = result.reportPath;
    return result;
  };
  tools.register(defineTool(ctx, "report_facts", "Build the facts brief for the Clerk.", facts));
  tools.register(defineTool(ctx, "deliver_report", "Render the report with the Clerk's prose and write it.", report));
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  return new AgentWorkflowRunner({ runtime, agents: [clerkSpec(model.id)] });
}

function deliveredOutput(steps: readonly { nodeId: string; output?: unknown }[]): Pick<HandoverResult, "headline" | "clerk"> {
  const output = steps.findLast((step) => step.nodeId === "deliver")?.output;
  const content = typeof output === "object" && output !== null && "content" in output ? output.content : output;
  const { headline, clerk } = (content ?? {}) as Partial<HandoverResult>;
  if (typeof headline !== "string" || (clerk !== "ok" && clerk !== "fallback")) throw new Error("the handover workflow did not deliver a report");
  return { headline, clerk };
}

async function runWorkflow(ctx: HandoverContext, model: ModelProvider): Promise<HandoverResult> {
  const written = { path: "" };
  const run = await createRunner(ctx, model, written).run(handoverWorkflow(model.id), { input: { night: ctx.night } });
  const delivered = deliveredOutput(run.steps);
  return { reportPath: written.path, ...delivered };
}

export async function runHandover(ctx: HandoverContext): Promise<HandoverResult> {
  ctx.log.line("handover started");
  const result = ctx.model === null ? deliverPlain(ctx) : await runWorkflow(ctx, ctx.model);
  ctx.log.line(`report written: ${result.reportPath}`);
  return result;
}
