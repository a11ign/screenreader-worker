import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ACTION_GRANT_MS, AWAIT_GRANT_CHUNK_MS, AWAIT_GRANT_MAX_MS, SETTLE_CHUNK_MS, SETTLE_MAX_MS, SETTLE_QUIET_MS,
  createVirtualTime, deadlineEndsWalk, holdTimeBetweenActions, settleUnderPausedTime, withTimeRunning,
} from "./frozen-time.ts";

test("the wrappers await the original, then grant ACTION_GRANT_MS once", async () => {
  const order: string[] = [];
  const nvda: Record<string, unknown> = { press: async () => { order.push("press"); return "spoken"; }, other: () => "x" };
  const release = holdTimeBetweenActions(nvda, async (ms) => { order.push(`grant ${ms}`); return true; });
  assert.equal(await (nvda.press as () => Promise<string>)(), "spoken");
  assert.deepEqual(order, ["press", `grant ${ACTION_GRANT_MS}`]);
  release();
});

test("release restores an own method and removes a prototype shadow", async () => {
  class Nvda { async press() { return "proto"; } }
  const withProto = new Nvda() as unknown as Record<string, unknown>;
  const own = async () => "own";
  const withOwn: Record<string, unknown> = { perform: own };
  const r1 = holdTimeBetweenActions(withProto, async () => true);
  const r2 = holdTimeBetweenActions(withOwn, async () => true);
  assert.notEqual(withOwn.perform, own);
  r1(); r2();
  assert.equal(Object.hasOwn(withProto, "press"), false);
  assert.equal(withOwn.perform, own);
});

test("withTimeRunning with no controller is a passthrough", async () => {
  assert.equal(await withTimeRunning(async () => 7), 7);
});

test("withTimeRunning grants chunks until the promise settles", async () => {
  const grants: number[] = [];
  let release: () => void = () => undefined;
  const release0 = holdTimeBetweenActions({}, async (ms) => { grants.push(ms); if (grants.length === 3) release(); return true; });
  try {
    const out = await withTimeRunning(() => new Promise<string>((resolve) => { release = () => resolve("ok"); }));
    assert.equal(out, "ok");
    assert.deepEqual(grants, [AWAIT_GRANT_CHUNK_MS, AWAIT_GRANT_CHUNK_MS, AWAIT_GRANT_CHUNK_MS]);
  } finally { release0(); }
});

test("withTimeRunning stops granting at the cap", async () => {
  let total = 0;
  const release0 = holdTimeBetweenActions({}, async (ms) => { total += ms; return true; });
  try {
    const never = new Promise<string>(() => undefined);
    const raced = await Promise.race([withTimeRunning(() => never), new Promise((r) => setTimeout(() => r("capped"), 500))]);
    assert.equal(raced, "capped");
    assert.equal(total, AWAIT_GRANT_MAX_MS);
  } finally { release0(); }
});

test("a pause and a grant send the policy and wait for the budget event", async () => {
  const sent: object[] = [];
  const time = createVirtualTime({ send: async (_m, p) => { sent.push(p ?? {}); } });
  assert.equal(await time.grant(100), false, "not paused yet: nothing is granted");
  assert.deepEqual(await time.pause(), { ok: true, error: null });
  const granted = time.grant(250);
  await new Promise((r) => setImmediate(r));
  time.handle({ method: "Emulation.virtualTimeBudgetExpired" });
  assert.equal(await granted, true);
  assert.deepEqual(sent, [{ policy: "pause" }, { policy: "advance", budget: 250 }]);
  assert.deepEqual(time.stats, { grants: 1, grantedMs: 250, awaitedEvaluates: 0, grantTimeouts: 0 });
});

test("a grant with no budget event re-pauses, is counted, and resolves false", async () => {
  const sent: { policy?: string }[] = [];
  const time = createVirtualTime({ send: async (_m, p) => { sent.push(p ?? {}); }, wallTimeoutMs: 20 });
  await time.pause();
  assert.equal(await time.grant(100), false);
  assert.equal(time.stats.grantTimeouts, 1);
  assert.equal(time.stats.grants, 0);
  assert.equal(sent.at(-1)?.policy, "pause");
});

test("a pause the browser refuses is reported, not thrown", async () => {
  const time = createVirtualTime({ send: async () => { throw new Error("CDP error: nope"); } });
  assert.deepEqual(await time.pause(), { ok: false, error: "CDP error: nope" });
  assert.equal(time.isPaused(), false);
});

function settleSeams(mutationsAt: (grantedMs: number) => number, inFlight: () => number = () => 0) {
  let granted = 0;
  const waits: number[] = [];
  return {
    granted: () => granted, waits,
    seams: {
      inFlight, grant: async (ms: number) => { granted += ms; return true; },
      mutations: async () => mutationsAt(granted),
      waitWall: async (ms: number) => { waits.push(ms); }, wallNow: () => 0,
    },
  };
}

test("settling grants until the DOM has been quiet for the fixed virtual interval, and says how much it used", async () => {
  const run = settleSeams((granted) => (granted < 700 ? Math.floor(granted / 100) : 7));
  const result = await settleUnderPausedTime(run.seams);
  assert.deepEqual(result, { grantedMs: 700 + SETTLE_QUIET_MS, quietMs: SETTLE_QUIET_MS, settled: true, wallCapped: false });
});

test("a page that never goes quiet is bounded at the same virtual time every pass", async () => {
  const first = await settleUnderPausedTime(settleSeams((granted) => granted).seams);
  const second = await settleUnderPausedTime(settleSeams((granted) => granted).seams);
  assert.deepEqual(first, { grantedMs: SETTLE_MAX_MS, quietMs: 0, settled: false, wallCapped: false });
  assert.deepEqual(second, first);
});

test("settling grants nothing while a request is pending, and the wall wait is not page time", async () => {
  let pending = 3;
  const run = settleSeams(() => 0, () => (pending-- > 0 ? 1 : 0));
  const result = await settleUnderPausedTime(run.seams);
  assert.equal(run.waits.length, 3);
  assert.equal(result.grantedMs, SETTLE_QUIET_MS);
  assert.ok(SETTLE_CHUNK_MS > 0);
});

test("the focus walk's wall-clock deadline ends it only when the page's time is not held", () => {
  assert.equal(deadlineEndsWalk(2_000, 1_000), true, "not frozen: the deadline ends the walk, as it always did");
  assert.equal(deadlineEndsWalk(500, 1_000), false);
  const release = holdTimeBetweenActions({}, async () => true);
  try { assert.equal(deadlineEndsWalk(2_000, 1_000), false, "frozen: the walk ends on its stop count"); } finally { release(); }
});

test("a stale expiry event after a timed-out grant does not complete the next grant", async () => {
  let clock = 0;
  const time = createVirtualTime({ send: async () => undefined, readClock: async () => clock, wallTimeoutMs: 30 });
  await time.pause();
  assert.equal(await time.grant(250), false, "no event: the first grant times out");
  let secondDone = false;
  const second = time.grant(250).then((ran) => { secondDone = true; return ran; });
  await new Promise((r) => setTimeout(r, 5));
  time.handle({ method: "Emulation.virtualTimeBudgetExpired" }); // the first grant's late event; the clock has not moved
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(secondDone, false, "the stale event must not complete the second grant");
  clock = 250; // the second grant's time runs
  time.handle({ method: "Emulation.virtualTimeBudgetExpired" });
  assert.equal(await second, true);
  assert.equal(time.stats.grants, 1);
  assert.equal(time.stats.grantedMs, 250);
});
