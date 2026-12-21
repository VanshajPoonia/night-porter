import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFacts } from "../src/report/facts.ts";
import type { ReportFacts } from "../src/report/facts.ts";
import { guardProse, problemIn } from "../src/report/proseGuard.ts";
import type { ReportProse } from "../src/report/render.ts";
import { NIGHT, withNight } from "./support/report-state.ts";

function withFacts(body: (facts: ReportFacts) => void): void {
  withNight((cfg) => {
    const facts = buildFacts(cfg, NIGHT);
    facts.landed.pushed = 9;
    facts.duty.gapsOver25 = [{ from: "a", to: "b", minutes: 198 }];
    facts.spend.spentMicros = 75_400;
    body(facts);
  });
}

test("a pushed or landed count must match the facts", () => {
  withFacts((facts) => {
    assert.ok(problemIn(facts, "26 jobs landed on the branch") !== null);
    assert.equal(problemIn(facts, "9 jobs pushed"), null);
    assert.equal(problemIn(facts, "Nine jobs pushed"), null);
  });
});

test("a gap length must match one of the gaps", () => {
  withFacts((facts) => {
    assert.ok(problemIn(facts, "one gap of 25 minutes") !== null);
    assert.equal(problemIn(facts, "a gap of 198 minutes"), null);
    assert.equal(problemIn(facts, "a 198-minute gap"), null);
  });
});

test("a dollar figure must be one of the ledger figures", () => {
  withFacts((facts) => {
    assert.ok(problemIn(facts, "It cost $0.0748.") !== null);
    assert.equal(problemIn(facts, "It cost $0.0754."), null);
  });
});

test("a claim that a list is incomplete is always a problem", () => {
  withFacts((facts) => {
    assert.ok(problemIn(facts, "the report only names five of them") !== null);
    assert.ok(problemIn(facts, "some are not listed here") !== null);
    assert.equal(problemIn(facts, "all 19 are listed"), null);
  });
});

test("guardProse swaps a bad headline, drops a bad note and bad tomorrow items, and lists each drop", () => {
  withFacts((facts) => {
    const plain: ReportProse = { headline: "plain headline", notes: {}, tomorrow: ["plain tomorrow"] };
    const prose: ReportProse = {
      headline: "26 jobs landed.",
      notes: { interruptions: "There was one gap of 25 minutes.", didntMakeIt: "The lint stayed red." },
      tomorrow: ["Check the 26 jobs pushed."]
    };
    const { prose: guarded, dropped } = guardProse(facts, prose, plain);
    assert.equal(guarded.headline, "plain headline");
    assert.equal(guarded.notes.interruptions, undefined);
    assert.equal(guarded.notes.didntMakeIt, "The lint stayed red.");
    assert.deepEqual(guarded.tomorrow, ["plain tomorrow"]);
    assert.deepEqual(dropped, [
      `the Clerk's headline was dropped: it said "26 jobs landed", the facts do not agree`,
      `the Clerk's interruptions note was dropped: it said "gap of 25", the facts do not agree`,
      `the Clerk's tomorrow item was dropped: it said "26 jobs pushed", the facts do not agree`
    ]);
  });
});

test("guardProse keeps true prose as it is", () => {
  withFacts((facts) => {
    const plain: ReportProse = { headline: "plain", notes: {}, tomorrow: ["plain tomorrow"] };
    const prose: ReportProse = { headline: "9 jobs pushed.", notes: { didntMakeIt: "Fine." }, tomorrow: ["Merge it."] };
    const result = guardProse(facts, prose, plain);
    assert.deepEqual(result.prose, prose);
    assert.deepEqual(result.dropped, []);
  });
});
