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
import type { JsonObject } from "@future-agi/omega-core";
import { createCheckpointSaver, latestRound } from "./checkpoint.ts";
import { assertNightId, nightDir, shiftLockPath } from "./config.ts";
import type { Config } from "./config.ts";
import type { Exec } from "./exec.ts";
import { acquireLock } from "./lock.ts";
import { observe } from "./observe/index.ts";
import type { ObserveResult, Observers } from "./observe/index.ts";
import { createRunLog } from "./runlog.ts";
import { createScrubber } from "./scrub.ts";

export interface DryRoundOptions {
  cfg: Config;
  night: string;
  round?: number;
  json?: boolean;
  exec: Exec;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  flakyRuns?: number;
  observers?: Partial<Observers>;
  now?: () => Date;
  out(text: string): void;
}

export const DRY_RUN_LINE = "dry run: publish skipped";

// Takes the shift lock and does no git and no gh pr create. The test run writes the clone's ignored build folder.
export async function runDryRound(options: DryRoundOptions): Promise<ObserveResult> {
  const { cfg, out } = options;
  const night = assertNightId(options.night);
  const dir = nightDir(cfg, night);
  const round = options.round ?? (latestRound(dir) ?? 0) + 1;
  const env = options.env ?? process.env;
  const scrubber = createScrubber({ env });
  const lockLines: string[] = [];
  const lock = acquireLock(shiftLockPath(cfg), { night, log: (line) => lockLines.push(line) });
  try {
    const log = createRunLog({ dir, scrubber, now: options.now });
    for (const line of lockLines) log.line(line, round);
    log.line(`dry run started: night ${night} round ${round}`, round);

    let result: ObserveResult | undefined;
    const observeTool = tool({
      name: "observe",
      description: "Collect the night observations and the foreman brief.",
      inputSchema: {},
      execute: async (args: Record<string, unknown>) => {
        result = await observe({
          cfg,
          night,
          round: Number(args.round),
          exec: options.exec,
          scrubber,
          env,
          fetch: options.fetch,
          flakyRuns: options.flakyRuns,
          observers: options.observers,
          now: options.now
        });
        // The tool result is saved in the checkpoint, so it is scrubbed as JSON text before parsing back.
        return JSON.parse(scrubber.text(JSON.stringify({ file: result.file, foremanBrief: result.foremanBrief, observations: result.observations }))) as JsonObject;
      }
    });

    const tools = new ToolRegistry();
    tools.register(observeTool);
    const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry() });
    const runner = new AgentWorkflowRunner({ runtime, onEvent: createCheckpointSaver(dir, { night, round }) });
    const workflow = defineWorkflow({
      id: "night-round-dry",
      name: "Night round (dry run)",
      steps: [
        inputStep(),
        toolStep("observe", "observe", { arguments: { night: "{{input.night}}", round: "{{input.round}}" } }),
        outputStep("final", { inputFrom: "nodes.observe.content" })
      ]
    }).workflow;
    const run = await runner.run(workflow, { input: { night, round } });
    if (run.status !== "succeeded" || result === undefined) {
      throw new Error(`dry run workflow ${run.status}`);
    }

    out(`${options.json === true ? JSON.stringify(result.observations, null, 2) : result.foremanBrief}\n`);
    out(`observations: ${result.file}\n`);
    out(`${DRY_RUN_LINE}\n`);
    log.line(DRY_RUN_LINE, round);
    return result;
  } finally {
    lock.release();
  }
}
