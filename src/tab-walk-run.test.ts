/**
 * The Tab walk's endings (A11-710), driven through `runTabWalk` over a scripted page and a fake clock, so no NVDA or browser is needed.
 * The walk's length is the page's or the cap's, never the clock's; reaching the safety limit fails the capture.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FOCUS_WALK_OVERRUN_MS, FOCUS_WALK_SAFETY_MS, MAX_TAB_STOPS, nextWalkStep, runTabWalk, walkLimitAt,
  type LeftPageEvidence, type WalkSeams, type WalkState,
} from "./tab-walk.ts";
import { FAULT } from "./capture-faults.ts";

const EDGE_BACK = "Back, button, focused, Press to go back (Alt plus Left arrow)";

/** A page of `total` tab stops in a ring. `leaveAt`: the Tab onto that stop reports the document without focus (until recovered). */
function scriptedPage(opts: {
  total: number; msPerStep: number; leaveAt?: number; tabbableAfter?: number | null; recoverWorks?: boolean; uiAt?: number;
}) {
  let clock = 0;
  let pos = -1;
  let recovered = false;
  const calls = { confirm: 0, retry: 0, restart: 0 };
  const press = async (state: WalkState) => {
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
  return { seams, calls, clock: () => clock };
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

test("deadline is a failure: the clock passing the safety limit throws FOCUS_WALK_DEADLINE and records no walk", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 2500 }); // passes the 200 s limit after 81 stops
  await assert.rejects(runTabWalk(page.seams, walkLimitAt(0, 420_000)), (error: Error & { code?: string }) => {
    assert.equal(error.code, FAULT.FOCUS_WALK_DEADLINE);
    assert.match(error.message, /after 81 stop\(s\)/);
    return true;
  });
});

test("the limit is read after the last press too: 150 stops at 1,340 ms (201 s) against a 200 s limit fail instead of returning cap", async () => {
  const page = scriptedPage({ total: 400, msPerStep: 1340 });
  await assert.rejects(runTabWalk(page.seams, 200_000), (error: Error & { code?: string }) => {
    assert.equal(error.code, FAULT.FOCUS_WALK_DEADLINE);
    assert.match(error.message, /after 150 stop\(s\)/);
    return true;
  });
  const inside = scriptedPage({ total: 400, msPerStep: 1330 }); // 199.5 s: inside the limit
  assert.equal((await runTabWalk(inside.seams, 200_000)).stop, "cap");
});

test("the safety limit is its own start plus 200 s, and never past the capture's deadline plus 45 s", () => {
  assert.equal(walkLimitAt(100_000, 900_000), 100_000 + FOCUS_WALK_SAFETY_MS);
  assert.equal(walkLimitAt(300_000, 420_000), 420_000 + FOCUS_WALK_OVERRUN_MS);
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

test("the sweeps stop early enough for the walk: 150 stops at the p90 pace fit in what the sweeps leave", async () => {
  const { sweepDeadline, preWalkProbesDeadline, FOCUS_WALK_RESERVE_MS, PRE_WALK_PROBES_RESERVE_MS } = await import("./capture-pure.ts");
  assert.equal(sweepDeadline(1_000_000, true, 0), 1_000_000 - FOCUS_WALK_RESERVE_MS - PRE_WALK_PROBES_RESERVE_MS, "the sweeps also leave the probes that run before the walk their time");
  assert.equal(sweepDeadline(420_000, true, 0), 210_000, "on the 420 s budget the reserve is capped at half of it");
  assert.equal(preWalkProbesDeadline(420_000, true, 0), 420_000 - FOCUS_WALK_RESERVE_MS, "the probes before the walk stop where the walk's reserve begins");
  assert.equal(preWalkProbesDeadline(420_000, false, 0), 420_000, "no walk follows");
  assert.equal(preWalkProbesDeadline(100_000, true, 0), 50_000, "half of a small budget");
  assert.equal(sweepDeadline(420_000, false, 0), 420_000, "no walk is asked for, so the sweeps keep the whole budget");
  // A walk that starts when the sweeps must stop reaches its cap at the p90 pace (1.04 s a stop) before the safety limit.
  const page = scriptedPage({ total: 400, msPerStep: 1040 });
  const walk = await runTabWalk(page.seams, walkLimitAt(0, FOCUS_WALK_RESERVE_MS));
  assert.equal(walk.stop, "cap");
});

test("the sweep reserve never reaches into the past on a small budget, and is not taken when no walk follows", async () => {
  const { sweepDeadline } = await import("./capture-pure.ts");
  assert.equal(sweepDeadline(100_000, true, 0), 50_000, "half of a 100 s budget, not 225 s");
  assert.equal(sweepDeadline(100_000, false, 0), 100_000, "focus-first or no focus probe: the sweeps keep the whole budget");
  assert.equal(sweepDeadline(1_000, true, 5_000), 1_000, "a deadline already past stays the deadline");
});

test("a sweep the reserve cut records it: the sweep mark carries cutByReserve and the reserve has its own mark (the Owner's 00:30 decision)", async () => {
  const { readFileSync } = await import("node:fs");
  const probes = readFileSync(new URL("./capture-probes.ts", import.meta.url), "utf8");
  assert.match(probes, /cutByReserve: cutByReserve\(ctx\.reservedMs, prevOutcome\?\.stop, nextOutcome\?\.stop\),/,
    "the sweep mark must say a deadline stop happened under a reserve");
  assert.match(probes, /diag\.mark\("sweepReserve", \{ reservedMs: deadline - sweepEnds/, "the reserve must be marked, with how much it held back");
  assert.match(probes, /deadline: sweepEnds, reservedMs: deadline - sweepEnds/, "the sweeps must be given the reserved deadline and the amount");
});
