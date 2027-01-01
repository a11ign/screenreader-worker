/** Which sweep changed the page (A11-782). Marks as the capture writes them: no browser, no NVDA. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { sweepGrowth } from "./sweep-growth.ts";

const state = (beforeProbe: string, link: number | null, tabbable: number | null) => ({ event: "pageState", beforeProbe, link, tabbable });

test("18135: the link sweep grew the feed, and only the link sweep is named", () => {
  const marks = [
    state("sweep", 167, 234),
    state("sweep:heading", 167, 234),
    state("sweep:link", 167, 234),
    state("sweep:formField", 244, 321),
  ];
  assert.deepEqual(sweepGrowth(marks, { link: 244, tabbable: 321 }), [{ sweep: "link", link: [167, 244], tabbable: [234, 321] }]);
});

test("a page no sweep changed gives an empty list", () => {
  const marks = [state("sweep:heading", 10, 20), state("sweep:link", 10, 20)];
  assert.deepEqual(sweepGrowth(marks, { link: 10, tabbable: 20 }), []);
});

test("growth in the last sweep is seen through the census after it", () => {
  const marks = [state("sweep:heading", 10, 20), state("sweep:link", 10, 20)];
  assert.deepEqual(sweepGrowth(marks, { link: 10, tabbable: 31 }), [{ sweep: "link", link: [10, 10], tabbable: [20, 31] }]);
});

test("an unreadable census is null on that side, never no change", () => {
  const marks = [state("sweep:link", 10, 20)];
  assert.deepEqual(sweepGrowth(marks, null), [{ sweep: "link", link: [10, null], tabbable: [20, null] }]);
  assert.deepEqual(sweepGrowth([{ event: "pageState", beforeProbe: "sweep:link", error: "not counted" }], { link: 1, tabbable: 2 }),
    [{ sweep: "link", link: [null, 1], tabbable: [null, 2] }]);
});

test("only the sweeps' own pageState marks are read", () => {
  const marks = [state("sweep", 1, 1), state("focusOrder", 5, 5), { event: "other", beforeProbe: "sweep:x", link: 9 }, state("sweep:link", 10, 20)];
  assert.deepEqual(sweepGrowth(marks, { link: 10, tabbable: 20 }), []);
  assert.deepEqual(sweepGrowth([], { link: 10, tabbable: 20 }), []);
});
