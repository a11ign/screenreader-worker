import { strict as assert } from "node:assert";
import { join } from "node:path";

import { test } from "@rstest/core";

import { compare, loadJob, modelSweepS, report, stopCounts } from "./sweep-time-report.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "sweep-time");

test("the fixture's sweep time is the sum of prevMs and nextMs, skipping a failed and an unparsable record", () => {
  const job = loadJob(FIXTURE);
  assert.equal(job.length, 3);
  assert.equal(job.find((c) => c.port === 18144)?.sweepS, 25);
  assert.equal(job.find((c) => c.port === 18143)?.sweepS, 5);
  assert.equal(job.reduce((t, c) => t + c.sweepS, 0), 31.5);
});

test("the fixture's stop counts", () => {
  assert.deepEqual(stopCounts(loadJob(FIXTURE)), { deadline: 1, silent: 1 });
});

test("the six pages are listed with each channel's stop and rows", () => {
  const text = report("job", loadJob(FIXTURE), false).join("\n");
  assert.match(text, /:18144 p1: 25\.0 s.*links deadline\/deadline 3/);
  assert.match(text, /:18143 p1: 5\.0 s.*links silent\/silent 0/);
});

test("the model cuts a clean leaf sweep's forward walk to its new rows and charges a cut sweep the anchor", () => {
  const clean = { type: "heading", found: 4, prevMs: 10000, nextMs: 8000, prevCount: 4, prevStop: "exhausted" };
  assert.equal(modelSweepS(clean), 10 + 2.1);
  assert.equal(modelSweepS({ type: "link", found: 3, prevMs: 5000, nextMs: 2000, prevCount: 3, prevStop: "deadline" }), 8.5);
  assert.equal(modelSweepS({ type: "list", found: 1, prevMs: 1000, nextMs: 500, prevCount: 1, prevStop: "exhausted" }), 1.5);
});

test("two jobs give the change in sweep time and stop counts", () => {
  const job = loadJob(FIXTURE);
  assert.match(compare(job, job.slice(0, 1))[0], /sweep time -6\.5 s .*deadline\/deadline 0, silent\/silent -1/);
});
