/**
 * What a capture that asked for the tree record keeps beside it (A11-1296): the order of events, and whether it is whole.
 * The add-on is a fake: these prove the worker's half, not what NVDA sends.
 */
import { describe, expect, test } from "@rstest/core";

import { bufferChange, FakeAddon, gesture, nvdaEvent, type Reply, says, scriptDone, settled, speech } from "./fake-addon.ts";
import { ownNvdaSession, type StepBounds } from "./session.ts";
import { treeRecordingField, treeRecordingLogLine, treeRecordingSummary } from "./tree-recording.ts";
import type { Recorded } from "./tree-recording.types.ts";
import { WORKER_FILES } from "../worker-files.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const BOUNDS: Partial<StepBounds> = { gestureMs: 200, scriptMs: 200, pingMs: 60 };
const HELLO = { v: 2, type: "hello", t: 500, wallClock: 1_800_000_000, eventOrder: true, bufferChanges: true, focusCommand: true, documentApi: true, scriptSpeech: true, nearLine: true };

const keyDown: Reply = { type: "rawKey", vkCode: 65, scanCode: 30, extended: false, injected: true, pressed: true, mode: "browse" };
const keyUp: Reply = { ...keyDown, pressed: false };
const ASKED = { treeRecording: true };
const read: Reply = { type: "read", kind: "text", document: 1, changes: 2, start: 3, end: 9, ms: 1.5, count: 4, mode: "browse" };

/** A session with the fake add-on that has taken one capture's options, `asked`. `hello` is the add-on's. */
async function recording(asked: typeof ASKED, hello: Record<string, unknown> = HELLO) {
  const addon = new FakeAddon();
  const start = async () => {
    const nvda = await addon.start();
    return { ...nvda, channel: { ...nvda.channel, hello } };
  };
  const session = ownNvdaSession(OPTIONS, { start, bounds: BOUNDS });
  await session.start(asked);
  session.beginCapture(asked);
  return { addon, session };
}

describe("the order of events", () => {
  test("is kept as the stream sent it: number, time, type, mode, and what each belongs to", async () => {
    const { addon, session } = await recording(ASKED);
    addon.reply = () => [
      gesture, keyDown, read, speech(["secret words"]), bufferChange(), nvdaEvent("gainFocus"), keyUp, scriptDone, settled,
    ];
    await session.press("h");
    const { order } = session.record();
    expect(order).toMatchObject({ sendsEveryEvent: true, clock: { t: 500, wallClock: 1_800_000_000 }, eventsLost: 0 });
    const events = order?.events ?? [];
    expect(events.map(({ type, step }) => `${type} ${step}`)).toEqual(["gesture 0", "rawKey 0", "read 0", "speech 0", "bufferChange 0", "event 0", "rawKey 0"]);
    expect(events.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(events[1]).toEqual({ seq: 2, t: 20, type: "rawKey", mode: "browse", step: 0, vkCode: 65, scanCode: 30, extended: false, injected: true, pressed: true });
    expect(events[2]).toEqual({ seq: 3, t: 30, type: "read", mode: "browse", step: 0, kind: "text", document: 1, changes: 2, start: 3, end: 9, ms: 1.5, count: 4 });
    expect(events[3]).toEqual({ seq: 4, t: 40, type: "speech", step: 0, utterance: 0 });
    expect(events[4]).toMatchObject({ document: 1, count: 1 });
    expect(events[5]).toMatchObject({ name: "gainFocus" });
    expect(JSON.stringify(order)).not.toContain("secret");
    expect(events[3]).not.toHaveProperty("mode");
  });

  test("a key pressed at time 0 of the add-on's clock has its events, from that gesture on", async () => {
    const { addon, session } = await recording(ASKED);
    addon.reply = () => [{ ...gesture, t: 0 }, keyDown, scriptDone, settled];
    await session.press("h");
    expect(session.record().order?.events.map(({ type, step }) => [type, step])).toEqual([["gesture", 0], ["rawKey", 0]]);
  });

  test("a late utterance says which of the late ones it is, and belongs to the step it came after", async () => {
    const { addon, session } = await recording(ASKED);
    await session.press("h");
    addon.send(speech(["late"], "unknown"));
    await session.spokenPhraseLog();
    const { order, late } = session.record();
    expect(order?.events.at(-1)).toMatchObject({ type: "speech", step: 0, late: late.length - 1 });
  });

  test("a typed character's key is not named, by the step or between steps", async () => {
    const { addon, session } = await recording(ASKED);
    addon.reply = () => [gesture, keyDown, scriptDone, settled];
    await session.type("s");
    addon.send(keyUp);
    await session.spokenPhraseLog();
    const events = session.record().order?.events ?? [];
    const keys = events.filter(({ type }) => type === "rawKey");
    expect(keys.map(({ pressed }) => pressed)).toEqual([true, false]);
    for (const key of keys) expect(Object.keys(key)).not.toContain("vkCode");
    for (const key of keys) expect(Object.keys(key)).not.toContain("scanCode");
    for (const key of keys) expect(Object.keys(key)).not.toContain("extended");
  });

  test("is not collected, and not in the record, for a capture that did not ask", async () => {
    const { addon, session } = await recording({ treeRecording: false });
    addon.reply = () => says(["word"]);
    await session.press("h");
    expect(session.record()).not.toHaveProperty("order");
  });

  test("a later capture starts its own", async () => {
    const { session } = await recording(ASKED);
    await session.press("h");
    session.beginCapture({ treeRecording: true });
    expect(session.record().order?.events).toEqual([]);
    session.beginCapture();
    expect(session.record()).not.toHaveProperty("order");
  });

  test("an add-on that does not say it sends every event is said so, with no clock to join on", async () => {
    const { session } = await recording(ASKED, { ...HELLO, eventOrder: undefined, t: undefined });
    expect(session.record().order).toEqual({ sendsEveryEvent: false, eventsLost: 0, events: [] });
  });

  test("closing the record brings in what the add-on still held", async () => {
    const { addon, session } = await recording(ASKED);
    await session.press("h");
    addon.send(read);
    await session.closeRecord();
    const events = session.record().order?.events ?? [];
    expect(events.at(-1)?.type).toBe("read");
    expect(session.record().order).not.toHaveProperty("endMissing");
  });

  test("an add-on that does not answer at the end is said so, and the capture is not failed", async () => {
    const { addon, session } = await recording(ASKED);
    addon.answersPings = false;
    await session.closeRecord();
    expect(session.record().order).toMatchObject({ endMissing: true });
    expect(session.fault()).toBeNull();
  });

  test("a session whose connection is gone is closed without throwing", async () => {
    const { addon, session } = await recording(ASKED);
    addon.drop();
    await session.closeRecord();
    expect(session.record().order).toMatchObject({ endMissing: true });
  });

  test("events the add-on lost are counted", async () => {
    const { addon, session } = await recording(ASKED);
    addon.reply = () => [gesture, { type: "dropped", count: 3 }, scriptDone, settled];
    await expect(session.press("h")).rejects.toThrow();
    expect(session.record().order?.eventsLost).toBe(3);
  });
});

const state = (buffer: number | null, extra: object = {}) => ({ buffer, document: 7, ...extra });
const tree = (extra: object = {}) => ({ before: state(1), now: state(1), buffers: [{ number: 1, bytes: 100 }], cut: { documentFull: 0, sessionFull: 0 }, readsCut: 0, ...extra });
const BY_KEY: object = { kind: "key", key: "h" };
const said = (from: unknown, cause = BY_KEY) => ({ phrase: "secret words", ms: 1, cause, from }) as never;
const ORDER = { sendsEveryEvent: true, eventsLost: 0, events: [] };
const captured = (utterances: unknown[], more: Record<string, unknown> = {}) =>
  ({ steps: [{ key: "h", utterances }], late: [], order: ORDER, ...more }) as unknown as Recorded;
const summaryOf = (...utterances: never[]) => treeRecordingSummary(captured(utterances));
const IN_DOCUMENT = { kind: "event", name: "gainFocus" };
const gap = (checkpoint: string, reason: string, document?: number) => ({ step: 0, key: "h", checkpoint, reason, ...(document !== undefined && { document }) });
const openingGap = (checkpoint: string, reason: string) => ({ step: -1, checkpoint, reason });
const orderGap = (reason: string) => ({ checkpoint: "order of events", reason });

describe("whether the record is whole", () => {
  test("with everything there it is complete", () => {
    const speech = said({ tree: tree() });
    expect(summaryOf(speech)).toEqual({
      complete: true, buffers: { sent: 1, dropped: 0, cut: 0, bytes: 100 }, keysWithNoBuffer: { count: 0, of: 1 }, readsCut: 0, eventsLost: 0, missing: [],
    });
  });

  test.each([
    ["a buffer a bound left out, by its name", tree({ now: state(null, { cut: "documentFull" }) }), [gap("at a word", "documentFull", 7)]],
    ["a bound an older add-on does not name", tree({ now: state(null) }), [gap("at a word", "a bound", 7)]],
    ["a buffer named and never received", tree({ now: state(2) }), [gap("at a word", "lost events", 7)]],
    ["a buffer that could not be read", tree({ now: { error: "OSError('secret words')" } }), [gap("at a word", "a read that failed")]],
    ["no ready document as it was said", tree({ now: null }), [gap("at a word", "no ready document")]],
    ["no ready document before the key", tree({ before: null, now: null }), [gap("before the key", "no ready document"), gap("at a word", "no ready document")]],
    ["a key NVDA runs no script for, with its document there", tree({ before: null }), [gap("before the key", "no state before the key")]],
    ["a bound before the key", tree({ before: state(null, { cut: "sessionFull" }) }), [gap("before the key", "sessionFull", 7)]],
  ])("names %s", (_what, recorded, missing) => {
    const speech = said({ tree: recorded });
    const summary = summaryOf(speech);
    expect(summary.missing).toEqual(missing);
    expect(summary.complete).toBe(false);
    expect(JSON.stringify(summary)).not.toContain("secret");
  });

  test("counts what the bounds left out, and what was named and never received, once each", () => {
    const first = said({ tree: tree({ now: state(2), cut: { documentFull: 2, sessionFull: 1 } }) });
    const again = said({ tree: tree({ now: state(2) }) });
    expect(summaryOf(first, again).buffers).toEqual({ sent: 1, dropped: 1, cut: 3, bytes: 100 });
  });

  test("a cut that no checkpoint names still makes it incomplete", () => {
    const speech = said({ tree: tree({ cut: { documentFull: 1 } }) });
    const summary = summaryOf(speech);
    expect([summary.missing, summary.complete]).toEqual([[], false]);
  });

  test("a silent key has no buffer before it, and is counted among the keys with none", () => {
    const summary = summaryOf();
    expect(summary.missing).toEqual([gap("before the key", "a silent key")]);
    expect(summary.keysWithNoBuffer).toEqual({ count: 1, of: 1 });
  });

  test("a late utterance's buffer and gaps are its step's", () => {
    const late = [{ ...(said({ tree: tree({ now: null }) }) as object), afterStep: 0 }];
    const summary = treeRecordingSummary(captured([], { late }));
    expect(summary.missing).toEqual([gap("at a word", "no ready document")]);
    expect(summary.keysWithNoBuffer).toEqual({ count: 0, of: 1 });
    expect(summary.buffers.sent).toBe(1);
  });

  test("speech from before the first key with everything there leaves no gap", () => {
    const opening = { ...(said({ tree: tree() }) as object), afterStep: -1 };
    const speech = said({ tree: tree() });
    expect(treeRecordingSummary(captured([speech], { late: [opening] })).missing).toEqual([]);
  });

  test("speech with no source at all is a failed read", () => {
    const speech = said(undefined);
    expect(summaryOf(speech).missing).toEqual([gap("before the key", "a read that failed"), gap("at a word", "a read that failed")]);
  });

  test("speech from before the first key is checked too, as no step's", () => {
    const opening = { ...(said({ tree: tree({ now: null }) }, IN_DOCUMENT) as object), afterStep: -1 };
    const speech = said({ tree: tree() });
    const summary = treeRecordingSummary(captured([speech], { late: [opening] }));
    expect(summary.missing).toEqual([openingGap("at a word", "no ready document"), openingGap("focus chain", "a read that failed")]);
    expect(summary.complete).toBe(false);
  });

  test.each([{ kind: "event", name: "gainFocus" }, { kind: "event", name: "focusEntered" }, { kind: "key", key: "NVDA+tab" }])(
    "%o is due a focus chain", (cause) => {
      const speech = said({ tree: tree() }, cause);
      expect(summaryOf(speech).missing).toEqual([gap("focus chain", "a read that failed", 7)]);
    });

  test.each([{ kind: "event", name: "nameChange" }, { kind: "key", key: "tab" }, { kind: "key", key: "NVDA+shift+tab" }, { kind: "key", key: "shift+tab" }, { kind: "unknown" }])(
    "%o is due none", (cause) => {
      const speech = said({ tree: tree() }, cause);
      expect(summaryOf(speech).missing).toEqual([]);
    });

  test.each([
    [{ objects: [{}], omitted: 0 }, []],
    [{ objects: [{}], omitted: 2 }, [gap("focus chain", "a bound", 7)]],
    [{ objects: [], omitted: 0 }, [gap("focus chain", "a read that failed", 7)]],
    [{ objects: [{ name: "x" }, { errors: { object: "E" } }], omitted: 0 }, [gap("focus chain", "a read that failed", 7)]],
    [{ objects: [{ name: "x", errors: { value: "E" } }], omitted: 0 }, []],
  ])("a focus chain of %o", (focus, missing) => {
    const speech = said({ tree: tree(), focus }, IN_DOCUMENT);
    expect(summaryOf(speech).missing).toEqual(missing);
  });

  test("with no tree at all it says error, and every checkpoint is a failed read", () => {
    const speech = said({});
    const summary = summaryOf(speech);
    expect(summary.error).toBe("the capture asked for the tree record and got no buffer");
    expect(summary.missing).toEqual([gap("before the key", "a read that failed"), gap("at a word", "a read that failed")]);
    expect(summary.complete).toBe(false);
  });

  test("a capture with no key and no buffer is not complete", () => {
    expect(treeRecordingSummary({ steps: [], late: [], order: ORDER }).complete).toBe(false);
  });

  test.each([
    { what: "an add-on without eventOrder", order: { ...ORDER, sendsEveryEvent: false }, readsCut: 0, reason: "an add-on without eventOrder" },
    { what: "events lost", order: { ...ORDER, eventsLost: 5 }, readsCut: 0, reason: "lost events" },
    { what: "reads past the add-on's bound", order: ORDER, readsCut: 2, reason: "a bound" },
  ])("the order of events is not whole with $what", ({ order, readsCut, reason }) => {
    const speech = said({ tree: tree({ readsCut }) });
    const summary = treeRecordingSummary(captured([speech], { order }));
    expect(summary.missing).toEqual([orderGap(reason)]);
    expect(summary.complete).toBe(false);
    expect([summary.eventsLost, summary.readsCut]).toEqual([order.eventsLost, readsCut]);
  });
});

const LEFT_OUT = said({ tree: tree({ now: state(null, { cut: "documentFull" }), cut: { documentFull: 1 } }) });

test("the tree record's files are shipped with the worker and count in its code version", () => {
  expect(WORKER_FILES).toEqual(expect.arrayContaining(["own-nvda/tree-recording.ts", "own-nvda/tree-recording.types.ts"]));
});

describe("what the capture's answer and the log say", () => {
  const summary = summaryOf(LEFT_OUT);

  test("the last mark is the answer's, without the mark's own fields", () => {
    const diagnostics = [{ event: "treeRecording", complete: true }, { event: "treeRecording", atMs: 9, ...summary }, { event: "other" }];
    expect(treeRecordingField(diagnostics)).toEqual({ treeRecording: summary });
    expect([treeRecordingField([{ event: "other" }]), treeRecordingField(undefined)]).toEqual([{}, {}]);
    expect(treeRecordingField([{ event: "treeRecording", ...summary, error: "no buffer" }]).treeRecording?.error).toBe("no buffer");
  });

  test("one line in numbers, and none for a capture that did not ask", () => {
    expect(treeRecordingLogLine({ treeRecording: summary })).toBe(
      "treeRecording: INCOMPLETE, 1 buffers (100 bytes), 0 dropped, 1 cut, 0 of 1 keys with no buffer, 1 checkpoints missing, 0 reads cut, 0 events lost");
    expect(treeRecordingLogLine({ treeRecording: { ...summary, complete: true } })).toMatch(/^treeRecording: complete,/);
    expect(treeRecordingLogLine({})).toBeUndefined();
  });
});

test("the record keeps the fields announcement-emulator's box_tree/record.py reads of it, which passes over any other", async () => {
  const { addon, session } = await recording(ASKED);
  addon.reply = () => [gesture, { ...speech(["word"]), source: { tree: tree() } }, scriptDone, settled];
  await session.press("h");
  addon.send({ ...speech(["late"], "unknown"), source: {} });
  await session.spokenPhraseLog();
  const { steps, late } = session.record();
  expect(steps[0]?.key).toBe("h");
  expect(steps[0]?.utterances[0]).toMatchObject({ phrase: "word", cause: { kind: "key" }, inScript: true, from: { tree: tree() } });
  expect(late[0]?.afterStep).toBe(0);
});
