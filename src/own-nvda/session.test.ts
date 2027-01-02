// OUR NVDA behind `ScreenReaderSession` (A11-814, step 6): when a step ends, what is logged, and how a fault is named.
// The add-on is a fake: these prove the worker's half of protocol 2, not what NVDA says.
import { describe, expect, test } from "@rstest/core";
import { faultCode, FAULT } from "../capture-faults.ts";
import { bufferChange, buffer, FakeAddon, focusRetaken, gesture, nearAnswer, nvdaEvent, says, scriptDone, settled, sound, speech, type Reply } from "./fake-addon.ts";
import type { PageAnswer, PageChanges, PageQuestion } from "../page-changes.ts";
import { ownNvdaSession, type OwnSession, type StepBounds } from "./session.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const BOUNDS: Partial<StepBounds> = { gestureMs: 200, scriptMs: 200, tabMs: 120, activationMs: 120, fieldMs: 60, pageMs: 200, pingMs: 60,
  modeQuietMs: 40, modeSettleMs: 200, modeDocumentMs: 150,
  cancelSettleMs: 10, stopReadingMs: 200 };

async function started(reply?: FakeAddon["reply"], bounds: Partial<StepBounds> = BOUNDS) {
  const addon = new FakeAddon();
  if (reply) addon.reply = reply;
  const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds });
  await session.start();
  return { addon, session };
}

const codeOf = async (run: Promise<unknown>) => faultCode(await run.then(() => null, (error: unknown) => error));

describe("the phrase log", () => {
  test("holds the first utterance of each step, and an empty entry for a silent one", async () => {
    const { addon, session } = await started();
    addon.reply = () => says(['heading', 'level 1'], ['Welcome']);
    await session.next();
    addon.reply = () => says();
    await session.next();
    addon.reply = () => says(['Some text']);
    await session.perform(session.keyboardCommands.moveToNextHeading!);
    expect(await session.spokenPhraseLog()).toEqual(["heading, level 1", "", "Some text"]);
    expect(await session.lastSpokenPhrase()).toBe("Some text");
    expect(await session.itemText()).toBe("Some text");
    expect(addon.keys).toEqual(["downarrow", "downarrow", "h"]);
    await session.clearSpokenPhraseLog();
    expect(await session.spokenPhraseLog()).toEqual([]);
  });

  test("the title and the current line are what the key's script said, not a notice said under the same key (A11-1046)", async () => {
    const { addon, session } = await started();
    addon.reply = () => [gesture, speech(["a browser notice"], "key", false), speech(["Page title"]), scriptDone, settled];
    await session.perform(session.keyboardCommands.reportTitle!);
    await session.perform(session.keyboardCommands.readLine!);
    addon.reply = () => [gesture, speech(["a browser notice"], "key", false), scriptDone, settled];
    await session.perform(session.keyboardCommands.reportTitle!);
    addon.reply = () => [gesture, speech(["said outside the script"], "key", false), scriptDone, settled];
    await session.press("h");
    expect(await session.spokenPhraseLog()).toEqual(["Page title", "Page title", "", "said outside the script"]);
  });

  test("an add-on that does not say which speech a script made fails as an old build (A11-1046)", async () => {
    const { addon, session } = await started();
    addon.sendsScriptSpeech = false;
    await session.stop();
    const stops = addon.stopped;
    expect(await codeOf(session.start())).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
    expect(addon.stopped).toBe(stops + 1); // the refused NVDA is not left running
  });

  test("a refused NVDA that will not stop still fails as an old build (A11-1046)", async () => {
    const addon = new FakeAddon();
    addon.sendsScriptSpeech = false;
    const stuck = async () => ({ ...await addon.start(), stop: async () => { throw new Error("will not stop"); } });
    const session = ownNvdaSession({ installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" }, { start: stuck });
    expect(await codeOf(session.start())).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
  });

  test("every utterance, with its cause, goes to the record", async () => {
    const { session } = await started(() => says(['one'], ['two']));
    await session.press("h");
    const [step] = session.record().steps;
    expect(step).toMatchObject({ key: "h", kind: "script", endedBy: "scriptDone" });
    expect(step!.utterances.map((u) => [u.phrase, u.cause?.kind])).toEqual([["one", "key"], ["two", "key"]]);
  });
});

describe("what is logged is what NVDA queued", () => {
  test("its symbol processing is in the phrase, as in guidepup's log; what was asked to be said is not", async () => {
    const { addon, session } = await started();
    addon.reply = () => [gesture, { ...speech(["GENDER plus SEXUALITY", "link"]), raw: "['GENDER + SEXUALITY', 'link']" }, scriptDone, settled];
    await session.press("h");
    expect(await session.spokenPhraseLog()).toEqual(["GENDER plus SEXUALITY, link"]);
  });
});

describe("an add-on older than the worker", () => {
  test("speech with no queued strings fails the capture by name, and is not logged as what was asked to be said", async () => {
    const { addon, session } = await started();
    addon.reply = () => [gesture, { ...speech([]), strings: undefined, raw: "['U.S.']" }, scriptDone, settled];
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
  });
});

describe("when a step ends", () => {
  test("a script's key ends at scriptDone, and speech after it is late: listed with its cause, in no step", async () => {
    const { addon, session } = await started((key) => says([key === "h" ? 'a heading' : 'next']));
    await session.press("h");
    addon.send(speech(['late alert'], "event")); // sent here, not on a timer: on a busy host one can overtake the key's events
    await new Promise((resolve) => setTimeout(resolve, 50));
    await session.press("k");
    expect(await session.spokenPhraseLog()).toEqual(["a heading", "next"]);
    expect(session.record().late).toMatchObject([{ phrase: "late alert", cause: { kind: "event" }, afterStep: 0, ms: expect.any(Number) }]);
    expect(addon.keys).toEqual(["h", "k"]);
  });

  test("Tab waits for the focus event and then the empty queue, so what the browser says is this step's", async () => {
    const { session } = await started(() => [gesture, scriptDone, settled,
      { ...speech(['Home', 'link'], "event"), afterMs: 30 }, { ...nvdaEvent("gainFocus"), afterMs: 30 }, { ...settled, afterMs: 30 }]);
    await session.press("Tab");
    expect(await session.spokenPhraseLog()).toEqual(["Home, link"]);
    expect(session.record().steps[0]).toMatchObject({ kind: "tab", endedBy: "event", windowMs: 120 });
  });

  test("a Tab that moves nothing ends at its window, silent, after NVDA answered a ping", async () => {
    const { session } = await started(() => says());
    await session.press("Shift+Tab");
    expect(await session.spokenPhraseLog()).toEqual([""]);
    expect(session.record().steps[0]).toMatchObject({ kind: "tab", endedBy: "window", windowMs: 120 });
  });

  test.each([["Enter", "stateChange"], ["Space", "valueChange"]])("%s waits for a browser event", async (key, name) => {
    const { session } = await started(() => [gesture, scriptDone,
      { ...speech(['expanded'], "event"), afterMs: 30 }, { ...nvdaEvent(name), afterMs: 30 }, { ...settled, afterMs: 30 }]);
    await session.press(key);
    expect(await session.spokenPhraseLog()).toEqual(["expanded"]);
    expect(session.record().steps[0]).toMatchObject({ kind: "activation", endedBy: "event" });
  });

  test("in focus mode a typed character waits for its echo; after browse mode returns a letter does not", async () => {
    const { addon, session } = await started();
    addon.reply = () => [gesture, { ...scriptDone, mode: "focus" }, settled];
    await session.press("h");
    addon.reply = () => [gesture, scriptDone, { ...speech(['a'], "event"), afterMs: 20 }, { ...nvdaEvent("typedCharacter"), afterMs: 20 }, { ...settled, afterMs: 20 }];
    await session.type("a");
    addon.reply = () => [gesture, { ...scriptDone, mode: "browse" }, settled];
    await session.press("Escape");
    addon.reply = () => says(['link']);
    await session.press("k");
    expect(session.record().steps.map((step) => [step.key, step.kind])).toEqual([["h", "script"], ["typed", "field"], ["escape", "field"], ["k", "script"]]);
    expect(await session.spokenPhraseLog()).toEqual(["", "a", "", "link"]);
  });

  test("a page reload waits for a loading buffer to be ready, and then for the queue", async () => {
    const { session } = await started(() => [gesture, scriptDone, buffer("loading"), speech(['Refreshed'], "unknown"), settled,
      { ...buffer("ready"), afterMs: 40 }, { ...settled, afterMs: 40 }]);
    const before = Date.now();
    await session.perform(session.keyboardCommands.refreshBrowseDocument!);
    expect(Date.now() - before).toBeGreaterThanOrEqual(35);
    expect(session.record().steps[0]).toMatchObject({ kind: "page", endedBy: "buffer" });
  });

  test("a buffer that never loads ends the step at the page budget, with no fault", async () => {
    const { session } = await started(() => [gesture, scriptDone, buffer("loading"), settled]);
    await session.perform(session.keyboardCommands.refreshBrowseDocument!);
    expect(session.record().steps[0]).toMatchObject({ endedBy: "page-budget" });
    expect(session.fault()).toBeNull();
  });
});

describe("a Tab or an activation that has heard nothing yet (A11-933)", () => {
  /** The product's own bounds: the wait under test is one of them. */
  const atProductBounds = async (reply: FakeAddon["reply"]) => (await started(reply, {})).session;

  async function timed(run: Promise<unknown>): Promise<number> {
    const startedAt = Date.now();
    await run;
    return Date.now() - startedAt;
  }

  test.each([["Enter", "stateChange", 248], ["Tab", "gainFocus", 349]])(
    "%s: speech that follows the event and the empty queue is the step's phrase", async (key, name, afterMs) => {
      const session = await atProductBounds(() => [gesture, scriptDone, nvdaEvent(name), settled, { ...speech(["expanded"], "event"), afterMs }]);
      await session.press(key);
      expect(await session.spokenPhraseLog()).toEqual(["expanded"]);
      expect(session.record().late).toEqual([]);
    });

  test("a Tab with an event and no speech ends 500 ms after scriptDone, silent", async () => {
    const session = await atProductBounds(() => [gesture, scriptDone, nvdaEvent("gainFocus"), settled]);
    const took = await timed(session.press("Tab"));
    expect(took).toBeGreaterThanOrEqual(495);
    expect(took).toBeLessThan(950);
    expect(await session.spokenPhraseLog()).toEqual([""]);
  });

  test("a step that has spoken ends at the empty queue, without the wait", async () => {
    const session = await atProductBounds(() => [gesture, speech(["Home", "link"], "event"), scriptDone, nvdaEvent("gainFocus"), settled]);
    expect(await timed(session.press("Tab"))).toBeLessThan(400);
  });
});

describe("the mode a step goes by", () => {
  test.each([
    ["a new document NVDA is in focus mode on, with no sound", [gesture, { ...buffer("ready", 2), mode: "focus" }, { ...scriptDone, mode: "focus" }, settled], "field"],
    ["a new document alone, which says nothing of the mode", [gesture, buffer("ready", 2), scriptDone, settled], "script"],
    ["a mode sound, which does not say the mode NVDA is in", [gesture, sound("focusMode.wav"), scriptDone, settled], "script"],
  ])("the mode is what the add-on says: %s", async (_name, reply, kind) => {
    const { addon, session } = await started(() => reply);
    await session.press("h");
    addon.reply = () => says();
    await session.press("ArrowDown");
    expect(session.record().steps.at(-1)).toMatchObject({ kind });
  });

  test("a Tab's step carries the mode the browser's event left, which its scriptDone did not know", async () => {
    const { addon, session } = await started();
    addon.reply = () => [gesture, scriptDone, { ...nvdaEvent("gainFocus"), afterMs: 20 }, { ...buffer("ready"), mode: "focus", afterMs: 20 },
      { ...settled, afterMs: 20 }];
    await session.press("Tab");
    addon.reply = () => says();
    await session.press("a");
    expect(session.record().steps.map((step) => [step.kind, step.mode])).toEqual([["tab", "focus"], ["field", "focus"]]);
  });

  test("a pause is waited between a key and the next, outside the first one's own call, and is in the record", async () => {
    const { addon, session } = await started();
    const sentAt: number[] = [];
    addon.reply = () => { sentAt.push(Date.now()); return says(['a']); };
    session.beginCapture({ stepPauseMs: 150 });
    const before = Date.now();
    await session.press("h");
    expect(Date.now() - before).toBeLessThan(140);
    await session.type("abc");
    await session.press("h");
    expect(sentAt[1]! - sentAt[0]!).toBeGreaterThanOrEqual(140);
    expect(sentAt[3]! - sentAt[1]!).toBeLessThan(140); // no pause inside one call's typed text
    expect(sentAt[4]! - sentAt[3]!).toBeGreaterThanOrEqual(140);
    expect(session.record().stepPauseMs).toBe(150);
    session.beginCapture();
    expect(session.record().stepPauseMs).toBe(0);
  });

  test("a mode the add-on could not read is in the record, not taken for a key it could not press", async () => {
    const { session } = await started(() => [gesture, { type: "error", where: "mode", message: "boom" }, { ...scriptDone, mode: null }]);
    await session.press("h");
    expect(session.record().modeErrors).toEqual(["boom"]);
    expect(session.fault()).toBeNull();
  });
});

describe("faults are named by code, and end the session", () => {
  test("no gesture", async () => {
    const { session } = await started(() => []);
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_NO_GESTURE);
  });

  test("a key the add-on refuses", async () => {
    const { session } = await started(() => [{ type: "error", where: "command", message: "no such key" }]);
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_NO_GESTURE);
  });

  test("no scriptDone", async () => {
    const { session } = await started(() => [gesture]);
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_NO_SCRIPT_DONE);
  });

  test("a frozen main thread: no scriptDone and no pong", async () => {
    const { addon, session } = await started(() => [gesture]);
    addon.answersPings = false;
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_FROZEN);
  });

  test("a frozen main thread behind a silent Tab is not read as silence", async () => {
    const { addon, session } = await started(() => says());
    addon.answersPings = false;
    expect(await codeOf(session.press("Tab"))).toBe(FAULT.OWN_NVDA_FROZEN);
    expect(faultCode(await session.spokenPhraseLog().catch((error: unknown) => error))).toBe(FAULT.OWN_NVDA_FROZEN);
  });

  test("the socket closing mid-step, after which every call and the capture see that fault", async () => {
    const { addon, session } = await started(() => [gesture]);
    setTimeout(() => addon.drop(), 20);
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_SOCKET_CLOSED);
    expect(await codeOf(session.press("k"))).toBe(FAULT.OWN_NVDA_SOCKET_CLOSED);
    expect(faultCode(session.fault())).toBe(FAULT.OWN_NVDA_SOCKET_CLOSED);
  });

  test("events the add-on lost", async () => {
    const { session } = await started(() => [gesture, { type: "dropped", count: 3 }]);
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_EVENTS_LOST);
  });

  test("a new start clears the fault and stops the NVDA left behind", async () => {
    const { addon, session } = await started(() => []);
    await codeOf(session.press("h"));
    await session.start();
    expect(addon.stopped).toBe(1);
    expect(session.fault()).toBeNull();
    addon.reply = () => says(['back']);
    await session.press("h");
    expect(await session.lastSpokenPhrase()).toBe("back");
  });
});

test("a stopped session refuses its calls, and a second stop does nothing", async () => {
  const { addon, session } = await started();
  await session.stop();
  await session.stop();
  expect(addon.stopped).toBe(1);
  await expect(session.press("h")).rejects.toThrow(/not running/);
});

test("a caller that gave up on one key does not take its events from the next", async () => {
  const { session } = await started((key) => (key === "tab" ? says() : says(['link'])));
  const abandoned = session.press("Tab");
  await session.press("k");
  await abandoned;
  expect(await session.spokenPhraseLog()).toEqual(["", "link"]);
});

describe("keys whose speech comes from the browser or a dialog", () => {
  const later = (name: string, phrase: string[]) =>
    [gesture, scriptDone, settled, { ...speech(phrase, "event"), afterMs: 20 }, { ...nvdaEvent(name), afterMs: 20 }, { ...settled, afterMs: 20 }];

  test("NVDA+F7 waits for the Elements List to announce itself", async () => {
    const { session } = await started(() => later("gainFocus", ['Elements List', 'dialog']));
    await session.perform(session.keyboardCommands.browseModeElementsList!);
    expect(await session.lastSpokenPhrase()).toBe("Elements List, dialog");
  });

  test("outside a document a plain or Alt key waits for its event, and an NVDA command does not", async () => {
    const { addon, session } = await started(() => [gesture, buffer("none", null as unknown as number), scriptDone, settled]);
    await session.press("h");
    addon.reply = () => later("stateChange", ['Landmarks', 'radio button']);
    await session.press("Alt+d");
    addon.reply = () => says(['title']);
    await session.perform(session.keyboardCommands.reportTitle!);
    expect(session.record().steps.map((step) => step.kind)).toEqual(["script", "field", "script"]);
    expect(await session.spokenPhraseLog()).toEqual(["", "Landmarks, radio button", "title"]);
  });

  test("a mode sound that arrived after the last step has the mode asked for before the next key", async () => {
    const { addon, session } = await started(() => [gesture, scriptDone, { ...sound("focusMode.wav"), afterMs: 10 }]);
    await session.press("h");
    addon.mode = "focus";
    await new Promise((resolve) => setTimeout(resolve, 30));
    addon.reply = () => says();
    await session.press("ArrowDown");
    expect(session.record().steps.at(-1)).toMatchObject({ kind: "field" });
  });

  test("an Enter that sets a buffer loading gives up at the shorter budget", async () => {
    const addon = new FakeAddon();
    addon.reply = () => [gesture, scriptDone, buffer("loading"), nvdaEvent("stateChange"), settled];
    const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds: { ...BOUNDS, loadingAfterKeyMs: 50, pageMs: 5_000 } });
    await session.start();
    await session.act();
    expect(session.record().steps[0]).toMatchObject({ endedBy: "page-budget", windowMs: 50 });
  });
});

describe("a connection lost between keys is not read as silence", () => {
  test.each([
    ["a read of the log", async (session: OwnSession) => codeOf(session.spokenPhraseLog())],
    ["the capture's own check", async (session: OwnSession) => faultCode(session.fault())],
  ])("%s sees it", async (_name, read) => {
    const { addon, session } = await started(() => says(['a']));
    await session.press("h");
    addon.drop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await read(session)).toBe(FAULT.OWN_NVDA_SOCKET_CLOSED);
  });
});

describe("asked which mode it is in", () => {
  test("answers once nothing more is coming: a focus on its way is waited for", async () => {
    const { session } = await started(() => [gesture, scriptDone, { ...nvdaEvent("gainFocus"), afterMs: 20 },
      { ...buffer("ready"), mode: "focus", afterMs: 40 }]);
    await session.press("Escape");
    expect(await session.readingMode!.current()).toBe("focus");
  });

  test("waits for a loading buffer to be ready", async () => {
    const { session } = await started(() => [gesture, scriptDone, { ...buffer("loading"), mode: null },
      { ...buffer("ready"), mode: "browse", afterMs: 120 }]);
    await session.press("h");
    expect(await session.readingMode!.current()).toBe("browse");
  });

  test("an add-on that sends no mode fails as an old build", async () => {
    const { addon, session } = await started();
    addon.sendsMode = false;
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
  });
});

/** A limit far above a test's own time: an answer that needed it would be the error it is. */
const LONG: Partial<StepBounds> = { ...BOUNDS, modeDocumentMs: 4_000, refocusMs: 4_000 };
const ownFocus: Reply[] = [nvdaEvent("gainFocus"), settled];
const outside: Reply[] = [focusRetaken(false, "a private title", "TAB"), ...ownFocus];
const inDocument: Reply[] = [focusRetaken(true, "a private title", "DOCUMENT"), ...ownFocus];
const busy: Reply = { ...focusRetaken(true), source: { how: "focus", role: "DOCUMENT", states: ["BUSY"], name: "" } };
const ready = (afterMs: number): Reply => ({ ...buffer("ready"), mode: "browse", afterMs });
const later = (afterMs: number): Reply[] => [{ ...nvdaEvent("gainFocus"), afterMs }, ready(afterMs), { ...settled, afterMs }];

/** NVDA with no mode, answering each `focus` question with what `focus` gives for it. */
async function noMode(focus: FakeAddon["focus"], bounds: Partial<StepBounds> = LONG) {
  const { addon, session } = await started(undefined, bounds);
  addon.mode = null;
  addon.focus = focus;
  const ask = (pageExpected = false) => session.readingMode!.current({ pageExpected });
  return { addon, session, ask };
}

const reasonOf = (run: Promise<unknown>) => run.then((mode) => `answered ${String(mode)}`, (error: Error) => error.message);

describe("asked which mode where NVDA has none (A11-1116)", () => {
  test("a focus outside any document, with no page expected, is `null` at once", async () => {
    const { addon, ask } = await noMode(() => outside);
    expect(await ask()).toBeNull();
    expect(addon.focusAsked).toBe(1);
  });

  test("outside with the page expected, a focus event that comes late is waited for", async () => {
    const { addon, ask } = await noMode(() => [...outside, ...later(100)]);
    expect(await ask(true)).toBe("browse");
    expect(addon.focusAsked).toBe(1);
  });

  test("one that never comes ends at the limit, with a reason that holds no page text, and the session goes on", async () => {
    const { addon, session, ask } = await noMode(() => outside, BOUNDS);
    expect(await reasonOf(ask(true))).toBe("no document in 150 ms: NVDA's focus is on a TAB outside any document");
    expect(addon.focusAsked).toBe(1); // the question's own `gainFocus` asks nothing again
    addon.reply = () => says(["next"]);
    await session.press("h");
    expect(session.fault()).toBeNull();
  });

  test("a second `gainFocus` before the pong is news, and the question is asked again", async () => {
    const { addon, ask } = await noMode((question) => (question === 1
      ? [...outside, nvdaEvent("gainFocus")] : [...inDocument.slice(0, 2), ready(0), settled]));
    expect(await ask(true)).toBe("browse");
    expect(addon.focusAsked).toBe(2);
  });

  test("in a document whose `gainFocus` ran, no buffer is `null` at once, page expected or not", async () => {
    const { addon, ask } = await noMode(() => inDocument);
    expect(await ask()).toBeNull();
    expect(await ask(true)).toBeNull();
    expect(addon.focusAsked).toBe(2);
  });

  test("a `BUSY` document gets no buffer yet, and is waited for", async () => {
    const { ask } = await noMode(() => [busy, ...ownFocus, ready(100), { ...settled, afterMs: 100 }]);
    expect(await ask()).toBe("browse");
  });

  test("a `BUSY` document that stays so ends at the limit with its reason", async () => {
    const { ask } = await noMode(() => [busy, ...ownFocus], BOUNDS);
    expect(await reasonOf(ask())).toBe("no document in 150 ms: NVDA's focus is on a busy DOCUMENT");
  });

  test("a `gainFocus` that never comes ends at the limit with its reason", async () => {
    const { ask } = await noMode(() => [focusRetaken(true, "", "DOCUMENT")], BOUNDS);
    expect(await reasonOf(ask())).toBe("no gainFocus in 150 ms for the DOCUMENT it was asked to take");
  });

  test("a buffer the add-on reports loading only with `settled` is seen, and waited for", async () => {
    const { ask } = await noMode(() => [...inDocument.slice(0, 2), { ...buffer("loading"), mode: null, afterMs: 30 },
      { ...settled, afterMs: 30 }, ready(120)]);
    expect(await ask()).toBe("browse");
  });

  test("a buffer still loading at the limit is an error that says so", async () => {
    const { addon, ask } = await noMode(() => inDocument, BOUNDS);
    addon.send({ ...buffer("loading"), mode: null });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await reasonOf(ask())).toBe("no mode in 150 ms: NVDA's document is still loading");
    expect(addon.focusAsked).toBe(0);
  });

  test("with no focus object at all, a document that turns up is waited for", async () => {
    const { addon, ask } = await noMode(() => [focusRetaken(false, null), ...later(100)]);
    expect(await ask()).toBe("browse");
    expect(addon.focusAsked).toBe(1);
  });

  test("no focus object and nothing after it ends at the limit with its reason", async () => {
    const { ask } = await noMode(() => [focusRetaken(false, null)], BOUNDS);
    expect(await reasonOf(ask())).toBe("no document in 150 ms: NVDA found no focus object");
  });
});

describe("the answer to the focus question (A11-1116)", () => {
  test("the add-on's own repair, which answers no question, is not taken for it", async () => {
    const { ask } = await noMode(() => [{ ...focusRetaken(false, "", "PANE"), id: null }, ...inDocument.slice(0, 2), ready(0), settled]);
    expect(await ask()).toBe("browse");
  });

  test("none at all is the capture's fault", async () => {
    const { session, ask } = await noMode(() => [], BOUNDS);
    expect(await reasonOf(ask())).toBe("no answer to the focus question in 200 ms");
    expect(faultCode(session.fault())).toBe(FAULT.OWN_NVDA_NO_SCRIPT_DONE);
  });

  test("an object with no role is still named in the reason", async () => {
    const { ask } = await noMode(() => [{ ...focusRetaken(false), source: { how: "focus", role: null, states: [], name: "" } }, ...ownFocus], BOUNDS);
    expect(await reasonOf(ask(true))).toBe("no document in 150 ms: NVDA's focus is on a control outside any document");
  });
});

describe("the focus taken again (A11-1116)", () => {
  const takeAgain = async (focus: Reply[]) => {
    const { session } = await noMode(() => focus);
    const startedAt = Date.now();
    const answer = await session.documentFocus!.takeAgain();
    return { answer, took: Date.now() - startedAt };
  };

  test("in the page with no mode, ends on the `gainFocus`", async () => {
    const { answer, took } = await takeAgain([focusRetaken(true, "app", "APPLICATION"), ...ownFocus]);
    expect(answer).toMatchObject({ inDocument: true, mode: null });
    expect(took).toBeLessThan(2_000); // the limit is 4,000
  });

  test("outside the page, a mode is still waited for", async () => {
    const { answer } = await takeAgain([...outside, ready(100)]);
    expect(answer.mode).toBe("browse");
  });

  test("a `BUSY` document's mode is still waited for", async () => {
    const { answer } = await takeAgain([busy, ...ownFocus, ready(100)]);
    expect(answer.mode).toBe("browse");
  });
});

test("each step of the record says when its key was sent, on the worker's clock, and whether the capture presses at once (A11-969)", async () => {
  const { session } = await started();
  session.beginCapture({ pressAtOnce: true });
  const from = Date.now();
  await session.press("h");
  const [step] = session.record().steps;
  expect(step!.sentAtEpochMs).toBeGreaterThanOrEqual(from);
  expect(step!.sentAtEpochMs).toBeLessThanOrEqual(Date.now());
  expect(session.record().pressAtOnce).toBe(true);
});

// Before an activation NVDA is brought to silence, as guidepup does (A11-1012).
const cancel = { type: "cancel" };

/** `controls` answers each Control press in turn, the last one again for the rest; `entered` answers Enter. */
async function activating(controls: Reply[][], entered: Reply[] = says(["Loading page"]), bounds: Partial<StepBounds> = BOUNDS) {
  let pressed = 0;
  const { addon, session } = await started((key) => (key === "control"
    ? controls[Math.min(pressed++, controls.length - 1)]!
    : entered), bounds);
  const startedAt = Date.now();
  await session.act();
  const record = session.record();
  return { addon, session, record, preparation: record.steps.at(-1)!.preparation!, took: Date.now() - startedAt };
}

const answered: Reply[] = [gesture, cancel, scriptDone, settled];
const unanswered: Reply[] = [gesture, scriptDone, settled];
const spoken: Reply[] = [gesture, cancel, scriptDone, { ...speech(["still talking"], "event"), afterMs: 5 }, settled];
const WAITS: Partial<StepBounds> = { ...BOUNDS, cancelSettleMs: 80 };

describe("the silence before an activation", () => {
  test("Control, its cancel, the settle, then Enter: no step and no entry in the log", async () => {
    const { addon, session, record, preparation, took } = await activating([answered], says(["Loading page"]), WAITS);
    expect(addon.keys).toEqual(["control", "enter"]);
    expect(record.steps.map((step) => step.key)).toEqual(["enter"]);
    expect(await session.spokenPhraseLog()).toEqual(["Loading page"]);
    expect(preparation).toMatchObject({ rounds: 1, cancels: 1, gaveUp: false });
    expect(took).toBeGreaterThanOrEqual(75);
  });

  test("a cancel that NVDA queued before the pong is counted (A11-1116)", async () => {
    const { preparation } = await activating([[gesture, scriptDone, cancel, settled]], says(["a"]), WAITS);
    expect(preparation).toMatchObject({ rounds: 1, cancels: 1 });
  });

  test("speech from before the preparation makes no second round", async () => {
    const { addon, session } = await started((key) => (key === "control" ? answered : says(["a"])));
    addon.send(speech(["earlier"], "event"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await session.act();
    expect(addon.keys).toEqual(["control", "enter"]);
  });

  test("the request's pause is waited before the Control and after the Enter", async () => {
    const sentAt: number[] = [];
    const { addon, session } = await started();
    addon.reply = (key) => { sentAt.push(Date.now()); return key === "control" ? answered : says(["a"]); };
    session.beginCapture({ stepPauseMs: 150 });
    await session.press("h");
    await session.act();
    await session.press("h");
    expect(addon.keys).toEqual(["h", "control", "enter", "h"]);
    expect(sentAt[1]! - sentAt[0]!).toBeGreaterThanOrEqual(140);
    expect(sentAt[3]! - sentAt[2]!).toBeGreaterThanOrEqual(140);
  });

  test("a Control with no cancel ends at the pong, with no time waited for one (A11-1116)", async () => {
    const { preparation } = await activating([unanswered], says(["a"]), { ...BOUNDS, cancelSettleMs: 10, pingMs: 5_000 });
    expect(preparation).toMatchObject({ rounds: 1, cancels: 0 });
    expect(preparation.ms).toBeLessThan(900); // the old wait for a `cancel` was 1,000
  });

  test("speech during a round makes another, and is late, in no step", async () => {
    const { addon, session, record, preparation } = await activating([spoken, answered]);
    expect(addon.keys).toEqual(["control", "control", "enter"]);
    expect(preparation).toMatchObject({ rounds: 2, cancels: 2, gaveUp: false });
    expect(record.late.map((utterance) => utterance.phrase)).toEqual(["still talking"]);
    expect(await session.spokenPhraseLog()).toEqual(["Loading page"]);
  });

  test("a page that never stops talking is pressed after stopReadingMs", async () => {
    const { addon, preparation } = await activating([spoken], says(["a"]), { ...BOUNDS, stopReadingMs: 100 });
    expect(addon.keys.at(-1)).toBe("enter");
    expect(preparation.gaveUp).toBe(true);
    expect(preparation.rounds).toBeGreaterThan(1);
    expect(preparation.ms).toBeGreaterThanOrEqual(100);
  });
});

describe("what an activation after that silence logs and records", () => {
  test("a first phrase that comes later than guidepup reads for is the Enter's all the same (A11-1133)", async () => {
    const at = [{ ...gesture, t: 1_000 }, scriptDone, { ...speech(["later"], "event"), t: 1_531 }, nvdaEvent("stateChange"), settled];
    const late = await activating([answered], at, {});
    expect(await late.session.spokenPhraseLog()).toEqual(["later"]);
    expect(late.record.steps[0]!.utterances).toMatchObject([{ phrase: "later", ms: 531 }]);
  });

  test("Enter as a key, and Tab, send no Control and log a late first phrase", async () => {
    const reply = () => [{ ...gesture, t: 1_000 }, scriptDone, { ...speech(["late"], "event"), t: 1_900 },
      nvdaEvent("gainFocus"), settled];
    const { addon, session } = await started(reply);
    await session.press("Enter");
    await session.press("Tab");
    expect(addon.keys).toEqual(["enter", "tab"]);
    expect(await session.spokenPhraseLog()).toEqual(["late", "late"]);
    expect(session.record().steps.map((step) => step.preparation)).toEqual([undefined, undefined]);
  });

  test("the record names the event that ended an activation, and when it ran after the key; a Tab has none", async () => {
    const { addon, session, record } = await activating([answered], [{ ...gesture, t: 1_000 }, scriptDone,
      { ...nvdaEvent("focusEntered"), t: 1_010 }, { ...nvdaEvent("stateChange"), t: 1_040 },
      { ...nvdaEvent("gainFocus"), t: 1_070 }, settled]);
    expect(record.steps[0]!.endingEvent).toEqual({ name: "stateChange", ms: 40 });
    addon.reply = () => [gesture, scriptDone, nvdaEvent("gainFocus"), settled];
    await session.press("Tab");
    expect(session.record().steps[1]!.endingEvent).toBeUndefined();
  });

  test.each([
    ["no gesture", [], FAULT.OWN_NVDA_NO_GESTURE],
    ["no scriptDone", [gesture], FAULT.OWN_NVDA_NO_SCRIPT_DONE],
    ["an add-on error after its gesture", [gesture, { type: "error", where: "command", message: "no such key" }, scriptDone],
      FAULT.OWN_NVDA_NO_GESTURE],
  ])("a Control with %s is a fault, and Enter is not pressed", async (_name, reply, code) => {
    const { addon, session } = await started(() => reply);
    expect(await codeOf(session.act())).toBe(code);
    expect(addon.keys).toEqual(["control"]);
  });

  describe("a page load after it gets what the preparation left of the caller's wait", () => {
    const loading = [gesture, scriptDone, buffer("loading"), nvdaEvent("stateChange"), settled];
    // Real timers: a 200 ms one may end at 199, and a busy host adds to every wait. So no expectation assumes how long
    // the preparation took, and each has most of a second to spare.
    const step = async (cancelSettleMs: number, waits: Partial<StepBounds> = {}) => (await activating([answered], loading,
      { ...BOUNDS, activationMs: 100, loadingAfterKeyMs: 200, cancelSettleMs, ...waits })).record.steps[0]!;

    test("all of its own budget after a short one", async () => {
      expect(await step(10, { activationMs: 1_000 })).toMatchObject({ endedBy: "page-budget", windowMs: 200 });
    });

    test("less after a long one", async () => {
      const { windowMs, preparation } = await step(200, { loadingAfterKeyMs: 1_000 });
      expect(windowMs).toBeGreaterThan(0);
      expect(windowMs).toBeLessThanOrEqual(100 + 1_000 - preparation!.ms);
    });

    test("none after one that used it all, and the record says 0", async () => {
      expect(await step(400)).toMatchObject({ endedBy: "page-budget", windowMs: 0 });
    });
  });
});

test("a caller's bounds on the wait for a quiet buffer are used in place of the read-through's (A11-1013)", async () => {
  const { session } = await started();
  const wait = await session.quietBuffer!({ quietMs: 20, ceilingMs: 60 });
  expect(wait.endedBy).toBe("ceiling"); // no buffer was ever reported ready
  expect(wait.waitedMs).toBeLessThan(1_000);
  await session.stop();
});

describe("what NVDA has queued since a key (A11-1049)", () => {
  test("is the step's utterances and what was late after it, never what came before the key or from another one", async () => {
    const { addon, session } = await started(() => says(['before']));
    const speaking = session.pressSpeech!;
    await session.press("h");
    addon.send(speech(['late, before the key'], "event"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const mark = await speaking.mark();
    expect(await speaking.since(mark)).toEqual({ phrases: [], keySentAtMs: null });
    // The bare Control before the Enter says nothing: what it said would be late, and on a slow machine counted here.
    addon.reply = (key) => (key === "control" ? [gesture, { type: "cancel" }, scriptDone, settled]
      : [gesture, scriptDone, { ...speech(['About, link'], "event"), afterMs: 10 }, { ...nvdaEvent("gainFocus"), afterMs: 10 }, { ...settled, afterMs: 10 }]);
    const sentAfter = Date.now();
    await session.act();
    addon.send(speech(['Loading page'], "event"));
    addon.send({ ...speech(['of the key, late']), trigger: { kind: "key" } });
    addon.send({ ...speech(['of another key']), trigger: { kind: "key", commandId: 1 } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { phrases, keySentAtMs } = await speaking.since(mark);
    expect(phrases).toEqual(["About, link", "Loading page", "of the key, late"]);
    expect(keySentAtMs).toBeGreaterThanOrEqual(sentAfter);
  });

  test("revision counts speech and buffer changes; listening reads what arrives", async () => {
    const { addon, session } = await started();
    const speaking = session.pressSpeech!;
    const before = await speaking.revision();
    addon.send(speech(['alert'], "event"));
    addon.send({ type: "bufferChange", document: 1, count: 1, ms: null });
    setTimeout(() => addon.send(speech(['while listening'], "event")), 10);
    await speaking.listen(50);
    expect(await speaking.revision()).toEqual({ speech: before.speech + 2, bufferChanges: before.bufferChanges + 1 });
  });

  test("a marker is answered by NVDA's main thread, and one that is not says so without ending the session", async () => {
    const { addon, session } = await started();
    const speaking = session.pressSpeech!;
    expect(await speaking.marker()).toBe(true);
    addon.answersPings = false;
    expect(await speaking.marker()).toBe(false);
    expect(session.fault()).toBeNull();
  });
});

// Before a key, the page near it and NVDA's buffer are waited for (A11-1091).
const still: PageAnswer = { origin: 1, ready: true, stillForMs: 9_999, changed: false, nearStillForMs: null, opaque: false, frameMs: 0, sinceChangeMs: null, byHeight: false };
const changing: PageAnswer = { ...still, changed: true, stillForMs: 0, nearStillForMs: 0 };
const CATCH_UP = { nearQuietMs: 30, loadQuietMs: 30, ceilingMs: 150, shortCeilingMs: 60, captureCeilingMs: 1_000, askEveryMs: 5, unansweredMs: 50 };

/** A session whose capture has a page that says what `answer` says. */
async function reading(answer: (question: PageQuestion) => PageAnswer | null = () => still, bounds: Partial<StepBounds> = BOUNDS) {
  const addon = new FakeAddon();
  const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds, catchUpBounds: CATCH_UP });
  await session.start();
  const asked: (PageQuestion & { keys: number })[] = [];
  const closed = { count: 0 };
  const page: PageChanges = {
    ask: async (question) => { asked.push({ ...question, keys: addon.keys.length }); return answer(question); },
    focused: async () => null,
    ignore: async () => undefined,
    close: () => { closed.count += 1; },
  };
  session.beginCapture({ page });
  return { addon, session, asked, closed };
}

const waits = (session: OwnSession) => session.record().steps.map((step) => step.caughtUp && [step.caughtUp.why, step.caughtUp.endedBy]);

describe("before a key, the page near it is waited for (A11-1091)", () => {
  test("the first key in a document waits for the load; a later one on a still page asks the page once and NVDA nothing", async () => {
    const { addon, session, asked } = await reading();
    await session.next();
    const nearAfterLoad = addon.nearAsked;
    const before = asked.length;
    await session.next();
    expect(waits(session)).toEqual([["load", "quiet"], undefined]);
    expect(addon.nearAsked).toBe(nearAfterLoad);
    expect(session.record().steps.at(-1)!.question).toMatchObject({ changed: false, stillForMs: 9_999, frameMs: 0 });
    expect(session.record().steps.at(-1)!.question).not.toHaveProperty("near");
    expect(asked.length).toBe(before + 1);
    expect(session.record().catchUp).toMatchObject({ asked: 2, waits: 1, ceilings: 0, unanswered: 0 });
  });

  test("a change near the line holds the key, and the wait is no part of the step's times", async () => {
    let changedUntil = 0;
    const { addon, session } = await reading((question) => (question.rect && Date.now() < changedUntil ? changing : { ...still, changed: Date.now() < changedUntil }));
    await session.next();
    changedUntil = Date.now() + 60;
    const askedAt = Date.now();
    await session.next();
    const step = session.record().steps[1]!;
    expect(step.caughtUp).toMatchObject({ why: "near", endedBy: "quiet" });
    expect(step.sentAtEpochMs).toBeGreaterThanOrEqual(changedUntil);
    expect(step.sentAtEpochMs - askedAt).toBeGreaterThanOrEqual(step.caughtUp!.ms);
    expect(addon.keys).toEqual(["downarrow", "downarrow"]);
  });
});

describe("a question nobody answers, and what the page cannot see (A11-1091)", () => {
  test("a near that says its place is the whole document's is recorded as that", async () => {
    const { addon, session } = await reading(() => ({ ...still, changed: true }));
    addon.near = () => ({ ...nearAnswer(), wholeDocument: true });
    await session.next();
    await session.next();
    expect(session.record().steps.at(-1)!.question!.near).toEqual({ answered: true, placed: true, wholeDocument: true, nearStillForMs: null, opaque: false });
  });

  test.each([
    ["never answered", () => null],
    ["answered with an error", (question: number): Reply => ({ type: "error", where: "near", message: "no", commandId: question })],
  ])("a near %s presses the key and is counted", async (_name, near) => {
    const { addon, session } = await reading(() => ({ ...still, changed: true }));
    await session.next();
    addon.near = near;
    await session.next();
    expect(addon.keys).toHaveLength(2);
    expect(session.record().catchUp!.unanswered).toBe(1);
    expect(session.fault()).toBeNull();
  });

  test("a near unanswered by a frozen NVDA fails the capture as frozen", async () => {
    const { addon, session } = await reading(() => ({ ...still, changed: true }));
    await session.next();
    addon.near = () => null;
    addon.answersPings = false;
    expect(await codeOf(session.next())).toBe(FAULT.OWN_NVDA_FROZEN);
  });

  test("a buffer update since the last key asks where the next one reads, and a frame there is waited for", async () => {
    const { addon, session } = await reading((question) => ({ ...still, opaque: Boolean(question.rect) || Boolean(question.anywhere) }));
    addon.reply = () => [gesture, scriptDone, buffer("ready"), bufferChange(), settled];
    await session.next();
    await session.readingMode!.current();
    await session.next();
    expect(waits(session)).toEqual([["load", "quiet"], ["near", "quiet"]]);
  });
});

describe("an activation's and typed text's waits (A11-1091)", () => {
  test("an Enter's wait is bounded and comes out of what its page load gets", async () => {
    let held = false;
    const { addon, session } = await reading(() => (held ? changing : still), { ...BOUNDS, loadingAfterKeyMs: 200 });
    await session.next();
    addon.reply = () => [gesture, scriptDone, nvdaEvent("stateChange"), buffer("loading"), settled];
    held = true;
    await session.press("Enter");
    const step = session.record().steps[1]!;
    expect(step.caughtUp).toMatchObject({ endedBy: "ceiling" });
    expect(step.caughtUp!.ms).toBeLessThan(CATCH_UP.ceilingMs);
    // The load loses what was timed around the wait, which holds the wait's own count: the record has both.
    expect(step.windowMs).toBe(200 - step.heldMs!);
    expect(step.heldMs).toBeGreaterThanOrEqual(step.caughtUp!.ms);
  });

  test("act() asks before it silences NVDA, and its wait comes out of the load too", async () => {
    let held = false;
    const { addon, session, asked } = await reading(() => (held ? changing : still), { ...BOUNDS, activationMs: 120, loadingAfterKeyMs: 200 });
    await session.next();
    held = true;
    addon.reply = (key) => (key === "control" ? says() : [gesture, scriptDone, nvdaEvent("stateChange"), buffer("loading"), settled]);
    const before = asked.length;
    await session.act();
    expect(asked[before]!.keys).toBe(1); // asked with only the earlier key sent: no Control yet
    const step = session.record().steps[1]!;
    expect(step.caughtUp).toMatchObject({ endedBy: "ceiling" });
    expect(step.windowMs).toBeLessThanOrEqual(120 + 200 - step.caughtUp!.ms - step.preparation!.ms);
  });

  test("typed text's wait has the short bound: its characters take most of the worker's 6 s", async () => {
    let held = false;
    const { session } = await reading(() => (held ? changing : still));
    await session.next();
    held = true;
    await session.type("ab");
    const typed = session.record().steps[1]!;
    expect(typed.caughtUp).toMatchObject({ endedBy: "ceiling" });
    expect(typed.caughtUp!.ms).toBeLessThan(CATCH_UP.ceilingMs);
  });

  test("time spent on a question that held nothing comes out of an Enter's load too", async () => {
    let silent = false;
    const { addon, session } = await reading(() => still, { ...BOUNDS, loadingAfterKeyMs: 200 });
    await session.next();
    session.beginCapture({ page: {
      ask: async () => { if (!silent) return still; await new Promise((resolve) => setTimeout(resolve, 40)); return null; },
      focused: async () => null, ignore: async () => undefined, close: () => undefined,
    } });
    await session.next();
    silent = true;
    addon.reply = () => [gesture, scriptDone, nvdaEvent("stateChange"), buffer("loading"), settled];
    await session.press("Enter");
    const step = session.record().steps.at(-1)!;
    expect(step.caughtUp).toBeUndefined();
    expect(step.windowMs).toBeLessThanOrEqual(165);
    expect(step.windowMs).toBe(200 - step.heldMs!);
  });

  test("typed text asks the page once, not once a character", async () => {
    const { session, asked } = await reading();
    await session.next();
    const before = asked.length;
    await session.type("abc");
    expect(asked.length).toBe(before + 1);
    expect(session.record().steps).toHaveLength(4);
  });
});

describe("the page watch over a capture (A11-1091)", () => {
  test("with no page watch no key waits, and the record says nothing of waits", async () => {
    const { addon, session } = await started();
    session.beginCapture({ page: null });
    await session.next();
    expect(addon.nearAsked).toBe(0);
    expect(session.record()).not.toHaveProperty("catchUp");
    expect(session.record().steps[0]).not.toHaveProperty("heldMs");
  });

  test("the watch is closed at the capture's end, after which no key asks it, and the record stays", async () => {
    const { session, asked, closed } = await reading();
    await session.next();
    const before = asked.length;
    session.endCapture();
    await session.next();
    expect(closed.count).toBe(1);
    expect(asked.length).toBe(before);
    expect(session.record().catchUp!.asked).toBe(1);
  });

  test("a new capture closes the watch of the one before and starts its counts and documents again", async () => {
    const { session, closed } = await reading();
    await session.next();
    session.beginCapture({ page: { ask: async () => still, focused: async () => null, ignore: async () => undefined, close: () => undefined } });
    await session.next();
    expect(closed.count).toBe(1);
    expect(waits(session)).toEqual([["load", "quiet"]]);
    expect(session.record().catchUp!.asked).toBe(1);
  });

  test("an add-on that cannot say what is near is refused as outdated", async () => {
    const addon = new FakeAddon();
    addon.sendsNearLine = false;
    const session = ownNvdaSession(OPTIONS, { start: addon.start });
    expect(await codeOf(session.start())).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
  });
});

// A11-1122: a page that speaks by itself. Its speech carries the key's id on a script's key, or the event's name.
const REGION = "powers economie";
const script = (phrase: string): Reply => speech([phrase]);
const beside = (phrase: string): Reply => speech([phrase], "key", false);
const announced = (phrase: string, cause: "liveRegionChange" | "unknown" = "liveRegionChange"): Reply =>
  ({ ...speech([phrase], "unknown", false), trigger: cause === "unknown" ? { kind: "unknown" } : { kind: "event", name: cause } });
const focused = (phrase: string): Reply => ({ ...speech([phrase], "event", false), trigger: { kind: "event", name: "gainFocus" } });
// Spoken before `scriptDone`, so that a script's key and a waiting one both hear it in their step.
const answers = (...said: Reply[]): Reply[] => [gesture, ...said, scriptDone, nvdaEvent("gainFocus"), nvdaEvent("typedCharacter"), settled];

/** A region that has changed by itself: twice before the key that asks, and nothing since. */
const CHANGING = { texts: [REGION], agesMs: [30, 60] };
const logOf = (...regions: { texts: string[]; agesMs: number[] }[]) =>
  async () => ({ texts: regions.flatMap((region) => region.texts), regions, changes: 9, dropped: 0 });

/** A session that knows NVDA's mode: in focus mode, a typed character's answer comes from the page's events. */
async function readingPage(liveText: (() => Promise<unknown>) | null, ...said: Reply[]) {
  const { addon, session } = await started(() => answers(...said));
  addon.mode = "focus";
  await session.documentFocus!.mode();
  session.beginCapture({ liveText: liveText as never });
  return { addon, session };
}

describe("the page's own speech is not a key's answer (A11-1122)", () => {
  test("a script's key answers with its own script's speech, not the page's that came first", async () => {
    const { session } = await readingPage(logOf(CHANGING), beside(REGION), script("Search, edit, focused"));
    await session.perform(session.keyboardCommands.reportCurrentFocus!);
    await session.press("h");
    expect(await session.spokenPhraseLog()).toEqual(["Search, edit, focused", "Search, edit, focused"]);
  });

  test("a script's key takes its own script's speech over other speech outside the script that is no live text", async () => {
    const { session } = await readingPage(logOf(CHANGING), beside("said outside the script"), script("Heading, level 1"));
    await session.perform(session.keyboardCommands.reportCurrentFocus!);
    expect(await session.lastSpokenPhrase()).toBe("Heading, level 1");
  });

  test("a script's key whose script said nothing takes the first speech that is not live text", async () => {
    const { session } = await readingPage(logOf(CHANGING), beside(REGION), beside("said outside the script"));
    await session.press("h");
    expect(await session.spokenPhraseLog()).toEqual(["said outside the script"]);
  });

  test.each(["liveRegionChange", "unknown"] as const)("a Tab, an Escape and a typed character pass over live text of cause %s", async (cause) => {
    const tab = await readingPage(logOf(CHANGING), announced(REGION, cause), focused("Name, edit"));
    await tab.session.press("Tab");
    const escape = await readingPage(logOf(CHANGING), announced(REGION, cause), announced("dialog closed", "unknown"));
    await escape.session.press("Escape");
    const typed = await readingPage(logOf(CHANGING), announced(REGION, cause), announced("1", "unknown"));
    await typed.session.type("1");
    expect([await tab.session.lastSpokenPhrase(), await escape.session.lastSpokenPhrase(), await typed.session.lastSpokenPhrase()])
      .toEqual(["Name, edit", "dialog closed", "1"]);
  });

  test("with only live text, a Tab is silent, and so is an Enter on a region that changes by itself", async () => {
    const { session } = await readingPage(logOf(CHANGING), announced(REGION));
    await session.press("Tab");
    await new Promise((done) => setTimeout(done, 80)); // the region's two changes fall after the Tab ended
    await session.press("Enter");
    expect(await session.spokenPhraseLog()).toEqual(["", ""]);
  });

  test.each(["Enter", "Escape", "type"] as const)("on a still page a status message that answers %s is kept", async (key) => {
    const still = { texts: ["3 results"], agesMs: [] };
    const { session } = await readingPage(logOf(still), announced("3 results"));
    await (key === "type" ? session.type("1") : session.press(key));
    expect(await session.spokenPhraseLog()).toEqual(["3 results"]);
  });

});

describe("what stays a key's answer on a page that speaks (A11-1122)", () => {
  test("a slow answer from the page does not turn a late answer to the earlier key into the page talking", async () => {
    let slow = false;
    const { addon, session } = await readingPage(async () => {
      if (!slow) return { texts: [], regions: [], changes: 0, dropped: 0 };
      await new Promise((done) => setTimeout(done, 200));
      // Two changes the page saw as it answered: both after this key was sent.
      return { texts: ["3 results"], regions: [{ texts: ["3 results"], agesMs: [150, 140] }], changes: 2, dropped: 0 };
    }, announced("3 results"));
    await session.press("Tab");
    await new Promise((done) => setTimeout(done, 250)); // so a change taken for 200 ms older than it is still falls after the Tab
    slow = true;
    addon.reply = () => answers(announced("3 results"));
    await session.press("Enter");
    expect(await session.lastSpokenPhrase()).toBe("3 results");
  });

  test("a status message is kept when its region changed once since the last key that could change the page", async () => {
    let ages: number[] = [];
    const { addon, session } = await readingPage(async () => ({ texts: ["3 results"], regions: [{ texts: ["3 results"], agesMs: ages }], changes: 3, dropped: 0 }),
      announced("3 results"));
    await session.press("Tab");
    await new Promise((done) => setTimeout(done, 80));
    ages = [30, 5_000]; // one since the Tab ended; the other was before it
    addon.reply = () => answers(announced("3 results"));
    await session.press("Enter");
    expect(await session.lastSpokenPhrase()).toBe("3 results");
  });

  test.each([["cannot be asked", async (): Promise<null> => null], ["fails", async (): Promise<never> => { throw new Error("socket closed"); }], ["has no log", null]] as const)(
    "where the page %s, nothing is taken from a key a live region can answer", async (_why, read) => {
      const { session } = await readingPage(read, announced(REGION));
      await session.press("Enter");
      await session.press("Tab"); // and a Tab goes by the cause alone
      expect(await session.spokenPhraseLog()).toEqual([REGION, ""]);
    });

  test("a focus announcement in the words of a live text is kept, and a typed 1 is not 'Price 113'", async () => {
    const tab = await readingPage(logOf(CHANGING), focused(REGION));
    await tab.session.press("Tab");
    const typed = await readingPage(logOf({ texts: ["Price 113"], agesMs: [30, 60] }), announced("1", "unknown"));
    await typed.session.type("1");
    expect([await tab.session.lastSpokenPhrase(), await typed.session.lastSpokenPhrase()]).toEqual([REGION, "1"]);
  });

  test("a typed text is judged as a whole: the field's message after its first character is no page talking by the last", async () => {
    // The field's own message changed twice just after the first character, as a field that validates does.
    let firstKeyAt = 0;
    const { addon, session } = await readingPage(async () => ({
      texts: ["too short"], regions: [{ texts: ["too short"], agesMs: [Date.now() - firstKeyAt - 1, Date.now() - firstKeyAt - 2] }], changes: 2, dropped: 0,
    }));
    addon.reply = () => {
      firstKeyAt ||= Date.now();
      return [...answers(announced("too short")).slice(0, -1), { ...settled, afterMs: 20 }];
    };
    await session.type("123");
    expect(await session.spokenPhraseLog()).toEqual(["too short", "too short", "too short"]);
  });

  test("after act() the phrase chosen is the answer however late, not the page's live text said first", async () => {
    const { addon, session } = await readingPage(logOf(CHANGING));
    addon.reply = (key) => key === "control" ? [gesture, scriptDone]
      : [gesture, scriptDone, nvdaEvent("gainFocus"), announced(REGION), { ...focused("menu, expanded"), t: 10_000 }, settled];
    await session.act();
    expect(await session.lastSpokenPhrase()).toBe("menu, expanded");
  });

});

describe("an Escape pressed again is one ask with the press before it (A11-1122)", () => {
  /** A Tab, then a log whose region changed at these times, counted from `t0` just before the keys that follow. */
  async function pressedTwice(changedAt: (t0: number) => number[], ...between: string[]) {
    let times: number[] = [];
    const { addon, session } = await readingPage(async () =>
      ({ texts: [REGION], regions: [{ texts: [REGION], agesMs: times.map((at) => Date.now() - at) }], changes: 9, dropped: 0 }), focused("Name, edit"));
    await session.press("Tab");
    await new Promise((done) => setTimeout(done, 80));
    times = changedAt(Date.now());
    addon.reply = () => answers();
    await session.press("Escape");
    for (const key of between) await session.press(key);
    await new Promise((done) => setTimeout(done, 80));
    addon.reply = () => answers(announced(REGION));
    await session.press("Escape");
    return { session, times };
  }

  test("a second Escape takes no live text where the region was changing before the first", async () => {
    const { session } = await pressedTwice((t0) => [t0 - 30, t0 - 60]);
    expect(await session.lastSpokenPhrase()).toBe("");
  });

  test("changes after the first press are not the page talking: they can be that press's answer", async () => {
    const { session } = await pressedTwice((t0) => [t0 + 30, t0 + 40]);
    expect(await session.lastSpokenPhrase()).toBe(REGION);
  });

  test.each(["h", "Enter"])("with %s between them the second Escape is judged by itself", async (key) => {
    const { session } = await pressedTwice((t0) => [t0 - 30, t0 - 60], key);
    expect(await session.lastSpokenPhrase()).toBe(REGION);
  });

  test("the key right after an Escape is not judged by the Escape's time", async () => {
    let times: number[] = [];
    const { addon, session } = await readingPage(async () =>
      ({ texts: [REGION], regions: [{ texts: [REGION], agesMs: times.map((at) => Date.now() - at) }], changes: 9, dropped: 0 }), focused("Name, edit"));
    await session.press("Tab");
    await new Promise((done) => setTimeout(done, 80));
    times = [Date.now() - 30, Date.now() - 60];
    addon.reply = () => answers();
    await session.press("Escape");
    addon.reply = () => answers(announced(REGION));
    await session.press("Enter");
    expect(await session.lastSpokenPhrase()).toBe(REGION);
  });

  test("another key pressed twice is judged each time by itself", async () => {
    let times: number[] = [];
    const { addon, session } = await readingPage(async () =>
      ({ texts: [REGION], regions: [{ texts: [REGION], agesMs: times.map((at) => Date.now() - at) }], changes: 9, dropped: 0 }), focused("Name, edit"));
    await session.press("Tab");
    await new Promise((done) => setTimeout(done, 80));
    times = [Date.now() - 30, Date.now() - 60];
    addon.reply = () => answers(announced(REGION));
    await session.press("Enter");
    await session.press("Enter");
    expect((await session.spokenPhraseLog()).slice(1)).toEqual(["", REGION]);
  });

  test("a new capture's first key is judged by itself", async () => {
    const { addon, session } = await readingPage(logOf({ texts: [REGION], agesMs: [] }), announced(REGION));
    await session.press("Escape");
    session.beginCapture({ liveText: logOf(CHANGING) as never });
    addon.reply = () => answers(announced(REGION));
    await session.press("Escape");
    expect(await session.lastSpokenPhrase()).toBe("");
  });
});

describe("which region and which cause make speech the page's own (A11-1122)", () => {
  test("a status message is kept when only another region changes by itself", async () => {
    const { session } = await readingPage(logOf(CHANGING, { texts: ["3 results"], agesMs: [] }), announced("3 results"));
    await session.press("Enter");
    expect(await session.lastSpokenPhrase()).toBe("3 results");
  });

  test("a Tab passes over a live text of unknown cause even where its region has been still", async () => {
    const { session } = await readingPage(logOf({ texts: [REGION], agesMs: [] }), announced(REGION, "unknown"), focused("Name, edit"));
    await session.press("Tab");
    expect(await session.lastSpokenPhrase()).toBe("Name, edit");
  });

  test("a focus announcement holds act() back although a live region has its words", async () => {
    const { addon, session } = await readingPage(logOf(CHANGING));
    addon.reply = (key) => key === "control" ? [gesture, scriptDone, { ...focused(REGION), afterMs: 1 }] : answers(focused("button"));
    await session.act();
    expect(session.record().steps.map((step) => step.preparation!.gaveUp)).toEqual([true]);
  });

});

describe("a silencing act() on a page that speaks (A11-1122)", () => {
  test("an act() on a page that never rests goes out within its bound, and a page's other speech still holds it back", async () => {
    const { addon, session } = await readingPage(logOf(CHANGING));
    addon.reply = (key) => key === "control" ? [gesture, scriptDone, { ...announced(REGION, "unknown"), afterMs: 1 }] : answers(focused("button, pressed"));
    await session.act();
    addon.reply = (key) => key === "control" ? [gesture, scriptDone, { ...announced("Loading page", "unknown"), afterMs: 1 }] : answers(focused("button"));
    await session.act();
    const [first, second] = session.record().steps.map((step) => step.preparation!);
    expect([first!.gaveUp, first!.rounds]).toEqual([false, 1]);
    expect([second!.gaveUp, second!.rounds > 1]).toEqual([true, true]);
  });
});

// Before NVDA+Tab, where the page and NVDA have the focus (A11-1124).
const BOX = { left: -200, top: 40, width: 90, height: 20 };
const offPage = { box: BOX, offscreen: true, ratio: 1, scrolled: [] };
const focusNear = (offscreen: boolean) =>
  nearAnswer(undefined, "next", { states: offscreen ? ["OFFSCREEN"] : [], rect: { ...BOX, left: offscreen ? BOX.left : 140 } });

/** A page that is still for the waits of A11-1091, with a focused link off screen; `nvda` says whether NVDA has it off too. */
async function placing(mode: "off" | "record" | undefined, nvda: () => boolean = () => true) {
  const addon = new FakeAddon();
  const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds: BOUNDS, catchUpBounds: CATCH_UP,
    focusPlaceBounds: { laterMs: [30, 60] } });
  await session.start();
  addon.near = () => focusNear(nvda());
  const focused: number[] = [];
  const page: PageChanges = {
    ask: async () => still, ignore: async () => undefined, close: () => undefined,
    focused: async () => { focused.push(addon.keys.length); return offPage; },
  };
  session.beginCapture({ page, catchUp: false, ...(mode ? { focusPlace: mode } : {}) });
  return { addon, session, focused, page };
}

const stepOf = (session: OwnSession) => session.record().steps.at(-1)!;

describe("before NVDA+Tab, where the focus is (A11-1124)", () => {
  test.each([undefined, "off" as const])("with the field %s, neither the page nor NVDA is asked and nothing is recorded", async (mode) => {
    const { addon, session, focused } = await placing(mode);
    await session.press("Tab");
    await session.perform(session.keyboardCommands.reportCurrentFocus!);
    expect([focused.length, addon.nearAsked]).toEqual([0, 0]);
    expect(stepOf(session)).not.toHaveProperty("focusPlace");
    expect(session.record()).not.toHaveProperty("focusPlace");
  });

  test('with "record", only NVDA+Tab asks: no other key, no Enter, no typing', async () => {
    const { addon, session, focused } = await placing("record");
    await session.press("Tab");
    await session.press("Shift+Tab");
    await session.next();
    await session.act();
    await session.type("a");
    await session.perform(session.keyboardCommands.reportTitle!);
    expect([focused.length, addon.nearAsked]).toEqual([0, 0]);
    await session.perform(session.keyboardCommands.reportCurrentFocus!);
    expect(focused[0]).toBe(addon.keys.length - 1); // asked before the key
    expect(session.record().focusPlace).toMatchObject({ mode: "record", asked: 1 });
  });

  test.each(["Tab", "Shift+Tab"])("times are counted from the last %s", async (key) => {
    const { session } = await placing("record");
    await session.press("NVDA+Tab");
    expect(stepOf(session).focusPlace!.first.pageAtMs).toBeNull();
    await session.press(key);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await session.press("NVDA+Tab");
    expect(stepOf(session).focusPlace!.first.pageAtMs).toBeGreaterThanOrEqual(30);
  });

  test('"record" presses at once and asks again after the key', async () => {
    const { session, focused } = await placing("record", () => false);
    await session.press("Tab");
    const tabbedAt = stepOf(session).sentAtEpochMs;
    await session.press("NVDA+Tab");
    const step = stepOf(session);
    // Asked before the key, so no part of the step's own times.
    expect(step.focusPlace!.first.pageAtMs).toBeLessThanOrEqual(step.sentAtEpochMs - tabbedAt);
    expect(step.focusPlace!.first.nvda!.offscreen).toBe(false);
    expect(step.focusPlace!.later).toHaveLength(2);
    // At the session's own bounds (30 and 60 ms here), not the default 250 ms and 1 s.
    expect(step.focusPlace!.later![1]!.pageAtMs! - step.focusPlace!.first.pageAtMs!).toBeLessThan(500);
    expect(focused).toEqual([1, 2, 2]);
  });

});

describe("a focus place nobody can give, and the watch it needs (A11-1124)", () => {
  test("an unanswered near with a frozen NVDA is still a fault", async () => {
    const { addon, session } = await placing("record");
    addon.near = () => null;
    addon.answersPings = false;
    expect(await codeOf(session.press("NVDA+Tab"))).toBe(FAULT.OWN_NVDA_FROZEN);
  });

  test("an unanswered near with NVDA answering presses the key and is counted", async () => {
    const { addon, session } = await placing("record");
    addon.near = () => null;
    await session.press("NVDA+Tab");
    expect(stepOf(session).focusPlace).toMatchObject({ first: { notComparable: "nvda unanswered" } });
    expect(addon.keys).toHaveLength(1);
  });

  test("with no page watch nothing is asked, and a later capture's Tab times start again", async () => {
    const { addon, session, page } = await placing("record");
    await session.press("Tab");
    session.beginCapture({ page, catchUp: false, focusPlace: "record" });
    await session.press("NVDA+Tab");
    expect(stepOf(session).focusPlace!.first.pageAtMs).toBeNull();
    session.beginCapture({ page: null, focusPlace: "record" });
    const asked = addon.nearAsked;
    await session.press("NVDA+Tab");
    expect(addon.nearAsked).toBe(asked);
    expect(session.record()).not.toHaveProperty("focusPlace");
  });

  test("a capture that asked for no waits for changes still has its focus place", async () => {
    const { session } = await placing("record");
    await session.next();
    expect(session.record()).not.toHaveProperty("catchUp");
    expect(session.record()).toHaveProperty("focusPlace");
  });
});

test("what a start is asked goes to the NVDA it makes, beside the session's own options (A11-1258)", async () => {
  const asked: unknown[] = [];
  const session = ownNvdaSession(OPTIONS, { start: async (options) => { asked.push(options); throw new Error("no NVDA here"); } });
  await expect(session.start({ treeRecording: true })).rejects.toThrow("no NVDA here");
  expect(asked).toEqual([{ ...OPTIONS, treeRecording: true }]);
});
