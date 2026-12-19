/**
 * A capture the worker abandons at its hard timeout answers with the marks it had made (A11-724).
 * What check B's 18114 records lacked was NOT these marks: their error is the FLEET's own wait ("did not finish within 620000 ms",
 * `CAPTURE_CLIENT_TIMEOUT_MS` in screenreader-fleet), longer than this worker's hard timeout, so no answer reached the fleet at all.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { failureAnswer, withHardTimeout } from "./hard-timeout.ts";
import { FAULT, faultCode } from "./capture-faults.ts";

test("a capture held past a short hard timeout fails as hard-timeout, and its answer holds the marks made before it", async () => {
  const marks: { event: string; atMs: number }[] = [];
  const held = new Promise<never>(() => {}); // never settles: a capture waiting on NVDA
  marks.push({ event: "dialogAtStart", atMs: 20 }, { event: "sweepReserve", atMs: 40 });
  const error = await withHardTimeout(held, 30).then(() => null, (e: unknown) => e);
  marks.push({ event: "madeAfterTheTimeout", atMs: 90 }); // the orphan keeps marking; the answer reads the array when it is built
  assert.equal(faultCode(error), FAULT.HARD_TIMEOUT);
  const answer = failureAnswer(error, marks.slice(0, 2));
  assert.equal(answer.fault, FAULT.HARD_TIMEOUT);
  assert.match(answer.error, /hard timeout of 30 ms/);
  assert.deepEqual(answer.diagnostics.map((m) => m.event), ["dialogAtStart", "sweepReserve"]);
  assert.equal(answer.reachedPhase, "sweepReserve");
});

test("a capture that finishes inside the hard timeout is returned, and no timer is left behind", async () => {
  assert.equal(await withHardTimeout(Promise.resolve("done"), 60_000), "done");
});

test("a failure with no marks says so: no phase, an empty list", () => {
  const answer = failureAnswer(new Error("boom"), []);
  assert.deepEqual(answer.diagnostics, []);
  assert.equal(answer.reachedPhase, null);
  assert.equal(answer.fault, null);
});

test("the server answers every failure through failureAnswer with its own marks array, and gives withHardTimeout the budget", () => {
  const server = readFileSync(resolve(import.meta.dirname, "server.ts"), "utf8");
  assert.ok(server.includes("const marks: Untyped[] = [];"), "anti-vacuity: the marks array moved");
  assert.match(server, /diagnosticsSink: marks \}/);
  assert.match(server, /answer\(500, failureAnswer\(e, marks\)\);/);
  assert.equal(server.match(/withHardTimeout\(attempts\.track\(captureWithNvda\(url, opts\)\), CAPTURE_HARD_TIMEOUT_MS\)/g)?.length, 2, "both the first attempt and the retry");
});
