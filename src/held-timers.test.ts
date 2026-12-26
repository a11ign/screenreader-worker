// Held timers, the half that needs no browser (A11-974): the record the reports build, the wait, and the wrappers
// around the worker's own page scripts.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  HELD_BINDING, HELD_LIST_CAP, HELD_WAIT_MAX_MS, PENDING_EXPRESSION, createHeldRecord, functionWithRealTimers,
  setHoldingTimers, waitForHeld, withRealTimers, type HeldWaitSeams,
} from "./held-timers.ts";

const report = (contextId: number, payload: unknown, sessionId?: string) =>
  ({ method: "Runtime.bindingCalled", sessionId, params: { name: HELD_BINDING, executionContextId: contextId, payload: JSON.stringify(payload) } });
const opened = (contextId: number, path = "/") => report(contextId, { kind: "document", origin: "http://p", path });
const change = (bucket: string, count: number) => ({ kind: "changed", bucket, count, first: Array(Math.min(count, HELD_LIST_CAP)).fill({ element: "p" }) });

test("each document keeps what it parked and changed, the lists capped and the counts whole, after it has gone", () => {
  const record = createHeldRecord();
  record.handle(opened(1, "/a"));
  for (let i = 0; i < 25; i++) record.handle(report(1, { kind: "parked", type: "chains", delay: i }));
  record.handle(report(1, { kind: "ranAfterInput" }));
  record.handle(report(1, change("unprompted", 30)));
  record.handle(report(1, change("unprompted", 5)));
  record.handle(report(1, change("afterInput", 1)));
  record.handle({ method: "Runtime.executionContextDestroyed", params: { executionContextId: 1 } });
  const [document] = record.documents();
  assert.equal(document.path, "/a");
  assert.equal(document.wait, "notWaited");
  assert.equal(document.parked.chains, 25);
  assert.equal(document.parked.delays.length, HELD_LIST_CAP);
  assert.equal(document.ranAfterInput, 1);
  assert.equal(document.changes.unprompted.count, 35);
  assert.equal(document.changes.unprompted.first.length, HELD_LIST_CAP);
  assert.equal(document.changes.afterInput.count, 1);
  assert.deepEqual(record.live(), []);
});

test("a report from another process, from no known document or that is not one is dropped", () => {
  const record = createHeldRecord();
  record.handle(opened(1));
  record.handle(opened(2, "/other-session"));
  record.handle({ method: "Runtime.executionContextsCleared" });
  record.handle(report(1, { kind: "ranAfterInput" }));
  record.handle(opened(3, "/child"));
  record.handle(report(3, { kind: "parked", type: "made-up", delay: 1 }, undefined));
  record.handle(report(3, { kind: "ranAfterInput" }, "another-process"));
  record.handle(report(3, null));
  record.handle({ method: "Runtime.bindingCalled", params: { name: HELD_BINDING, executionContextId: 3, payload: "not json" } });
  assert.equal(record.documents().length, 3);
  assert.ok(record.documents().every((d) => d.ranAfterInput === 0 && d.parked.delays.length === 0));
  assert.deepEqual(record.live().map(([id]) => id), [3]);
});

function seams(pendingAt: (t: number) => number) {
  const record = createHeldRecord();
  record.handle(opened(7));
  let t = 0;
  const asked: string[] = [];
  const all: HeldWaitSeams = {
    record, now: () => t, sleep: async (ms) => { t += ms; },
    evaluate: async (expression) => { asked.push(expression); return expression === PENDING_EXPRESSION ? pendingAt(t) : undefined; },
  };
  return { all, record, asked, time: () => t };
}

test("the wait ends once nothing has been left to run for a while, and then starts the change watch", async () => {
  const held = seams((t) => (t < 1_000 ? 2 : 0));
  assert.equal(await waitForHeld(held.all), "still");
  assert.ok(held.time() >= 1_500, "quiet for 500 ms after the last timer");
  assert.equal(held.record.documents()[0].wait, "still");
  assert.match(held.asked.at(-1)!, /watch\(\)/);
});

test("a page that always has a timer left is let go at the ceiling, and the record says so", async () => {
  const held = seams(() => 1);
  assert.equal(await waitForHeld(held.all), "ceiling");
  assert.ok(held.time() >= HELD_WAIT_MAX_MS && held.time() < HELD_WAIT_MAX_MS + 1_000);
  assert.equal(held.record.documents()[0].wait, "ceiling");
});

test("while timers are held, the worker's page scripts name the real ones, a function declaration too", () => {
  const page = { setTimeout: () => "held", __a11yHeld: { real: { setTimeout: () => "real" } } };
  const run = (source: string) => new Function("globalThis", "setTimeout", `return (${source});`)(page, page.setTimeout);
  setHoldingTimers(true);
  try {
    assert.equal(run(withRealTimers("setTimeout()")), "real");
    assert.equal(run(functionWithRealTimers("function (a) { return setTimeout() + a; }"))("!"), "real!");
  } finally {
    setHoldingTimers(false);
  }
  assert.equal(run(withRealTimers("setTimeout()")), "held");
});
