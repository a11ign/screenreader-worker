/** A11-801: a recovered capture's first `documentReady` is its own; the discarded attempt is kept under `earlierAttempts`. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { earlierAttemptsField, setAsideFailedAttempt, type EarlierAttempt } from "./earlier-attempts.ts";
import { FAULT, captureFault } from "./capture-faults.ts";
import { failureAnswer } from "./hard-timeout.ts";

const first = (marks: { event: string }[], event: string) => marks.find((m) => m.event === event) as Record<string, unknown> | undefined;

test("a recovered capture's first documentReady is its own, and the failed attempt is kept apart", () => {
  const marks: { event: string; [k: string]: unknown }[] = [{ event: "desktopPrepared" }];
  const sameArray = marks;
  marks.push({ event: "documentReady", title: "Taskbar" }, { event: "screenReaderWrongWindow" });
  const earlier: EarlierAttempt[] = [];
  const retryStart = marks.length;
  marks.push({ event: "documentReady", title: PAGE_TITLE });
  setAsideFailedAttempt(marks, { from: 1, to: retryStart }, captureFault(FAULT.SCREEN_READER_MUTE, "NVDA read Taskbar"), earlier);
  assert.equal(marks, sameArray, "the array the watchdog holds is the same object");
  assert.equal(first(marks, "documentReady")?.title, PAGE_TITLE);
  assert.ok(first(marks, "desktopPrepared"), "marks before the first attempt stay");
  assert.equal(earlier.length, 1);
  assert.equal(earlier[0]?.fault, FAULT.SCREEN_READER_MUTE);
  assert.match(earlier[0]?.error ?? "", /Taskbar/);
  assert.deepEqual(earlier[0]?.diagnostics.map((m) => (m as { event: string }).event), ["documentReady", "screenReaderWrongWindow"]);
});
const PAGE_TITLE = "Apply for a passport";

test("the sign-in's acknowledgement stays where authAcknowledgement reads it", () => {
  const marks = [{ event: "authApplied" }, { event: "documentReady" }];
  const earlier: EarlierAttempt[] = [];
  setAsideFailedAttempt(marks, { from: 0, to: 2 }, new Error("x"), earlier);
  assert.deepEqual(marks.map((m) => m.event), ["authApplied"]);
  assert.deepEqual(earlier[0]?.diagnostics, [{ event: "documentReady" }]);
});

test("the field is additive: absent with no earlier attempt, on success and failure responses alike", () => {
  assert.deepEqual(earlierAttemptsField([]), {});
  const earlier: EarlierAttempt[] = [{ fault: null, error: "e", diagnostics: [] }];
  assert.deepEqual(earlierAttemptsField(earlier).earlierAttempts, earlier);
  assert.equal("earlierAttempts" in failureAnswer(new Error("boom"), []), false, "failureAnswer itself is unchanged");
});

test("proof a guard acted, and that NVDA was already replaced once, stay in diagnostics; the retry's marks are untouched", () => {
  const marks = [{ event: "browserEnded" }, { event: "staleScreenReader" }, { event: "documentReady" }, { event: "retryMark" }];
  const earlier: EarlierAttempt[] = [];
  setAsideFailedAttempt(marks, { from: 0, to: 3 }, new Error("x"), earlier);
  assert.deepEqual(marks.map((m) => m.event), ["browserEnded", "staleScreenReader", "retryMark"]);
  assert.deepEqual(earlier[0]?.diagnostics, [{ event: "documentReady" }]);
});

test("A11-1183: a lost browser's attempt says what its dump said, from its last mark, and 'none' where it made none", () => {
  const facts = { dump: "read", exceptionCode: "0xc0000005", module: "msedge.dll", moduleVersion: "1.2.3.4", offset: "0x10" };
  const crashOf = (marks: { event: string }[], fault: typeof FAULT[keyof typeof FAULT]) => {
    const earlier: EarlierAttempt[] = [];
    setAsideFailedAttempt(marks, { from: 0, to: marks.length }, captureFault(fault, "x"), earlier);
    return earlier[0]!.crash;
  };
  const marks = () => [{ event: "browserCrash", dump: "none" }, { event: "browserCrash", atMs: 5, ...facts }];
  assert.deepEqual(crashOf(marks(), FAULT.BROWSER_LOST), facts);
  assert.deepEqual(crashOf([], FAULT.BROWSER_LOST), { dump: "none", exceptionCode: null, module: null, moduleVersion: null, offset: null });
  assert.equal(crashOf(marks(), FAULT.SCREEN_READER_MUTE), undefined);
});
