import assert from "node:assert/strict";
import { test } from "node:test";
import { compareText } from "../src/observe/sort.ts";

test("compareText orders ascii text", () => {
  assert.equal(compareText("a", "b"), -1);
  assert.equal(compareText("b", "a"), 1);
  assert.deepEqual(["pear", "apple", "fig"].sort(compareText), ["apple", "fig", "pear"]);
});

test("compareText puts /board before /board/plan", () => {
  assert.equal(compareText("/board", "/board/plan"), -1);
  assert.equal(compareText("/board/plan", "/board"), 1);
});

test("compareText follows code unit order for punctuation and case", () => {
  assert.equal(compareText("[", "Z"), 1);
  assert.equal(compareText("[", "a"), -1);
  assert.equal(compareText("Z", "a"), -1);
  assert.equal(compareText("B", "a"), -1);
});

test("compareText gives 0 for equal strings", () => {
  assert.equal(compareText("same", "same"), 0);
  assert.equal(compareText("", ""), 0);
});
