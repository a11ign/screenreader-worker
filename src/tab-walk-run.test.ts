/**
 * The Tab walk's endings (A11-710), driven through `runTabWalk` over a scripted page and a fake clock, so no NVDA or browser is needed.
 * The walk's length is the page's or the cap's, never the clock's; a press that does not answer, or a clock past the limit before a press, fails the capture.
 */
import { test } from "node:test";
import { rs } from "@rstest/core";
import assert from "node:assert/strict";
import {
  FULL_WALK_MS, LATE_WALK_MS, MAX_TAB_STOPS, STOP_LIMIT_MS, WALK_CLOSE_MS, nextWalkStep, runTabWalk, stopIfAbandoned, walkLimitAt,
  type LeftPageEvidence, type WalkSeams, type WalkState,
} from "./tab-walk.ts";
import { FAULT } from "./capture-faults.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { atOwnPace, runningPace } from "./own-nvda/pace.ts";

const EDGE_BACK = "Back, button, focused, Press to go back (Alt plus Left arrow)";

/** A page of `total` tab stops in a ring. `leaveAt`: the Tab onto that stop reports the document without focus (until recovered). */
function scriptedPage(opts: {
  total: number; msPerStep: number; leaveAt?: number; tabbableAfter?: number | null; recoverWorks?: boolean; uiAt?: number; startMs?: number;
}) {
  let clock = opts.startMs ?? 0;
  let pos = -1;
  let recovered = false;
  const calls = { confirm: 0, retry: 0, restart: 0, start: 0 };
  const events: string[] = [];
  const press = async (state: WalkState) => {
    events.push("press");
    clock += opts.msPerStep;
    pos += 1;
    const at = pos % opts.total;
    const left = opts.leaveAt !== undefined && !recovered && (pos === opts.leaveAt || (opts.recoverWorks === false && calls.retry > 0));
    const phrase = opts.uiAt === pos ? EDGE_BACK : `stop ${at}, link`;
    const step = nextWalkStep(state, { phrase, inPage: left ? false : true, identity: left ? null : `|${at + 1}`, pageAnswered: true });
    return { ...step, phrase };
  };
  const seams: WalkSeams = {
    press, now: () => clock,
    startAtDocument: async () => { calls.start += 1; events.push("start"); return { reset: { scope: "document" }, heldBefore: "button #accept", heldAfter: null }; },
    restartAtDocumentStart: async () => { calls.restart += 1; },
    firstStopRead: async () => null,
    confirmLeftPage: async (): Promise<LeftPageEvidence> => { calls.confirm += 1; return { tabbableAfter: opts.tabbableAfter ?? null, focus: null }; },
    retryFromLastStop: async (state) => {
      calls.retry += 1;
      recovered = opts.recoverWorks ?? true;
      pos -= recovered ? 1 : 0; // the retry re-presses Tab from the last stop
      return press(state);
    },
  };
  return { seams, calls, events, clock: () => clock };
}

const NO_LIMIT = Number.POSITIVE_INFINITY;

test("cycle end: focus returns to the first stop, so the walk ends cycled with one lap recorded", async () => {
  const page = scriptedPage({ total: 12, msPerStep: 900 });
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(walk.stop, "cycled");
  assert.equal(walk.stops.length, 12);
});

test("cap end: a 400-stop page ends at exactly the cap, at a slow pace and at a fast one", async () => {
  for (const msPerStep of [1200, 500]) {
    const page = scriptedPage({ total: 400, msPerStep });
    const walk = await runTabWalk(page.seams, walkLimitAt(0, 420_000));
    assert.equal(walk.stop, "cap", `pace ${msPerStep}`);
    assert.equal(walk.stops.length, MAX_TAB_STOPS, `pace ${msPerStep}`);
  }
});

test("a slow page is recorded (A11-1071): 1.5 s a stop, the walk begun at the capture's deadline, ends cap with 150 stops", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 1500, startMs: 420_000 });
  const walk = await runTabWalk(page.seams, walkLimitAt(page.clock(), 420_000));
  assert.equal(walk.stop, "cap");
  assert.equal(walk.stops.length, MAX_TAB_STOPS);
  assert.equal(page.clock(), 645_000, "225 s of walk past the capture's deadline");
});

test("a walk begun 15 s past the capture's deadline still gets its full walk", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 1500, startMs: 435_000 });
  assert.equal((await runTabWalk(page.seams, walkLimitAt(page.clock(), 420_000))).stop, "cap");
});

test("a walk begun 100 s past the deadline that is too slow fails with the walk's own fault, no later than the bound", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 1500, startMs: 520_000 });
  const bound = 420_000 + FULL_WALK_MS + LATE_WALK_MS;
  await assert.rejects(runTabWalk(page.seams, walkLimitAt(page.clock(), 420_000)), (error: Error & { code?: string }) => error.code === FAULT.FOCUS_WALK_DEADLINE);
  assert.ok(page.clock() <= bound + 1_500, `failed at ${page.clock()}, one press past ${bound} at the most`);
});

test("a walk that has its 150 stops is complete, whatever the clock says: the limit passes during the last press", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 1000 });
  const walk = await runTabWalk(page.seams, 149_500);
  assert.equal(walk.stop, "cap");
  assert.equal(walk.stops.length, MAX_TAB_STOPS);
});

test("deadline is a failure: a walk that reaches the limit before a press throws FOCUS_WALK_DEADLINE and records no walk", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 2500 });
  await assert.rejects(runTabWalk(page.seams, walkLimitAt(0, 0)), (error: Error & { code?: string }) => {
    assert.equal(error.code, FAULT.FOCUS_WALK_DEADLINE);
    assert.match(error.message, /after 91 stop\(s\)/);
    return true;
  });
});

test("the limit is the full walk after the later of the start and the deadline, and no more than 15 s past a full walk after the deadline", () => {
  assert.equal(FULL_WALK_MS, 225_000);
  assert.equal(LATE_WALK_MS, 15_000);
  assert.equal(walkLimitAt(100_000, 420_000), 645_000);
  assert.equal(walkLimitAt(430_000, 420_000), 655_000);
  assert.equal(walkLimitAt(500_000, 420_000), 660_000);
});

test("an attempt that will be abandoned sooner stops the walk 10 s before that, so a retry's walk ends with its own fault", () => {
  assert.equal(WALK_CLOSE_MS, 10_000);
  assert.equal(walkLimitAt(100_000, 420_000, 500_000), 490_000);
  assert.equal(walkLimitAt(100_000, 420_000, 900_000), 645_000);
});

test("the ladder: start-up, the budget and a full walk fit inside the hard timeout", async () => {
  const { CAPTURE_HARD_TIMEOUT_DEFAULT_MS, DEFAULT_BUDGET_MS, WORST_CASE_STARTUP_MS } = await import("./capture-pure.ts");
  assert.equal(CAPTURE_HARD_TIMEOUT_DEFAULT_MS, 720_000);
  const longestMeasuredPress = 2_300;
  assert.ok(WORST_CASE_STARTUP_MS + DEFAULT_BUDGET_MS + FULL_WALK_MS + LATE_WALK_MS + longestMeasuredPress < CAPTURE_HARD_TIMEOUT_DEFAULT_MS);
});

/** Run the walk with press `silentAt` (1-based, counting the retry's) never answering until `answer` is called. */
function walkWithSilentPress(silentAt: number, opts: Parameters<typeof scriptedPage>[0]) {
  const page = scriptedPage(opts);
  let sent = 0;
  let answer = (): void => undefined;
  let keys = 0;
  const held = (send: WalkSeams["press"]): WalkSeams["press"] => async (state) => {
    sent += 1;
    if (sent !== silentAt) return send(state);
    await new Promise<void>((resolve) => { answer = resolve; });
    stopIfAbandoned(state);
    keys += 1;
    return send(state);
  };
  const walk = runTabWalk({ ...page.seams, press: held(page.seams.press), retryFromLastStop: held(page.seams.retryFromLastStop) }, NO_LIMIT);
  let outcome: unknown = "running";
  walk.then((done) => { outcome = done; }, (error) => { outcome = error; });
  return { outcome: () => outcome, answer: () => answer(), keysAfterSilence: () => keys };
}

const SILENT_PRESSES = [
  { name: "the first Tab", silentAt: 1, opts: { total: 400, msPerStep: 800 } },
  { name: "mid-walk", silentAt: 40, opts: { total: 400, msPerStep: 800 } },
  { name: "the retry", silentAt: 19, opts: { total: 400, msPerStep: 800, leaveAt: 17, tabbableAfter: 129 } },
];

for (const { name, silentAt, opts } of SILENT_PRESSES) {
  test(`a press that never answers (${name}) fails the walk after the limit for one stop, not before, and sends no further key`, async () => {
    rs.useFakeTimers();
    try {
      const run = walkWithSilentPress(silentAt, opts);
      await rs.advanceTimersByTimeAsync(STOP_LIMIT_MS - 1_000);
      assert.equal(run.outcome(), "running");
      await rs.advanceTimersByTimeAsync(1_000);
      const error = run.outcome() as Error & { code?: string };
      assert.equal(error.code, FAULT.FOCUS_WALK_DEADLINE);
      assert.ok(error.message.includes(`Tab press ${silentAt} of the walk did not answer in 30000 ms`), error.message);
      run.answer();
      await rs.advanceTimersByTimeAsync(0);
      assert.equal(run.keysAfterSilence(), 0, "the press the walk gave up on sends nothing when it wakes");
    } finally {
      rs.useRealTimers();
    }
  });
}

test("a press that rejects after the limit is already handled, and an answered press leaves no timer behind", async () => {
  rs.useFakeTimers();
  try {
    let fail: (error: Error) => void = () => undefined;
    const page = scriptedPage({ total: 5, msPerStep: 100 });
    const walk = runTabWalk({ ...page.seams, press: () => new Promise((_resolve, reject) => { fail = reject; }) }, NO_LIMIT);
    const rejected = assert.rejects(walk, /did not answer/);
    await rs.advanceTimersByTimeAsync(STOP_LIMIT_MS);
    await rejected;
    fail(new Error("late"));
    await rs.advanceTimersByTimeAsync(0);
    await runTabWalk(scriptedPage({ total: 5, msPerStep: 100 }).seams, NO_LIMIT);
    assert.equal(rs.getTimerCount(), 0);
  } finally {
    rs.useRealTimers();
  }
});

test("three unread stops in a row still end unanswered, not the walk's fault", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 800 });
  const unread: WalkSeams["press"] = async (state) => {
    const step = nextWalkStep(state, { phrase: "", unread: "reportFocus timed out", inPage: true, identity: `|${state.unread.length + 1}`, pageAnswered: true });
    return { ...step, phrase: "", unread: true };
  };
  assert.equal((await runTabWalk({ ...page.seams, press: unread }, NO_LIMIT)).stop, "unanswered");
});

test("an early leave is recovered: focus lost at stop 17 with 129 tabbable ahead, the retry lands, the walk goes on to the cap", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 800, leaveAt: 17, tabbableAfter: 129 });
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(walk.stop, "cap");
  assert.equal(walk.stops.length, MAX_TAB_STOPS);
  assert.equal(walk.leftPage?.recovered, 1);
  assert.equal(page.calls.retry, 1);
});

test("a real end: focus lost with nothing tabbable ahead ends left-page with no retry", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 800, leaveAt: 17, tabbableAfter: 0 });
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(walk.stop, "left-page");
  assert.equal(walk.leftPageBy, "cdp");
  assert.equal(walk.stops.length, 17);
  assert.equal(page.calls.retry, 0);
  assert.equal(walk.leftPage?.early, false);
});

test("an early leave that repeats: the retry also leaves, so the walk ends left-page marked early, after one retry", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 800, leaveAt: 17, tabbableAfter: 129, recoverWorks: false });
  // the retry's Tab lands on the same scripted leave
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(walk.stop, "left-page");
  assert.equal(walk.leftPage?.early, true);
  assert.equal(walk.leftPage?.tabbableAfter, 129);
  assert.equal(page.calls.retry, 1);
});

test("the browser-UI phrase ends the walk at once, without the confirm step", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 800, uiAt: 9 });
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(walk.stop, "left-page");
  assert.equal(walk.leftPageBy, "phrase");
  assert.equal(walk.stops.length, 9);
  assert.equal(page.calls.confirm, 0);
});

test("an unreadable tabbable count is not 'tabbable ahead': the walk ends left-page without a retry from an unknown place", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 800, leaveAt: 17, tabbableAfter: null });
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(page.calls.retry, 0);
  assert.equal(walk.stop, "left-page");
  assert.equal(walk.leftPage?.early, false);
});

const BOTH = { walkRuns: true, walkFollowsSweeps: true };

test("the sweeps stop early enough for the walk: 150 stops at the p90 pace fit in what the sweeps leave", async () => {
  const { preWalkDeadlines, FOCUS_WALK_RESERVE_MS, PRE_WALK_PROBES_RESERVE_MS } = await import("./capture-pure.ts");
  assert.equal(preWalkDeadlines(1_000_000, BOTH, 0).sweepEnds, 1_000_000 - FOCUS_WALK_RESERVE_MS - PRE_WALK_PROBES_RESERVE_MS, "the sweeps also leave the probes that run before the walk their time");
  assert.equal(preWalkDeadlines(1_000_000, BOTH, 0).probesEnd, 1_000_000 - FOCUS_WALK_RESERVE_MS, "the probes stop where the walk's reserve begins");
  assert.deepEqual(preWalkDeadlines(420_000, BOTH, 0), { sweepEnds: 210_000, probesEnd: 270_000 }, "on the 420 s budget the sweeps are capped at half of it and the probes end at a fixed 270 s");
  assert.deepEqual(preWalkDeadlines(420_000, { walkRuns: false, walkFollowsSweeps: false }, 0), { sweepEnds: 420_000, probesEnd: 420_000 }, "no walk is asked for, so nothing is held back");
  assert.deepEqual(preWalkDeadlines(420_000, { walkRuns: true, walkFollowsSweeps: false }, 0), { sweepEnds: 420_000, probesEnd: 270_000 }, "focus-first: the sweeps keep the whole budget, the probes before the walk still stop at the reserve");
  // A walk that starts when the probes must stop reaches its cap at the p90 pace (1.04 s a stop) before the limit.
  const page = scriptedPage({ total: 400, msPerStep: 1040 });
  const walk = await runTabWalk(page.seams, walkLimitAt(0, FOCUS_WALK_RESERVE_MS));
  assert.equal(walk.stop, "cap");
});

test("the reserve never reaches into the past on a small budget", async () => {
  const { preWalkDeadlines } = await import("./capture-pure.ts");
  assert.deepEqual(preWalkDeadlines(100_000, BOTH, 0), { sweepEnds: 50_000, probesEnd: 50_000 }, "half of a 100 s budget, not 225 s or 150 s");
  assert.deepEqual(preWalkDeadlines(1_000, BOTH, 5_000), { sweepEnds: 1_000, probesEnd: 1_000 }, "a deadline already past stays the deadline");
});

/** Probes that run one after another on one fake clock: each works for `wantMs`, but stops at its deadline, or overruns it by `overrunMs`. */
function runProbesFrom(startMs: number, deadline: number, probes: { wantMs: number; overrunMs?: number }[]) {
  let clock = startMs;
  const log: { startedAt: number; endedAt: number }[] = [];
  for (const probe of probes) {
    const startedAt = clock;
    const room = Math.max(0, deadline - clock);
    clock += room === 0 ? 0 : Math.min(probe.wantMs, room + (probe.overrunMs ?? 0));
    log.push({ startedAt, endedAt: clock });
  }
  return { walkBeginsAt: clock, log };
}

test("two probes together cannot cross the walk's reserve: they share one deadline (A11-724, #145's review)", async () => {
  const { preWalkDeadlines, FOCUS_WALK_RESERVE_MS } = await import("./capture-pure.ts");
  const captureEnds = 420_000;
  const { sweepEnds, probesEnd } = preWalkDeadlines(captureEnds, BOTH, 0);
  // focusContext 65 s past the sweep's end, then focusReveal that runs for as long as it is given.
  const ran = runProbesFrom(sweepEnds, probesEnd, [{ wantMs: 65_000 }, { wantMs: Number.MAX_SAFE_INTEGER }]);
  assert.ok(captureEnds - ran.walkBeginsAt >= FOCUS_WALK_RESERVE_MS, `the walk began with ${captureEnds - ran.walkBeginsAt} ms left`);
  assert.equal(ran.walkBeginsAt, probesEnd);
  // The failure this replaces: a deadline recomputed per probe from half of what remains moves with the clock.
  const perProbe = (now: number) => captureEnds - Math.min(FOCUS_WALK_RESERVE_MS, Math.floor((captureEnds - now) / 2));
  let clock = sweepEnds;
  clock = Math.min(clock + 65_000, perProbe(clock));
  clock = perProbe(clock);
  assert.ok(captureEnds - clock < FOCUS_WALK_RESERVE_MS, "recomputing per probe does eat the reserve, so the one-deadline assertion above can fail");
});

test("a first probe that overruns its deadline leaves the second no time and the walk its reserve less the overrun", async () => {
  const { preWalkDeadlines, FOCUS_WALK_RESERVE_MS } = await import("./capture-pure.ts");
  const { sweepEnds, probesEnd } = preWalkDeadlines(420_000, BOTH, 0);
  const ran = runProbesFrom(sweepEnds, probesEnd, [{ wantMs: 200_000, overrunMs: 10_000 }, { wantMs: 30_000 }]);
  assert.equal(ran.log[1]?.endedAt, ran.log[1]?.startedAt, "the second probe got no time");
  assert.equal(420_000 - ran.walkBeginsAt, FOCUS_WALK_RESERVE_MS - 10_000);
});

test("the reserve is computed once, and the two focus probes after the walk stop at the capture's deadline", async () => {
  const { readFileSync } = await import("node:fs");
  const probes = readFileSync(new URL("./capture-probes.ts", import.meta.url), "utf8");
  assert.ok(probes.includes("results.focusReveal = ctx.probeFocusReveal") && probes.includes("rescanFormFieldsAfterSubmit({"), "anti-vacuity: the call sites this test reads are gone, so find where they are now");
  assert.equal(probes.match(/preWalkDeadlines\(/g)?.length, 1, "probePasses computes the deadlines once");
  assert.match(probes, /const \{ sweepEnds, probesEnd \} = preWalkDeadlines\(/);
  assert.match(probes, /probeFocusContext\(\{ interaction, deadline, diag, prepare, loadBeforeEveryProbe \}\)/);
  assert.match(probes, /probeFocusReveal\(\{ interaction, deadline, diag, prepare, loadBeforeEveryProbe \}\)/);
  // A11-808: the post-submit re-read runs in the press step, after the walk, so it has no walk reserve to keep clear of.
  assert.match(probes, /rescanFormFieldsAfterSubmit\(\{ interaction, deadline: rereadBy, diag, trips \}\);/);
  assert.match(probes, /probesEndInMs: probesEnd - Date\.now\(\)/, "the sweepReserve mark says where the probes had to stop");
});

test("a sweep the reserve cut records it: the sweep mark carries cutByReserve and the reserve has its own mark (the Owner's 00:30 decision)", async () => {
  const { readFileSync } = await import("node:fs");
  const probes = readFileSync(new URL("./capture-probes.ts", import.meta.url), "utf8");
  assert.match(probes, /cutByReserve: cutByReserve\(ctx\.reservedMs, ctx\.deadline, ctx\.budgetEnd, prevOutcome\?\.stop, nextOutcome\?\.stop\),/,
    "the sweep mark must say a deadline stop happened under a reserve");
  assert.match(probes, /diag\.mark\("sweepReserve", \{\s+reservedMs: deadline - sweepEnds/, "the reserve must be marked, with how much it held back");
  assert.match(probes, /deadline: sweepEnds, reservedMs: deadline - sweepEnds/, "the sweeps must be given the reserved deadline and the amount");
});

test("the walk's start is set once, immediately before the first Tab, and the walk records what that reset found (A11-724)", async () => {
  const page = scriptedPage({ total: 5, msPerStep: 100 });
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(page.calls.start, 1, "one reset per walk, not one per press");
  assert.deepEqual(page.events.slice(0, 2), ["start", "press"], "the reset is the call right before the first press");
  assert.deepEqual(walk.documentStart, { reset: { scope: "document" }, heldBefore: "button #accept", heldAfter: null });
});

test("a first Tab that leaves the page restarts at the document and presses again; the walk's own start still came first (A11-724)", async () => {
  const page = scriptedPage({ total: 5, msPerStep: 100, leaveAt: 0 });
  await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(page.calls.restart, 1);
  assert.deepEqual(page.events.slice(0, 2), ["start", "press"]);
});

test("the walk records when each Tab was sent and when it ended (A11-743: a dialog seen at time t is placed at a step by this)", async () => {
  const page = scriptedPage({ total: 4, msPerStep: 1000 });
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  // One press per stop plus the one that returned to the first; each stamped before the clock advanced for it.
  assert.deepEqual(walk.pressTimes, [0, 1000, 2000, 3000, 4000]);
  assert.equal(walk.walkEndedAtMs, 5000);
});

test("the retry's press is stamped too, so `step` counts every Tab the walk sent", async () => {
  const page = scriptedPage({ total: 12, msPerStep: 900, leaveAt: 3, tabbableAfter: 5 });
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.equal(page.calls.retry, 1);
  assert.equal(walk.pressTimes.length, page.events.filter((event) => event === "press").length);
});

test("what a paced capture holds a press's second key is not counted against the limit for one stop, which still ends a hung press", async () => {
  // The first key's hold is taken ahead of the press; a later key of the same press is held inside its limit.
  const checkpoint = (event: string) => ({ event, nth: 1, ageMs: 0, spanMs: 100_000, keys: 1 });
  const walkAtPace = async (hangs: boolean) => {
    rs.useFakeTimers();
    try {
      const page = scriptedPage({ total: 1, msPerStep: 100 });
      const press = async (state: WalkState) => {
        const running = runningPace()!;
        for (let key = 0; key < 2; key += 1) {
          const holdMs = running.nextKeyHoldMs();
          if (holdMs > 0) await running.sleep(holdMs);
        }
        if (hangs) await new Promise(() => {});
        return page.seams.press(state);
      };
      let outcome: unknown = "running";
      void atOwnPace({ checkpoints: [checkpoint("pageSettled"), checkpoint("done")] }, createDiagnostics(), async (diag) => {
        diag.mark("pageSettled", { waitedMs: 0 });
        return await runTabWalk({ ...page.seams, press }, NO_LIMIT);
      }).then((walk) => { outcome = walk.stop; }, (error: { code?: string }) => { outcome = error.code; });
      await rs.advanceTimersByTimeAsync(STOP_LIMIT_MS + 99_000);
      const before = outcome;
      await rs.advanceTimersByTimeAsync(2_000);
      return [before, outcome];
    } finally {
      rs.useRealTimers();
    }
  };
  assert.deepEqual(await walkAtPace(false), ["stalled", "stalled"]);
  assert.deepEqual(await walkAtPace(true), ["running", FAULT.FOCUS_WALK_DEADLINE]);
});

test("a paced walk waits before it sets its start, presses at once after it, and stamps each press when it is sent (A11-1126)", async () => {
  const checkpoint = (event: string) => ({ event, nth: 1, ageMs: 40_000, spanMs: 0, keys: 0 });
  rs.useFakeTimers();
  try {
    const page = scriptedPage({ total: 3, msPerStep: 100 });
    const events: [string, number][] = [];
    let from = 0;
    const walking = atOwnPace({ checkpoints: [checkpoint("pageSettled"), checkpoint("done")] }, createDiagnostics(), async (diag) => {
      from = Date.now();
      diag.mark("pageSettled", { waitedMs: 0 });
      return await runTabWalk({
        ...page.seams,
        now: () => Date.now(),
        startAtDocument: async () => { events.push(["start", Date.now() - from]); return page.seams.startAtDocument(); },
        press: async (state) => {
          const holdMs = runningPace()!.nextKeyHoldMs();
          if (holdMs > 0) await runningPace()!.sleep(holdMs);
          events.push(["sent", Date.now() - from]);
          return page.seams.press(state);
        },
      }, NO_LIMIT);
    });
    await rs.advanceTimersByTimeAsync(60_000);
    const walk = await walking;
    assert.deepEqual(events.slice(0, 2), [["start", 40_000], ["sent", 40_000]]);
    assert.equal(walk.pressTimes[0]! - from, 40_000);
  } finally {
    rs.useRealTimers();
  }
});

test("a paced walk's later press is stamped after its hold, and its retry waits before the focus is put back (A11-1126)", async () => {
  rs.useFakeTimers();
  try {
    const page = scriptedPage({ total: 12, msPerStep: 100, leaveAt: 3, tabbableAfter: 9 });
    const checkpoint = (event: string, keys: number) => ({ event, nth: 1, ageMs: 0, spanMs: 40_000, keys });
    const holds: number[] = [];
    let retriedAt = 0;
    let from = 0;
    const walking = atOwnPace({ checkpoints: [checkpoint("pageSettled", 4), checkpoint("done", 0)] }, createDiagnostics(), async (diag) => {
      from = Date.now();
      diag.mark("pageSettled", { waitedMs: 0 });
      const press = async (state: WalkState) => {
        const holdMs = runningPace()!.nextKeyHoldMs();
        holds.push(holdMs);
        if (holdMs > 0) await runningPace()!.sleep(holdMs);
        return page.seams.press(state);
      };
      return await runTabWalk({
        ...page.seams, press, now: () => Date.now(),
        retryFromLastStop: async (state) => { retriedAt = Date.now() - from; return page.seams.retryFromLastStop(state); },
      }, NO_LIMIT);
    });
    await rs.advanceTimersByTimeAsync(600_000);
    const walk = await walking;
    assert.deepEqual(holds.filter((ms) => ms > 0), [], "every hold was taken ahead of its press");
    assert.deepEqual(walk.pressTimes.slice(0, 4).map((at) => at - from), [0, 10_000, 20_000, 30_000]);
    assert.equal(retriedAt, 40_000);
  } finally {
    rs.useRealTimers();
  }
});
