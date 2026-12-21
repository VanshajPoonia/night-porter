import assert from "node:assert/strict";
import { test } from "node:test";
import { WAKE_SLACK_MS, wakeLine } from "../src/night.ts";
import { formatIst } from "../src/runlog.ts";

const HEARTBEAT = 10 * 60_000;

test("a heartbeat on time has no wake line", () => {
  assert.equal(wakeLine(0, 10 * 60_000, HEARTBEAT), null);
});

test("a heartbeat 3h18m late has a wake line with times only", () => {
  const t = Date.UTC(2026, 11, 18, 20, 0, 0);
  assert.equal(
    wakeLine(t, t + 198 * 60_000, HEARTBEAT),
    `woke after 3h18m without a heartbeat, last beat at ${formatIst(new Date(t))}`
  );
});

test("the boundary of heartbeat plus slack is not a wake", () => {
  assert.equal(wakeLine(0, HEARTBEAT + WAKE_SLACK_MS, HEARTBEAT), null);
  assert.notEqual(wakeLine(0, HEARTBEAT + WAKE_SLACK_MS + 1, HEARTBEAT), null);
});
