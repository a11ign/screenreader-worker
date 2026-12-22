// OUR NVDA behind `ScreenReaderSession` (A11-814, step 6): when a step ends, what is logged, and how a fault is named.
// The add-on is a fake: these prove the worker's half of protocol 2, not what NVDA says.
import { describe, expect, test } from "@rstest/core";
import { faultCode, FAULT } from "../capture-faults.ts";
import { buffer, FakeAddon, gesture, nvdaEvent, says, scriptDone, settled, sound, speech } from "./fake-addon.ts";
import { ownNvdaSession, type OwnSession, type StepBounds } from "./session.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const BOUNDS: Partial<StepBounds> = { gestureMs: 200, scriptMs: 200, tabMs: 120, activationMs: 120, fieldMs: 60, pageMs: 200, pingMs: 60 };

async function started(reply?: FakeAddon["reply"]) {
  const addon = new FakeAddon();
  if (reply) addon.reply = reply;
  const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds: BOUNDS });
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
    addon.reply = () => [gesture, sound("focusMode.wav"), scriptDone, settled];
    await session.press("h");
    addon.reply = () => [gesture, scriptDone, { ...speech(['a'], "event"), afterMs: 20 }, { ...nvdaEvent("typedCharacter"), afterMs: 20 }, { ...settled, afterMs: 20 }];
    await session.type("a");
    addon.reply = () => [gesture, sound("browseMode.wav"), scriptDone, settled];
    await session.press("Escape");
    addon.reply = () => says(['link']);
    await session.press("k");
    expect(session.record().steps.map((step) => [step.key, step.kind])).toEqual([["h", "script"], ["typed", "field"], ["escape", "field"], ["k", "script"]]);
    expect(await session.spokenPhraseLog()).toEqual(["", "a", "", "link"]);
  });

  test("a new document is in browse mode, though NVDA plays no sound for it", async () => {
    const { addon, session } = await started(() => [gesture, sound("focusMode.wav"), scriptDone, buffer("ready", 1), settled]);
    await session.press("h");
    addon.reply = () => [gesture, buffer("ready", 2), scriptDone, settled];
    await session.press("k");
    addon.reply = () => says();
    await session.press("ArrowDown");
    expect(session.record().steps.at(-1)).toMatchObject({ kind: "script" });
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

  test("a mode sound that arrived after the last step counts for the next key", async () => {
    const { addon, session } = await started(() => [gesture, scriptDone, { ...sound("focusMode.wav"), afterMs: 10 }]);
    await session.press("h");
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
