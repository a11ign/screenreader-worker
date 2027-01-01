/** The run a walk that goes round repeats (A11-1220). */
import assert from "node:assert/strict";

import { test } from "@rstest/core";

import { repeatingRun } from "./tab-walk.ts";

const ids = (from: number, count: number) => Array.from({ length: count }, (_, i) => `|${from + i}`);
const laps = (run: (string | null)[], count: number) => Array.from({ length: count }, (_, i) => String(run[i % run.length]));

test("24 stops and then a run of 3 (18662's shape)", () => {
  const walked = [...ids(0, 24), ...laps(ids(100, 3), 126)];
  assert.deepEqual(repeatingRun(walked), { length: 3, firstAt: 24, laps: 42 });
});

test("no loop: every stop distinct, or no stop at all", () => {
  assert.equal(repeatingRun(ids(0, 150)), null);
  assert.equal(repeatingRun([]), null);
});

test("one lap and part of a second is not a loop; two full laps are", () => {
  assert.equal(repeatingRun([...ids(0, 5), ...ids(0, 4)]), null);
  assert.deepEqual(repeatingRun([...ids(0, 5), ...ids(0, 5)]), { length: 5, firstAt: 0, laps: 2 });
});

test("a run the walk left is not one it ended in", () => {
  const walked = [...laps(ids(0, 3), 9), ...ids(50, 4)];
  assert.equal(repeatingRun(walked), null);
});

test("a stop with no identity matches none", () => {
  assert.equal(repeatingRun([null, null, null, null]), null);
  assert.equal(repeatingRun(["|1", null, "|1", null]), null);
  assert.deepEqual(repeatingRun([null, "|1", "|2", "|1", "|2"]), { length: 2, firstAt: 1, laps: 2 });
});

test("the whole walk going round", () => {
  const walked = laps(ids(0, 10), 150);
  assert.deepEqual(repeatingRun(walked), { length: 10, firstAt: 0, laps: 15 });
});
