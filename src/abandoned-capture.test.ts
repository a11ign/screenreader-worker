// A11-691: an abandoned capture holds the worker until its orphan has ended. Runs on Linux with fake attempts and
// a fake clock: `server.ts` needs guidepup, so the handler's decision lives in `abandoned-capture.ts`.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { createAttemptTracker, createWorkerRelease, endFrozenAttempt, isAbandonment, releaseAfterCapture, type LastAbandoned, type SettleResult } from "./abandoned-capture.ts";
import { captureFault, FAULT } from "./capture-faults.ts";

const deferred = () => {
  let settle!: () => void;
  let fail!: (e: Error) => void;
  const promise = new Promise<void>((resolve, reject) => { settle = resolve; fail = reject; });
  return { promise, settle, fail };
};

/** A clock and a sleep that move only when the test says so. */
function fakeClock() {
  let t = 0;
  const timers: { at: number; wake: () => void }[] = [];
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((resolve) => { timers.push({ at: t + ms, wake: resolve }); }),
    advance(ms: number) {
      t += ms;
      for (const timer of timers.filter((x) => x.at <= t)) timer.wake();
    },
  };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("an attempt that settles 5 s after abandonment is waited for", async () => {
  const tracker = createAttemptTracker();
  const clock = fakeClock();
  const orphan = deferred();
  tracker.track(orphan.promise);
  const waiting = tracker.untilAbandonedSettled({ capMs: 520_000, ...clock });
  clock.advance(5_000);
  orphan.settle();
  assert.deepEqual(await waiting, { waitedMs: 5_000, settled: true });
});

test("two attempts that run at once are both waited for", async () => {
  // The handler aborts the orphan before it waits, so a retry cannot START afterwards (`captureWithLocalRecovery`
  // checks the signal again after its recovery); what can happen is two attempts running when the wait begins.
  const tracker = createAttemptTracker();
  const clock = fakeClock();
  const first = deferred();
  const second = deferred();
  tracker.track(first.promise);
  tracker.track(second.promise);
  let result: SettleResult | null = null;
  const waiting = tracker.untilAbandonedSettled({ capMs: 520_000, ...clock }).then((r) => { result = r; });
  first.settle();
  await tick();
  assert.equal(result, null, "one attempt is still running");
  second.settle();
  await waiting;
  assert.equal((result as SettleResult | null)?.settled, true);
});

test("an attempt that rejects is forgotten, and its caller still sees the rejection", async () => {
  const tracker = createAttemptTracker();
  const failing = deferred();
  const seen = assert.rejects(tracker.track(failing.promise), /boom/);
  assert.equal(tracker.running(), 1);
  failing.fail(new Error("boom"));
  await seen;
  await tracker.idle();
  assert.equal(tracker.running(), 0);
});

test("an attempt that never settles is reported unsettled at the cap, and a later settle is seen", async () => {
  const tracker = createAttemptTracker();
  const clock = fakeClock();
  const orphan = deferred();
  tracker.track(orphan.promise);
  const waiting = tracker.untilAbandonedSettled({ capMs: 520_000, ...clock });
  clock.advance(520_000);
  assert.deepEqual(await waiting, { waitedMs: 520_000, settled: false });
  assert.equal(tracker.running(), 1);
  let idle = false;
  const idling = tracker.idle().then(() => { idle = true; });
  await tick();
  assert.equal(idle, false);
  orphan.settle();
  await idling;
  assert.equal(tracker.running(), 0);
});

test("an attempt that already settled is not waited for", async () => {
  const tracker = createAttemptTracker();
  const clock = fakeClock();
  const done = deferred();
  tracker.track(done.promise);
  done.settle();
  await tick();
  assert.deepEqual(await tracker.untilAbandonedSettled({ capMs: 520_000, ...clock }), { waitedMs: 0, settled: true });
});

// The handler's decision, "may the next capture start?", run with the real function and fake collaborators.
function fakeHandler(abandoned: boolean) {
  const events: string[] = [];
  const orphan = deferred();
  const cleanupDone = deferred();
  const capSleep = deferred();
  const tracker = createAttemptTracker();
  tracker.track(orphan.promise);
  const step = {
    abandoned,
    cleanup: () => { events.push("cleanup"); return cleanupDone.promise; },
    untilSettled: async () => {
      events.push("wait");
      return Promise.race([
        tracker.idle().then((): SettleResult => ({ waitedMs: 1, settled: true })),
        capSleep.promise.then((): SettleResult => ({ waitedMs: 520_000, settled: false })),
      ]);
    },
    untilIdle: () => tracker.idle(),
    onStillRunning: () => { events.push("still-running"); },
    onSettled: (r: SettleResult) => { events.push(`settled:${r.settled}`); },
    release: () => { events.push("release"); },
  };
  return { events, orphan, cleanupDone, capSleep, run: () => releaseAfterCapture(step) };
}

test("an abandoned capture releases the worker only after the orphan has ended", async () => {
  const h = fakeHandler(true);
  const done = h.run();
  await tick();
  assert.deepEqual(h.events, ["cleanup"], "cleanup first, and no release");
  h.cleanupDone.settle();
  await tick();
  assert.deepEqual(h.events, ["cleanup", "wait"]);
  h.orphan.settle();
  await done;
  assert.deepEqual(h.events, ["cleanup", "wait", "settled:true", "release"]);
});

test("past the cap an abandoned capture says so and still holds the worker until the orphan ends", async () => {
  const h = fakeHandler(true);
  const done = h.run();
  h.cleanupDone.settle();
  await tick();
  h.capSleep.settle();
  await tick();
  assert.deepEqual(h.events, ["cleanup", "wait", "still-running"], "no release while the orphan runs");
  h.orphan.settle();
  await done;
  assert.deepEqual(h.events, ["cleanup", "wait", "still-running", "settled:true", "release"]);
});

test("a capture that was not abandoned releases the worker without waiting", async () => {
  const h = fakeHandler(false);
  await h.run();
  assert.deepEqual(h.events, ["cleanup", "release"], "no wait, and not held for the cleanup either");
});

test("an abandoned capture whose cleanup throws is still released after the orphan", async () => {
  const h = fakeHandler(true);
  const done = h.run();
  h.cleanupDone.fail(new Error("cleanup failed"));
  await tick();
  h.orphan.settle();
  await done;
  assert.equal(h.events.at(-1), "release");
});

// The server's own decision, run for real: the abandonment is read from the capture's error, and `busy` is withheld.
function workerRelease() {
  const events: string[] = [];
  const tracker = createAttemptTracker();
  const orphan = deferred();
  tracker.track(orphan.promise);
  const clock = fakeClock();
  const last: LastAbandoned[] = [];
  const release = createWorkerRelease({
    attempts: tracker, capMs: 520_000, now: clock.now, sleep: clock.sleep,
    endBrowser: async (abandoned) => { events.push(`endBrowser:${abandoned}`); },
    log: (line) => events.push(`log:${line.trim()}`),
    setLastAbandoned: (l) => last.push(l),
    release: () => events.push("release"),
  });
  return { events, orphan, clock, last, release };
}

test("isAbandonment is true for the hard timeout, the renderer limit and a JavaScript dialog only", () => {
  assert.equal(isAbandonment(captureFault(FAULT.HARD_TIMEOUT, "x")), true);
  assert.equal(isAbandonment(captureFault(FAULT.RENDERER_OVER_LIMIT, "x")), true);
  assert.equal(isAbandonment(captureFault(FAULT.PAGE_JS_DIALOG, "x")), true);
  assert.equal(isAbandonment(new Error("plain")), false);
  assert.equal(isAbandonment(null), false);
});

test("the worker release holds busy for a hard timeout until the orphan ends, and records it", async () => {
  const h = workerRelease();
  const done = h.release({ url: "http://x/a", failure: captureFault(FAULT.HARD_TIMEOUT, "late") });
  await tick();
  assert.ok(!h.events.includes("release"), "busy is withheld while the orphan runs");
  assert.ok(h.events.includes("endBrowser:true"));
  h.clock.advance(3_000);
  h.orphan.settle();
  await done;
  assert.equal(h.events.at(-1), "release");
  assert.deepEqual(h.last, [{ url: "http://x/a", fault: FAULT.HARD_TIMEOUT, waitedMs: 3_000, settled: true }]);
});

test("the worker release past the cap reports the orphan as still running and keeps busy withheld", async () => {
  const h = workerRelease();
  const done = h.release({ url: "http://x/b", failure: captureFault(FAULT.RENDERER_OVER_LIMIT, "big") });
  await tick();
  h.clock.advance(520_000);
  await tick();
  assert.deepEqual(h.last, [{ url: "http://x/b", fault: FAULT.RENDERER_OVER_LIMIT, waitedMs: 520_000, settled: false }]);
  assert.ok(!h.events.includes("release"));
  h.orphan.settle();
  await done;
  assert.equal(h.events.at(-1), "release");
});

test("the worker release frees busy at once for an ordinary failure or a success", async () => {
  for (const failure of [new Error("ordinary"), null]) {
    const h = workerRelease(); // its orphan never settles: a wait would hang this test
    await h.release({ url: "http://x/c", failure });
    assert.deepEqual(h.events, ["endBrowser:false", "release"]);
    assert.deepEqual(h.last, []);
  }
});

test("a frozen attempt is still running, so it is an abandonment (A11-1161)", () => {
  assert.equal(isAbandonment(captureFault(FAULT.EDGE_FROZEN, "frozen")), true);
});

test("a frozen attempt has NVDA stopped, its browser ended and is waited for, in that order", async () => {
  const tracker = createAttemptTracker();
  const attempt = deferred();
  tracker.track(attempt.promise);
  const done: string[] = [];
  const ended = await endFrozenAttempt({
    attempts: tracker,
    stopScreenReader: async () => { done.push("reader"); throw new Error("already gone"); },
    endBrowser: async () => { done.push("browser"); setImmediate(() => { done.push("attempt"); attempt.settle(); }); },
    log: () => undefined,
  });
  assert.equal(ended, true);
  assert.deepEqual(done, ["reader", "browser", "attempt"]);
});

test("a frozen attempt that does not stop in time is not taken again", async () => {
  const tracker = createAttemptTracker();
  tracker.track(deferred().promise);
  const lines: string[] = [];
  const startedAt = Date.now();
  const ended = await endFrozenAttempt({
    attempts: tracker, stopScreenReader: async () => undefined, endBrowser: async () => undefined, log: (line) => lines.push(line), settleMs: 20,
  });
  assert.equal(ended, false);
  assert.match(lines.join(), /not taken again/);
  assert.ok(Date.now() - startedAt < 4_000, "the limit asked for is the one waited");
});
