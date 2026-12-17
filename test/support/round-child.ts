import "./git-repo.ts";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelRequest } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { findResumable } from "../../src/checkpoint.ts";
import { loadConfig, nightDir, runDir } from "../../src/config.ts";
import { createExec } from "../../src/exec.ts";
import type { Exec, ExecResult } from "../../src/exec.ts";
import { prepareNightBranch } from "../../src/jobs/clone.ts";
import { NightLedger } from "../../src/ledger.ts";
import type { Observers } from "../../src/observe/index.ts";
import type { DocsDrift } from "../../src/observe/docsDrift.ts";
import type { SonarObservation } from "../../src/observe/sonar.ts";
import { createNightModel } from "../../src/omega/models.ts";
import { runRound } from "../../src/omega/round.ts";
import type { RoundContext } from "../../src/omega/round.ts";
import type { TirionOutcome, TirionRunner } from "../../src/omega/tirion.ts";
import { createRunLog } from "../../src/runlog.ts";
import { createScrubber } from "../../src/scrub.ts";
import { gitIn } from "./git-repo.ts";

const NIGHT = "2026-12-18";
const PULL_URL = "https://github.com/VanshajPoonia/spool/pull/3";
const ORIGIN_URL = "https://github.com/VanshajPoonia/spool.git";

const [npHome, mode] = process.argv.slice(2);
if (npHome === undefined || (mode !== "crash" && mode !== "resume")) {
  process.stderr.write("usage: round-child.ts <npHome> <crash|resume>\n");
  process.exit(2);
}

const cfg = loadConfig({ env: { NP_HOME: npHome, NP_RUNS_DIR: join(npHome, "runs") } });
const effectsFile = join(npHome, "effects.jsonl");
const ghCallsFile = join(npHome, "gh-calls.txt");

function effect(what: string, extra: Record<string, unknown> = {}): void {
  appendFileSync(effectsFile, `${JSON.stringify({ what, pid: process.pid, ...extra })}\n`);
}

function textOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textOf);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(textOf);
  return [];
}

function answerFor(request: ModelRequest): string {
  const text = textOf(request.messages).join("\n");
  if (!text.includes("You are the Foreman")) {
    effect("inspector");
    return '{"verdicts":[]}';
  }
  effect("foreman");
  const ids = [...text.matchAll(/^- (\S+) \| /gm)].map((match) => match[1]);
  return JSON.stringify({ jobs: ids.map((id) => ({ id, why: "small" })) });
}

function fakeObservers(): Partial<Observers> {
  const docs: DocsDrift = {
    routesInSource: [],
    routesInReadme: [],
    missingFromReadme: ["/board/plan"],
    notInSource: [],
    commandsInReadme: [],
    unknownCommands: [],
    undocumentedScripts: [],
    ignoredRoutes: [],
    routeFiles: { "/board/plan": "src/app/board/plan/page.tsx" }
  };
  const issue = { key: "AX-1", rule: "typescript:S1481", severity: "LOW" as const, type: "CODE_SMELL", file: "src/lib/a.ts", line: 1, message: "Remove the unused variable.", effort: null };
  const sonar: SonarObservation = {
    available: true,
    project: "spool",
    pullRequest: null,
    gate: { status: "OK", failedConditions: [] },
    issues: { total: 1, shown: 1, items: [issue], topFiles: [] }
  };
  return {
    deps: async () => {
      effect("observe");
      return { safe: [], held: [] };
    },
    docsDrift: async () => {
      effect("observe");
      return docs;
    },
    flaky: async () => {
      effect("observe");
      return { command: ["pnpm", "test"], runs: 1, runsWithResults: 1, failedRuns: 0, unparsedRuns: 0, tests: {}, flaky: [], alwaysFailing: [], totalTestRuns: 0 };
    },
    prChecks: async () => {
      effect("observe");
      return {
        available: true,
        branch: `nightshift/${NIGHT}`,
        pr: null,
        checks: [],
        summary: { pass: 0, fail: 0, pending: 0, skipping: 0, cancel: 0, unknown: 0 },
        note: "no open PR yet"
      };
    },
    sonar: async () => {
      effect("observe");
      return sonar;
    }
  };
}

function answer(stdout: string): ExecResult {
  return { code: 0, stdout, stderr: "", ms: 0, timedOut: false };
}

function ghAnswer(args: readonly string[]): ExecResult {
  const seen = existsSync(ghCallsFile) ? readFileSync(ghCallsFile, "utf8") : "";
  appendFileSync(ghCallsFile, `gh ${args.join(" ")}\n`);
  if (args[0] === "pr" && args[1] === "create") return answer(`${PULL_URL}\n`);
  if (args[0] === "pr" && args[1] === "list") {
    return answer(seen.includes("pr create") ? JSON.stringify([{ number: 3, url: PULL_URL }]) : "[]");
  }
  return answer("");
}

// Real git runs except push and ls-remote; the origin url is faked so the publish guard sees the target repo.
function createChildExec(): Exec {
  const real = createExec();
  return {
    async run(cmd, args, options) {
      if (cmd === "pnpm") return answer("");
      if (cmd === "gh") return ghAnswer(args);
      if (cmd === "git" && (args.includes("push") || args.includes("ls-remote"))) return answer("");
      if (cmd === "git" && args.join(" ") === "remote get-url origin") return answer(`${ORIGIN_URL}\n`);
      return real.run(cmd, args, options);
    }
  };
}

function outcome(): TirionOutcome {
  return {
    status: "ok",
    exitCode: 0,
    timedOut: false,
    classification: "success",
    outcomeStatus: "completed",
    sessionId: "sess_child",
    finalText: "done",
    parsed: true,
    stderrTail: "",
    spends: [],
    runs: 1
  };
}

const halfFile = join(cfg.cloneDir, "src/lib/half.ts");

const tirion: TirionRunner = {
  async run(input) {
    if (input.jobId.startsWith("docs-drift/")) {
      effect("tirion docs");
      appendFileSync(join(cfg.cloneDir, "README.md"), "| `/board/plan` | The plan |\n");
      return outcome();
    }
    if (mode === "crash") {
      effect("tirion sonar crash");
      writeFileSync(halfFile, "export const half = 1;\n");
      await new Promise(() => setInterval(() => {}, 1000));
      return outcome();
    }
    const clean = gitIn(cfg.cloneDir, "status", "--porcelain").trim() === "" && !existsSync(halfFile);
    effect("tirion sonar resume", { clean });
    writeFileSync(join(cfg.cloneDir, "src/lib/a.ts"), "export const a = 2;\n");
    return outcome();
  }
};

const exec = createChildExec();
const env = { PATH: process.env.PATH, HOME: npHome };
const scrubber = createScrubber({ env: {} });
const log = createRunLog({ dir: runDir(cfg, NIGHT), scrubber });
const dir = nightDir(cfg, NIGHT);
const ledger = NightLedger.open(join(dir, "ledger.json"), { capUsd: cfg.target.limits.nightCapUsd, night: NIGHT });
const base = functionModel({
  id: "test-model",
  honorsMaxOutputTokens: true,
  hardBudget: { estimateInputTokens: () => 1000 },
  respond: (request) => ({ content: answerFor(request), usage: { inputTokens: 100, outputTokens: 20 } })
});
const model = createNightModel({ ledger, label: "test", base, price: { inputPerMillionUsd: 1, outputPerMillionUsd: 2 } });
const ctx: RoundContext = { cfg, night: NIGHT, exec, env, scrubber, log, ledger, model, tirion, observers: fakeObservers(), flakyRuns: 1 };

await prepareNightBranch({ cfg, exec, env }, NIGHT);

if (mode === "crash") {
  await runRound(ctx, {});
} else {
  const found = findResumable(dir, NIGHT);
  if (found === null) {
    process.stderr.write("nothing to resume\n");
    process.exit(1);
  }
  const result = await runRound(ctx, { resume: found.saved });
  process.stdout.write(`resumed ${result.status}\n`);
}
