import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runAgent } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import {
  clerkSpec,
  extractJsonObject,
  foremanSpec,
  inspectorSpec,
  parseClerkAnswer,
  parseForemanAnswer,
  parseInspectorAnswer
} from "../src/omega/agents.ts";
import { NIGHT_OUTPUT_TOKENS, createNightModel } from "../src/omega/models.ts";
import { withLedger } from "./support/night-ledger.ts";

const CANDIDATES = ["a", "b"];
const LONG = "x".repeat(300);

describe("agent specs", () => {
  it("give each agent no tools, the model id and the JSON rule", () => {
    for (const spec of [foremanSpec("m"), inspectorSpec("m"), clerkSpec("m")]) {
      assert.deepEqual(spec.tools, []);
      assert.equal(spec.model, "m");
      assert.match(spec.instructions, /Answer with JSON only/);
    }
  });
});

describe("extractJsonObject", () => {
  it("reads plain JSON", () => {
    assert.deepEqual(extractJsonObject('{"a":1}'), { a: 1 });
  });

  it("reads JSON inside a fenced json block", () => {
    assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  });

  it("reads JSON with prose around it", () => {
    assert.deepEqual(extractJsonObject('Here: {"a":1} done.'), { a: 1 });
  });

  it("returns undefined without JSON", () => {
    assert.equal(extractJsonObject("no json"), undefined);
    assert.equal(extractJsonObject(42), undefined);
  });
});

describe("parseForemanAnswer", () => {
  it("keeps known jobs and skipped entries with their why", () => {
    const verdict = parseForemanAnswer(
      '{"jobs":[{"id":"a","why":"small"}],"skipped":[{"id":"b","why":"risky"},{"id":"zz","why":"x"}]}',
      CANDIDATES
    );
    assert.deepEqual(verdict, { ok: true, jobs: [{ id: "a", why: "small" }], skipped: [{ id: "b", why: "risky" }] });
  });

  it("explains each rejection", () => {
    assert.deepEqual(parseForemanAnswer("nope", CANDIDATES), { ok: false, reason: "the answer is not a JSON object" });
    assert.deepEqual(parseForemanAnswer('{"x":1}', CANDIDATES), { ok: false, reason: "jobs is missing" });
    assert.deepEqual(parseForemanAnswer('{"jobs":[{"id":"a"},{"id":"b"}]}', CANDIDATES, 1), {
      ok: false,
      reason: "more than 1 jobs"
    });
    assert.deepEqual(parseForemanAnswer('{"jobs":[{"why":"x"}]}', CANDIDATES), { ok: false, reason: "a job has no id" });
    assert.deepEqual(parseForemanAnswer('{"jobs":[{"id":"q"}]}', CANDIDATES), { ok: false, reason: "unknown job id q" });
    assert.deepEqual(parseForemanAnswer('{"jobs":[{"id":"a"},{"id":"a"}]}', CANDIDATES), {
      ok: false,
      reason: "job a is listed twice"
    });
  });

  it("cuts a long why to 200 characters", () => {
    const verdict = parseForemanAnswer(JSON.stringify({ jobs: [{ id: "a", why: LONG }] }), CANDIDATES);
    assert.equal(verdict.ok && verdict.jobs[0]?.why.length, 200);
  });

  it("accepts an empty jobs list", () => {
    assert.deepEqual(parseForemanAnswer('{"jobs":[]}', CANDIDATES), { ok: true, jobs: [], skipped: [] });
  });
});

describe("parseInspectorAnswer", () => {
  it("drops only committed jobs with keep false", () => {
    const answer = JSON.stringify({
      verdicts: [
        { id: "a", keep: false, reason: "unrelated" },
        { id: "b", keep: "no" },
        { id: "z", keep: false }
      ]
    });
    const verdict = parseInspectorAnswer(answer, ["a", "b"]);
    assert.equal(verdict.ok, true);
    assert.deepEqual(verdict.ok && verdict.drops, [{ id: "a", reason: "unrelated" }]);
  });

  it("rejects garbage", () => {
    assert.equal(parseInspectorAnswer("garbage", ["a"]).ok, false);
  });
});

describe("parseClerkAnswer", () => {
  const full = {
    headline: "Done\u2014mostly",
    notes: { didntMakeIt: "One job failed.", ready: "Two are ready.", stats: "| a |\n| b |" },
    tomorrow: ["one", "two", "three"]
  };

  it("parses a full answer and replaces dashes in the headline", () => {
    const verdict = parseClerkAnswer(JSON.stringify(full));
    assert.equal(verdict.ok, true);
    assert.equal(verdict.ok && verdict.headline, "Done, mostly");
  });

  it("drops a note with a table line and keeps two tomorrow items", () => {
    const verdict = parseClerkAnswer(JSON.stringify(full));
    assert.equal(verdict.ok && verdict.notes.stats, undefined);
    assert.deepEqual(verdict.ok && verdict.tomorrow, ["one", "two"]);
  });

  it("rejects a missing headline", () => {
    assert.deepEqual(parseClerkAnswer('{"notes":{}}'), { ok: false, reason: "headline is missing" });
  });
});

describe("createNightModel", () => {
  it("records one omega spend entry for a run", async () => {
    await withLedger(async (ledger) => {
      const base = functionModel({
        id: "test-model",
        honorsMaxOutputTokens: true,
        hardBudget: { estimateInputTokens: () => 1000 },
        respond: () => ({ content: '{"jobs":[]}', usage: { inputTokens: 1000, outputTokens: 200 } })
      });
      const model = createNightModel({
        ledger,
        label: "round-1",
        base,
        price: { inputPerMillionUsd: 1, outputPerMillionUsd: 2 }
      });
      await runAgent(foremanSpec(model.id), "brief", { providers: [model] });
      const entries = ledger.entries();
      assert.equal(entries.length, 1);
      const [entry] = entries;
      assert.equal(entry?.source, "omega");
      assert.equal(entry?.label, "round-1");
      assert.equal(entry?.model, "test-model");
      assert.equal(entry?.inputTokens, 1000);
      assert.equal(entry?.outputTokens, 200);
      assert.ok((entry?.micros ?? 0) > 0);
      assert.equal(ledger.spentMicros(), entry?.micros);
    });
  });

  // The 1024 default cut the Clerk's JSON in half once reasoning used part of it.
  it("gives each call room for a full JSON answer", async () => {
    await withLedger(async (ledger) => {
      const seen: (number | undefined)[] = [];
      const base = functionModel({
        id: "test-model",
        honorsMaxOutputTokens: true,
        hardBudget: { estimateInputTokens: () => 1000 },
        respond: (request: { maxOutputTokens?: number }) => {
          seen.push(request.maxOutputTokens);
          return { content: '{"jobs":[]}', usage: { inputTokens: 1000, outputTokens: 200 } };
        }
      });
      const model = createNightModel({ ledger, label: "clerk", base, price: { inputPerMillionUsd: 1, outputPerMillionUsd: 2 } });
      await runAgent(clerkSpec(model.id), "brief", { providers: [model] });
      assert.deepEqual(seen, [NIGHT_OUTPUT_TOKENS]);
      assert.ok(NIGHT_OUTPUT_TOKENS >= 4096);
    });
  });

  it("throws without a base model or an API key", async () => {
    await withLedger((ledger) => {
      assert.throws(() => createNightModel({ ledger, label: "round-1" }), /NP_ANTHROPIC_API_KEY is not set/);
    });
  });
});
