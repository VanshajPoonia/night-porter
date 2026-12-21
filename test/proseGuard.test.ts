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
    facts.duty.asleepMinutes = 198;
    facts.duty.spanMinutes = 478;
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

test("nearby wordings of a wrong gap, dollar figure or pushed count are problems", () => {
  withFacts((facts) => {
    for (const text of [
      "the gap was 25 min",
      "a 25 minute pause",
      "slept 25 minutes",
      "a 25-minute gap",
      "$0.07 spent in all",
      "twenty six jobs pushed",
      "26 commits landed"
    ]) {
      assert.ok(problemIn(facts, text) !== null, text);
    }
  });
});

test("true wordings of a gap, dollar figure or pushed count are not problems", () => {
  withFacts((facts) => {
    for (const text of [
      "a gap of 3h18m",
      "a gap of 3 hours 18 minutes",
      "a gap of 3 hours and 18 minutes",
      "ran 7h58m with a 3h18m gap",
      "round 3 pushed the branch",
      "Nine jobs pushed",
      "5 rounds in 12 minutes",
      "spent $0.08",
      "spent $0.0754 of $2",
      "3 hits and 3 miles"
    ]) {
      assert.equal(problemIn(facts, text), null, text);
    }
  });
});

test("with no gaps in the facts, a gap length is a problem and no gap is not", () => {
  withFacts((facts) => {
    facts.duty.gapsOver25 = [];
    facts.duty.asleepMinutes = 0;
    assert.ok(problemIn(facts, "a gap of 25 minutes") !== null);
    assert.equal(problemIn(facts, "there was no gap"), null);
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
      `the Clerk's interruptions note was dropped: it said "25 minutes", the facts do not agree`,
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
