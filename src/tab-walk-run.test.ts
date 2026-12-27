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

const BOTH = { walkRuns: true, walkFollowsSweeps: true };

test("the sweeps stop early enough for the walk: 150 stops at the p90 pace fit in what the sweeps leave", async () => {
  const { preWalkDeadlines, FOCUS_WALK_RESERVE_MS, PRE_WALK_PROBES_RESERVE_MS } = await import("./capture-pure.ts");
  assert.equal(preWalkDeadlines(1_000_000, BOTH, 0).sweepEnds, 1_000_000 - FOCUS_WALK_RESERVE_MS - PRE_WALK_PROBES_RESERVE_MS, "the sweeps also leave the probes that run before the walk their time");
  assert.equal(preWalkDeadlines(1_000_000, BOTH, 0).probesEnd, 1_000_000 - FOCUS_WALK_RESERVE_MS, "the probes stop where the walk's reserve begins");
  assert.deepEqual(preWalkDeadlines(420_000, BOTH, 0), { sweepEnds: 210_000, probesEnd: 270_000 }, "on the 420 s budget the sweeps are capped at half of it and the probes end at a fixed 270 s");
  assert.deepEqual(preWalkDeadlines(420_000, { walkRuns: false, walkFollowsSweeps: false }, 0), { sweepEnds: 420_000, probesEnd: 420_000 }, "no walk is asked for, so nothing is held back");
  assert.deepEqual(preWalkDeadlines(420_000, { walkRuns: true, walkFollowsSweeps: false }, 0), { sweepEnds: 420_000, probesEnd: 270_000 }, "focus-first: the sweeps keep the whole budget, the probes before the walk still stop at the reserve");
  // A walk that starts when the probes must stop reaches its cap at the p90 pace (1.04 s a stop) before the safety limit.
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

test("the one deadline is wired once and handed to every probe before the walk, as a binding and not a call", async () => {
  const { readFileSync } = await import("node:fs");
  const probes = readFileSync(new URL("./capture-probes.ts", import.meta.url), "utf8");
  assert.ok(probes.includes("results.focusReveal = probeFocusReveal_") && probes.includes("rescanFormFieldsAfterSubmit({"), "anti-vacuity: the call sites this test reads are gone, so find where they are now");
  assert.equal(probes.match(/preWalkDeadlines\(/g)?.length, 1, "probePasses computes the deadlines once");
  assert.match(probes, /const \{ sweepEnds, probesEnd \} = preWalkDeadlines\(/);
  assert.match(probes, /probeFocusContext\(\{ interaction, deadline: probesEnd, diag \}\)/);
  assert.match(probes, /probeFocusReveal\(\{ interaction, deadline: probesEnd, diag, prepare: ctx\.prepare \}\)/);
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
