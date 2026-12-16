import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import * as omega from "@future-agi/omega-core";
import { readEffects, readSavedCheckpoint, resumeFromDisk } from "./support/spike-workflow.ts";

const workflowFile = fileURLToPath(new URL("./support/spike-workflow.ts", import.meta.url));

test("a SIGKILLed run resumes from its checkpoint and re-runs only the in-flight step", async () => {
  const dir = mkdtempSync(join(tmpdir(), "night-porter-spike-"));
  try {
    const child = spawn(process.execPath, [workflowFile, "--run-with-hanging-step-2", dir], { stdio: "ignore" });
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

    assert.equal(existsSync(join(dir, "checkpoint.json")), true);
    assert.equal(existsSync(join(dir, "checkpoint.json.tmp")), false);
    const saved = readSavedCheckpoint(dir);
    assert.deepEqual(saved.checkpoint.completedNodeIds, ["input", "step_1"]);

    const resumed = await resumeFromDisk(dir);
    assert.equal(resumed.status, "succeeded");

    const count = (step: string) => readEffects(dir).filter((e) => e.step === step).length;
    assert.equal(count("step_1"), 1);
    assert.equal(count("step_2"), 2, "step_2 was in flight at the kill, so it runs again");
    assert.equal(count("step_3"), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("@future-agi/omega-core exports the 18 names the spike relies on", () => {
  const names = [
    "AgentWorkflowRunner", "OmegaRuntime", "ProviderRegistry", "ToolRegistry", "defineWorkflow", "inputStep",
    "toolStep", "agentStep", "outputStep", "tool", "createProviderFromModel", "SubagentSupervisor",
    "createShellSubagentProfile", "LocalSandbox", "FileSubagentSessionStore", "createSpendBudgetLedger",
    "createSpendBudgetedModelProvider", "runAgent"
  ];
  assert.equal(names.length, 18);
  const exported = omega as unknown as Record<string, unknown>;
  for (const name of names) assert.equal(typeof exported[name], "function", `${name} should be a function or class`);
});
