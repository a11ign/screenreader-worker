// A11-691: an abandoned capture holds the worker until its orphan has ended. Runs on Linux with fake attempts and
// a fake clock: `server.ts` needs guidepup, so the handler's decision lives in `abandoned-capture.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAttemptTracker, releaseAfterCapture, type SettleResult } from "./abandoned-capture.ts";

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
