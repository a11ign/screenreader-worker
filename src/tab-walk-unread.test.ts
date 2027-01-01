/** A Tab-walk stop NVDA does not answer is recorded as unread and the walk goes on (A11-726). */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { UNREAD_RUN_LIMIT, emptyWalkReason, newWalkState, nextWalkStep, runTabWalk, type WalkPress, type WalkSeams, type WalkState } from "./tab-walk.ts";
import { focusWalkTruncated } from "./capture-pure.ts";

type Script = ({ phrase: string; id: string } | { unread: string; id: string })[];

/** Press `script` in order through the real `nextWalkStep`, as `pressTabAndObserve` does; past its end, focus returns to the first element. */
function seamsFor(script: Script, overrides: Partial<WalkSeams> = {}): WalkSeams {
  let at = 0;
  const press = async (state: WalkState): Promise<WalkPress> => {
    const item = script[at] ?? { phrase: "first", id: script[0].id };
    at += 1;
    const unread = "unread" in item ? item.unread : null;
    const phrase = "phrase" in item ? item.phrase : "";
    return { ...nextWalkStep(state, { phrase, unread, inPage: true, identity: item.id, pageAnswered: true }), phrase, unread: unread !== null };
  };
  return {
    press, now: () => 0,
    startAtDocument: async () => ({ reset: {}, heldBefore: null, heldAfter: null }),
    restartAtDocumentStart: async () => undefined,
    firstStopRead: async () => null,
    confirmLeftPage: async () => ({ tabbableAfter: 0, focus: null }),
    retryFromLastStop: press,
    ...overrides,
  };
}

const NEVER = "reportFocus timed out after 6000ms";

test("stop 3 of 6 never answers: five stops recorded, the unread one listed after the second, and the walk ends as the page ends", async () => {
  const script: Script = [
    { phrase: "one", id: "a" }, { phrase: "two", id: "b" }, { unread: NEVER, id: "c" },
    { phrase: "four", id: "d" }, { phrase: "five", id: "e" }, { phrase: "six", id: "f" },
  ];
  const walk = await runTabWalk(seamsFor(script), 1);
  assert.deepEqual(walk.stops, ["one", "two", "four", "five", "six"]);
  assert.deepEqual(walk.state.unread, [{ after: 2, identity: "c", reason: NEVER }]);
  assert.equal(walk.stop, "cycled");
  assert.equal(walk.lastPhrase, "first");
});

test("lastPhrase is the last READ phrase, not the empty text of an unread stop", async () => {
  const walk = await runTabWalk(seamsFor([{ phrase: "one", id: "a" }, { phrase: "x", id: "c" }, { unread: NEVER, id: "b" }]), 1, 3);
  assert.equal(walk.stop, "cap");
  assert.equal(walk.lastPhrase, "x");
  const ended = await runTabWalk(seamsFor([{ phrase: "one", id: "a" }, { unread: NEVER, id: "b" }, { unread: NEVER, id: "a" }]), 1);
  assert.equal(ended.stop, "cycled");
  assert.equal(ended.lastPhrase, "one");
});

test("three unread stops in a row end the walk `unanswered` and keep the read stops", async () => {
  const script: Script = [{ phrase: "one", id: "a" }, { phrase: "two", id: "b" }, ...Array.from({ length: UNREAD_RUN_LIMIT }, (_, i) => ({ unread: NEVER, id: `u${i}` }))];
  const walk = await runTabWalk(seamsFor(script), 1);
  assert.equal(walk.stop, "unanswered");
  assert.deepEqual(walk.stops, ["one", "two"]);
  assert.equal(walk.state.unread.length, UNREAD_RUN_LIMIT);
});

test("a read stop resets the run: two unread, one read, two unread does not end the walk", async () => {
  const script: Script = [
    { phrase: "one", id: "a" }, { unread: NEVER, id: "b" }, { unread: NEVER, id: "c" }, { phrase: "four", id: "d" },
    { unread: NEVER, id: "e" }, { unread: NEVER, id: "f" }, { phrase: "seven", id: "g" },
  ];
  const walk = await runTabWalk(seamsFor(script), 1);
  assert.equal(walk.stop, "cycled");
  assert.equal(walk.state.unread.length, 4);
});

test("an unread stop on the first element's identity ends the walk `cycled` and is still listed with its reason", async () => {
  const state = newWalkState();
  nextWalkStep(state, { phrase: "one", inPage: true, identity: "a", pageAnswered: true });
  nextWalkStep(state, { phrase: "two", inPage: true, identity: "b", pageAnswered: true });
  const step = nextWalkStep(state, { phrase: "", unread: NEVER, inPage: true, identity: "a", pageAnswered: true });
  assert.equal(step.end, "cycled");
  assert.deepEqual(state.unread, [{ after: 2, identity: "a", reason: NEVER }]);
});

test("an unread stop leaves `repeats` as it was and is never a phrase", () => {
  const state = newWalkState();
  nextWalkStep(state, { phrase: "one", inPage: true, identity: "a", pageAnswered: true });
  nextWalkStep(state, { phrase: "one", inPage: true, identity: "a", pageAnswered: true });
  assert.equal(state.repeats, 1);
  nextWalkStep(state, { phrase: "", unread: NEVER, inPage: true, identity: "b", pageAnswered: true });
  assert.equal(state.repeats, 1);
  assert.deepEqual(state.stops, ["one", "one"]);
});

test("a lost browser or a left page on an unread stop still wins", () => {
  const lost = nextWalkStep(newWalkState(), { phrase: "", unread: NEVER, inPage: null, identity: null, pageAnswered: false });
  assert.equal(lost.end, "browser-lost");
  const left = nextWalkStep(newWalkState(), { phrase: "", unread: NEVER, inPage: false, identity: null, pageAnswered: true });
  assert.equal(left.end, "left-page");
});

test("a walk of 0 stops that ended `unanswered` is empty for that reason, never `silent`", () => {
  assert.equal(emptyWalkReason({ stopCount: 0, end: "unanswered", tabbableCount: 280 }), "unanswered");
  assert.equal(emptyWalkReason({ stopCount: 0, end: "silent", tabbableCount: 280 }), "silent");
});

test("an `unanswered` walk with stops is truncated, so it earns no 2.1.2 pass", () => {
  assert.equal(focusWalkTruncated("unanswered", 4), true);
});
