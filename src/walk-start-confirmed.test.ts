/**
 * A walk after a reload confirms its start (A11-1220), driven through `runTabWalk` over a scripted page, so no NVDA or browser is needed.
 * The scripted reader moves from its own cursor, as NVDA's browse mode does: a cursor key that does not arrive leaves it mid-page.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { test } from "@rstest/core";

import { FAULT } from "./capture-faults.ts";
import { recordProbeFailures, startSeams } from "./capture-probes.ts";
import {
  nextWalkStep, runTabWalk, START_TRIES, walkFailureMessage, type WalkSeams, type WalkState,
} from "./tab-walk.ts";
import type { StartIo, StartSeams } from "./tab-walk.types.ts";

const PAGE = 6;

/**
 * A page of tab stops 0..5. `landings` is where each try's Tab lands (null: an element whose place cannot be read); after the last one
 * the walk goes on from there, round the page. `kind`: "unconfirmed" gives the walk no start seams, "silent" reads every stop as silence.
 */
function scripted(landings: (number | null)[], kind: "confirming" | "unconfirmed" | "silent" = "confirming") {
  const events: string[] = [];
  let pos = 0;
  let next = 0;
  let clock = 0;
  const press = async (state: WalkState) => {
    events.push("press");
    clock += 1;
    if (next >= 0) { pos = landings[next] ?? 40; next = -1 - next; } else pos = (pos + 1) % PAGE;
    const phrase = kind === "silent" ? "" : `stop ${pos}, link`;
    return { ...nextWalkStep(state, { phrase, inPage: true, identity: `|${pos}`, pageAnswered: true }), phrase };
  };
  const cursor: StartSeams = {
    cursorToTop: async () => {
      events.push("cursor");
      if (next < 0) next = -next;
      return "heading, level 1";
    },
    tabStopsBefore: async () => (pos === 40 ? null : pos),
  };
  const seams: WalkSeams = {
    press, now: () => clock,
    startAtDocument: async () => { events.push("reset"); return { reset: {}, heldBefore: null, heldAfter: null }; },
    restartAtDocumentStart: async () => {},
    firstStopRead: async () => null,
    confirmLeftPage: async () => ({ tabbableAfter: null, focus: null }),
    retryFromLastStop: press,
    ...(kind !== "unconfirmed" && { confirmStart: cursor }),
  };
  return { seams, events };
}

const NO_LIMIT = Infinity;
const presses = (events: string[]) => events.filter((event) => event === "press").length;
const oneLap = (from: number) => Array.from({ length: PAGE }, (_, i) => `stop ${(from + i) % PAGE}, link`);

test("the first tab stop is accepted after one try", async () => {
  const page = scripted([0]);
  const walk = await runTabWalk(page.seams, NO_LIMIT);
  assert.deepEqual(walk.startConfirmed, { confirmed: true, tries: [{ said: "heading, level 1", phrase: "stop 0, link", before: 0 }] });
  assert.deepEqual(walk.stops, oneLap(0));
  assert.equal(walk.rejectedPresses, 0);
});

test("a later element is accepted after two tries land on it", async () => {
  const walk = await runTabWalk(scripted([1, 1]).seams, NO_LIMIT);
  assert.equal(walk.startConfirmed?.confirmed, true);
  assert.equal(walk.startConfirmed?.tries.length, 2);
  assert.deepEqual(walk.stops, oneLap(1), "the rejected try added no stop, and the same element twice did not end the walk");
  assert.equal(walk.rejectedPresses, 1);
  assert.equal(walk.pressTimes.length, 1 + walk.stops.length + 1, "every press is stamped: the rejected one, each stop and the returning one");
});

test("footer, then top, then top: the walk is from the top with no footer stop in it", async () => {
  const walk = await runTabWalk(scripted([4, 1, 1]).seams, NO_LIMIT);
  assert.equal(walk.startConfirmed?.confirmed, true);
  assert.deepEqual(walk.startConfirmed?.tries.map((entry) => entry.before), [4, 1, 1]);
  assert.deepEqual(walk.stops, oneLap(1));
});

test("three different landings are not confirmed, and the walk goes on from the last", async () => {
  const walk = await runTabWalk(scripted([4, 2, 3]).seams, NO_LIMIT);
  assert.equal(walk.startConfirmed?.confirmed, false);
  assert.equal(walk.startConfirmed?.tries.length, START_TRIES);
  assert.deepEqual(walk.stops, oneLap(3));
});

test("a place that cannot be read is tried again", async () => {
  const walk = await runTabWalk(scripted([null, 0]).seams, NO_LIMIT);
  assert.deepEqual(walk.startConfirmed?.tries.map((entry) => entry.before), [null, 0]);
  assert.equal(walk.startConfirmed?.confirmed, true);
});

test("a silent first stop confirms nothing", async () => {
  const walk = await runTabWalk(scripted([2, 2, 2], "silent").seams, NO_LIMIT);
  assert.equal(walk.startConfirmed?.confirmed, false);
  assert.equal(walk.stop, "silent");
});

test("a first stop with no element has a null identity, not a missing one", async () => {
  const page = scripted([2, 2, 2], "silent");
  const asked: (string | null)[] = [];
  Object.assign(page.seams.confirmStart ?? {}, { tabStopsBefore: async (identity: string | null) => { asked.push(identity); return null; } });
  await runTabWalk(page.seams, NO_LIMIT);
  assert.deepEqual(asked, [null, null, null]);
});

/** What the cursor key is recorded to have said when the log cannot be read on its `unreadable`th read. */
async function saidWhenUnread(unreadable: number) {
  const { io } = scriptedStartIo();
  const reads: Promise<string[] | null>[] = [];
  const { heard } = io;
  io.heard = () => {
    reads.push(reads.length === unreadable ? Promise.resolve(null) : heard());
    return reads.at(-1) ?? heard();
  };
  return startSeams({ mark: () => {} } as never, [], io).cursorToTop();
}

test("an unread log is recorded as null, before the key or after it", async () => {
  assert.equal(await saidWhenUnread(0), null);
  assert.equal(await saidWhenUnread(1), null);
});

test("without the seam there is one press and no cursor key", async () => {
  const page = scripted([4], "unconfirmed");
  const walk = await runTabWalk(page.seams, NO_LIMIT, 1);
  assert.equal(walk.startConfirmed, null);
  assert.equal(presses(page.events), 1);
  assert.ok(!page.events.includes("cursor"));
});

test("each try is the cursor key, then the reset, then the Tab directly", async () => {
  const page = scripted([4, 1, 1]);
  await runTabWalk(page.seams, NO_LIMIT, 1);
  assert.deepEqual(page.events, ["cursor", "reset", "press", "cursor", "reset", "press", "cursor", "reset", "press"]);
});

test("the clock is read before each try", async () => {
  const page = scripted([4, 2, 3]);
  await assert.rejects(runTabWalk(page.seams, 0), { code: FAULT.FOCUS_WALK_DEADLINE, message: /of at most 150/ });
  assert.equal(presses(page.events), 1);
});

test("a start that was not confirmed fails the walk", () => {
  const startConfirmed = { confirmed: false, tries: [] };
  const base = { stop: "cycled" as const, swallowed: [], startConfirmed };
  assert.match(walkFailureMessage(base) ?? "", /start was not confirmed/);
  assert.equal(walkFailureMessage({ ...base, startConfirmed: { confirmed: true, tries: [] } }), null);
  assert.equal(walkFailureMessage({ ...base, startConfirmed: null }), null);
  assert.equal(walkFailureMessage({ ...base, startConfirmed: null, swallowed: ["tab timed out"] }), null, "a walk that got round stands");
  assert.equal(walkFailureMessage({ ...base, stop: "cap", swallowed: ["tab timed out"] }), "tab timed out");
});

test("a page with no tab stop is failed too when its start was not confirmed", () => {
  const empty = { stop: "silent" as const, swallowed: [], startConfirmed: { confirmed: false, tries: [] }, emptyReason: "no-tabbable" };
  assert.match(walkFailureMessage(empty) ?? "", /start was not confirmed/);
});

/** A reader whose log gains one phrase for each cursor key, and what was done to it, in order. */
function scriptedStartIo() {
  const done: string[] = [];
  const log: string[] = ["before the walk"];
  const io: StartIo = {
    releaseFocus: async () => { done.push("release"); },
    toTop: async () => { done.push("toTop"); log.push("", `top ${log.length}`); },
    heard: async () => [...log],
    tabStopsBefore: async () => 0,
  };
  return { io, done };
}

test("the first try keeps focus as it is; a later one takes it off the last landing before the cursor key", async () => {
  const { io, done } = scriptedStartIo();
  const seams = startSeams({ mark: () => {} } as never, [], io);
  assert.equal(await seams.cursorToTop(), "top 1", "what was said for this key alone");
  await seams.cursorToTop();
  assert.deepEqual(done, ["toTop", "release", "toTop"]);
});

test("a key a rejected try lost does not fail the walk; one lost before the start is kept", async () => {
  const swallowed = ["lost before the walk"];
  const seams = startSeams({ mark: () => {} } as never, swallowed, scriptedStartIo().io);
  await seams.cursorToTop();
  swallowed.push("lost in the first try");
  await seams.cursorToTop();
  assert.deepEqual(swallowed, ["lost before the walk"]);
});

test("the start check is the kept try's, not a rejected one's", async () => {
  const page = scripted([4, 1, 1]);
  let presses = 0;
  const press = page.seams.press;
  page.seams.press = async (state) => {
    presses += 1;
    const step = await press(state);
    return presses === 1 ? { ...step, end: "left-page" as const } : step;
  };
  const walk = await runTabWalk(page.seams, NO_LIMIT, 1);
  assert.equal(walk.startCheck.retried, false);
});

test("wiring: an unconfirmed start reaches observed.focusOrder as a failed observation", async () => {
  const walk = await runTabWalk(scripted([4, 2, 3]).seams, NO_LIMIT);
  const message = String(walkFailureMessage({ stop: walk.stop, swallowed: [], startConfirmed: walk.startConfirmed }));
  const observed = { focusOrder: { asked: true } };
  recordProbeFailures({ observed, interaction: {}, pressFailed: undefined, walkFailed: { step: "the Tab walk", message },
    walkedStops: walk.stops.length, formsAsked: false, postSubmitFields: [] });
  assert.deepEqual(observed.focusOrder, { asked: true, complete: false, failed: { step: "the Tab walk", message } });
  assert.match(message, /not confirmed after 3 tries/);

  const probes = readFileSync(resolve(import.meta.dirname, "capture-probes.ts"), "utf8");
  assert.match(probes, /newStartSeams = \(\) => \(walkStartReload\.reloaded \? startSeams\(diag, swallowed\) : undefined/, "the seam is given after a reload alone");
  assert.match(probes, /\.\.\.\(confirmStart && \{ confirmStart \}\),/, "the walk takes the seam it is given");
  assert.match(probes, /pressTabAndObserve\(state, scrollSettle, swallowed\), newStartSeams\(\)\)/);
  assert.match(probes, /walkEndedAtMs: walk\.walkEndedAtMs, rejectedPresses: walk\.rejectedPresses \}\)/, "the dialog watch is told");
  assert.match(probes, /walkFailureMessage\(\{ stop, swallowed, startConfirmed: walk\.startConfirmed \}\)/);
});
