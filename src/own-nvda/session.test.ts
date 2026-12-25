// OUR NVDA behind `ScreenReaderSession` (A11-814, step 6): when a step ends, what is logged, and how a fault is named.
// The add-on is a fake: these prove the worker's half of protocol 2, not what NVDA says.
import { describe, expect, test } from "@rstest/core";
import { faultCode, FAULT } from "../capture-faults.ts";
import { buffer, FakeAddon, gesture, nvdaEvent, says, scriptDone, settled, sound, speech } from "./fake-addon.ts";
import { ownNvdaSession, type OwnSession, type StepBounds } from "./session.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const BOUNDS: Partial<StepBounds> = { gestureMs: 200, scriptMs: 200, tabMs: 120, activationMs: 120, fieldMs: 60, pageMs: 200, pingMs: 60,
  modeQuietMs: 40, modeSettleMs: 200, modeDocumentMs: 150 };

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
    const { addon, session } = await started((key) => (key === "h"
      ? [...says(['a heading']), { ...speech(['late alert'], "event"), afterMs: 20 }]
      : says(['next'])));
    await session.press("h");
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

  test("waits for a document where there is none yet, and says `null` when none turns up", async () => {
    const { addon, session } = await started(() => [gesture, { ...scriptDone, mode: null }, { ...buffer("ready"), mode: "browse", afterMs: 90 }]);
    await session.press("h");
    expect(await session.readingMode!.current()).toBe("browse");
    addon.reply = () => [gesture, { ...scriptDone, mode: null }];
    await session.press("h");
    const before = Date.now();
    expect(await session.readingMode!.current()).toBeNull();
    expect(Date.now() - before).toBeGreaterThanOrEqual(140);
  });

  test("an add-on that sends no mode fails as an old build", async () => {
    const { addon, session } = await started();
    addon.sendsMode = false;
    expect(await codeOf(session.press("h"))).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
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
