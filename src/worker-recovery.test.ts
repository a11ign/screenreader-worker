// The worker's own retry decision, and — the part that actually matters — that it still recognises
// the fault capture-core really throws.
//
// The first version of these tests asserted against a copy of the error MESSAGE. That is a test that
// cannot discriminate: reword the message in capture-core and recovery stops working in production
// while this file keeps passing, because the string it checks lives here rather than there. The fix is
// twofold — capture-core tags faults with codes (capture-faults.ts), and the test below drives the
// real gate instead of a paraphrase of it.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { isLocallyRecoverable } from "./worker-recovery.ts";
import { captureFault, FAULT } from "./capture-faults.ts";
import { failIfScreenReaderIsMute } from "./capture-pure.ts";

/** The shape capture-core's diagnostics have, with only what this gate reads. */
const diagnostics = (lastSpoken: string | undefined) => ({
  entries: lastSpoken === undefined ? [] : [{ event: "afterStart", lastSpoken }],
  mark() { /* the gate records a mark before throwing; nothing here needs to observe it */ },
  // Required rather than optional (#854): a reader that can ask for the moment it read is the whole point
  // of the field, and an optional clock would let the one caller that needs it silently record nothing.
  // The real recorder always has it, so a stub without one describes a recorder that does not exist.
  sinceStart: () => 0,
});

test("the real gate throws a fault the worker recognises as recoverable", () => {
  // The coupling under test: capture-core throws -> worker-recovery retries. If either side drifts,
  // this fails, which is the whole point.
  const diag = diagnostics("");
  assert.throws(
    () => failIfScreenReaderIsMute(["heading, level 1, Museum 004 controls"], diag),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, FAULT.SCREEN_READER_MUTE);
      assert.equal(isLocallyRecoverable(error), true, "the worker must retry the fault capture-core throws");
      return true;
    });
});

test("a read-through that heard more than one phrase is not a mute", () => {
  const diag = diagnostics("");
  assert.doesNotThrow(() => failIfScreenReaderIsMute(["first line", "second line"], diag));
});

test("NVDA speaking at startup is never a mute, however short the transcript", () => {
  // Both signals are required. A one-phrase page whose screen reader DID speak is a different fault,
  // and treating it as a mute would restart NVDA for no reason.
  const diag = diagnostics("Museum 004 controls");
  assert.doesNotThrow(() => failIfScreenReaderIsMute(["only line"], diag));
});

test("a missing startup diagnostic is not treated as a mute", () => {
  assert.doesNotThrow(() => failIfScreenReaderIsMute(["only line"], diagnostics(undefined)));
});

test("a failed screen-reader start is recoverable — the guest is still settling", () => {
  assert.equal(isLocallyRecoverable(captureFault(FAULT.SCREEN_READER_START_FAILED, "nvda.start failed: ...")), true);
});

test("a hard timeout is NOT retried locally — it has already spent the whole budget", () => {
  // #336 gave this a real fault code (server.ts's `withHardTimeout` now throws via `captureFault`), so
  // this is excluded by NAME from RECOVERABLE, not because it carries no code at all -- the shape a
  // plain, untagged Error tests below covers that different case.
  assert.equal(
    isLocallyRecoverable(captureFault(FAULT.HARD_TIMEOUT,
      "capture exceeded the hard timeout of 240000 ms and was abandoned")),
    false);
});

test("an untagged error is not recoverable", () => {
  assert.equal(isLocallyRecoverable(new TypeError("x is not a function")), false);
});

test("a missing error object is not recoverable", () => {
  // Defensive: this is called on whatever a catch block caught.
  assert.equal(isLocallyRecoverable(undefined), false);
});

test("a lost browser is retried locally; the timeout and the memory fault still are not", () => {
  assert.equal(isLocallyRecoverable(captureFault(FAULT.BROWSER_LOST, "the page's browser stopped answering")), true);
  assert.equal(isLocallyRecoverable(captureFault(FAULT.HARD_TIMEOUT, "late")), false);
  assert.equal(isLocallyRecoverable(captureFault(FAULT.RENDERER_OVER_LIMIT, "big")), false);
});

test("a Tab walk that reached its safety limit is retried locally (A11-710)", () => {
  assert.equal(isLocallyRecoverable(captureFault(FAULT.FOCUS_WALK_DEADLINE, "the Tab walk reached its safety limit after 90 stop(s)")), true);
});

test("a page that was not read, or never drew, is retried locally (A11-1076, A11-1073)", () => {
  assert.equal(isLocallyRecoverable(captureFault(FAULT.PAGE_NOT_READ, "NVDA read nothing of the page")), true);
  assert.equal(isLocallyRecoverable(captureFault(FAULT.PAGE_NEVER_DREW, "the page never drew")), true);
});

test("a page that never answered is retried locally (A11-1120)", () => {
  assert.equal(isLocallyRecoverable(captureFault(FAULT.PAGE_NEVER_ANSWERED, "the page never answered")), true);
});

test("a frozen browser is retried, as a lost one is (A11-1161)", () => {
  assert.equal(isLocallyRecoverable(captureFault(FAULT.EDGE_FROZEN, "frozen")), true);
});
