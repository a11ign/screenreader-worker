/**
 * THE CALL-ORDER TEST OF THE SEAM — A11-814, ported from `nvda-speech-stream`'s `measure/architecture/boundary.test.ts`.
 *
 * Six scenarios run twice, straight on a fake guidepup and through the adapter, and must make the same calls, with the
 * same arguments, in the same order, and read back the same phrase log. Three faulty adapters must fail that comparison,
 * so a comparison that stopped seeing anything is caught. No NVDA runs here: it proves the calls, not what NVDA says.
 */
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";

import { guidepupSession, type GuidepupNvda } from "./guidepup-session.ts";
import type { ScreenReaderSession } from "./screen-reader-session.ts";

type Call = { method: string; args: unknown[] };

const loaded = rs.hoisted(() => ({ calls: [] as string[] }));

rs.mock("@guidepup/guidepup", () => ({
  nvda: {
    keyboardCommands: { readLine: { id: "readLine" } },
    press: async (key: string) => { loaded.calls.push(`press ${key}`); },
  },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));

const moveToNextHeading = { id: "moveToNextHeading" };
const moveToNextLink = { id: "moveToNextLink" };
const INITIAL = { capture: "initial" };

/** A guidepup stand-in: it records every call and, like guidepup, logs one phrase per action, an empty one for a silent step. */
function fakeGuidepup() {
  const calls: Call[] = [];
  const said = { next: "" };
  let log: string[] = [];
  const record = <T>(method: string, args: unknown[], result: T): Promise<T> => {
    calls.push({ method, args });
    return Promise.resolve(result);
  };
  const spoken = (method: string, args: unknown[]): Promise<void> => {
    log.push(said.next);
    return record(method, args, undefined);
  };
  const nvda: GuidepupNvda = {
    keyboardCommands: { moveToNextHeading, moveToNextLink },
    start: (...args) => record("start", args, undefined),
    stop: (...args) => record("stop", args, undefined),
    press: (...args) => spoken("press", args),
    perform: (...args) => spoken("perform", args),
    type: (...args) => spoken("type", args),
    act: (...args) => spoken("act", args),
    next: (...args) => spoken("next", args),
    itemText: () => record("itemText", [], "an item"),
    lastSpokenPhrase: () => record("lastSpokenPhrase", [], log.at(-1) ?? ""),
    spokenPhraseLog: () => record("spokenPhraseLog", [], [...log]),
    clearSpokenPhraseLog: () => { log = []; return record("clearSpokenPhraseLog", [], undefined); },
    clearItemTextLog: () => record("clearItemTextLog", [], undefined),
    getSettings: () => { calls.push({ method: "getSettings", args: [] }); return { speech: {} }; },
  };
  return { nvda, calls, said };
}

/** One step of a scenario: what the screen reader will say to it, and what the worker does. */
type Step = [says: string, run: (reader: ScreenReaderSession) => unknown];

const start: Step = ["", (r) => r.start()];
const restart: Step = ["", (r) => r.start(INITIAL)];
const stop: Step = ["", (r) => r.stop()];
const clear: Step[] = [["", (r) => r.clearSpokenPhraseLog()], ["", (r) => r.clearItemTextLog()]];
const readLog: Step = ["", (r) => r.spokenPhraseLog()];
const readLast: Step = ["", (r) => r.lastSpokenPhrase()];
const press = (key: string, says: string): Step => [says, (r) => r.press(key)];
const command = (name: "moveToNextHeading" | "moveToNextLink", says: string): Step =>
  [says, (r) => r.perform(r.keyboardCommands[name]!)];
const typed = (text: string, says: string): Step => [says, (r) => r.type(text)];
const activate = (says: string): Step => [says, (r) => r.act()];

const READ_THROUGH: Step[] = [
  start, ...clear, readLog,
  press("ArrowDown", "heading level 1, Welcome"), readLog,
  press("ArrowDown", "Some text"), readLog,
  press("ArrowDown", "link, Contact"), readLog,
  readLast,
];
const SILENT_STEP: Step[] = [
  start,
  press("ArrowDown", "Some text"), readLog,
  press("ArrowDown", ""), readLog,
  press("ArrowDown", "More text"), readLog,
];
const RESTART: Step[] = [
  restart, press("ArrowDown", "first page"), readLog, stop,
  restart, ...clear, readLog, press("ArrowDown", "second page"), readLog,
];

const SCENARIOS: Record<string, Step[]> = {
  "read-through: ArrowDown steps, each followed by a read of the log": READ_THROUGH,
  "letter sweep: next heading, then next link, to the end": [
    start,
    command("moveToNextHeading", "heading level 2, News"),
    command("moveToNextHeading", "heading level 2, Sport"),
    command("moveToNextLink", "link, Home"),
    readLog,
  ],
  "Tab: one utterance per stop, last phrase read": [
    start,
    press("Tab", "navigation landmark, link, Skip to content"), readLast,
    press("Tab", "main landmark, button, Search"), readLast,
    readLog,
  ],
  "typing: clear the field, type, activate, read": [
    start,
    press("Control+a", "selected"), press("Delete", "blank"),
    typed("hello world", "h e l l o"), activate("Search, button"),
    readLog,
  ],
  "silent step: guidepup logs an EMPTY phrase, and the worker's length comparison counts it": SILENT_STEP,
  "restart: stop, start, reset between captures": RESTART,
};

/** What a scenario did to guidepup, and what it read back, through `adapt` (the identity is the worker before the seam). */
async function run(steps: Step[], adapt: (nvda: GuidepupNvda) => ScreenReaderSession) {
  const { nvda, calls, said } = fakeGuidepup();
  const reader = adapt(nvda);
  const reads: unknown[] = [];
  for (const [says, act] of steps) {
    said.next = says;
    const result = await act(reader);
    if (result !== undefined) reads.push(result);
  }
  return { calls, reads };
}

const direct = (nvda: GuidepupNvda) => nvda as ScreenReaderSession;

async function assertSameAsDirect(steps: Step[], adapt: (nvda: GuidepupNvda) => ScreenReaderSession) {
  const before = await run(steps, direct);
  const through = await run(steps, adapt);
  assert.ok(before.calls.length > 0);
  assert.deepStrictEqual(through.calls, before.calls, "calls");
  assert.deepStrictEqual(through.reads, before.reads, "phrase reads");
}

for (const [name, steps] of Object.entries(SCENARIOS)) {
  test(`the guidepup adapter makes the worker's calls — ${name}`, async () => {
    await assertSameAsDirect(steps, guidepupSession);
  });
}

test("a silent step's empty phrase is in the log the adapter returns", async () => {
  const { reads } = await run(SILENT_STEP, guidepupSession);
  assert.deepEqual(reads, [["Some text"], ["Some text", ""], ["Some text", "", "More text"]]);
});

test("a faulty adapter that drops empty phrases fails on the phrase reads", async () => {
  const dropping = (nvda: GuidepupNvda): ScreenReaderSession => ({
    ...guidepupSession(nvda),
    spokenPhraseLog: async () => (await nvda.spokenPhraseLog()).filter(Boolean),
  });
  await assert.rejects(assertSameAsDirect(SILENT_STEP, dropping), /phrase reads/);
});

test("a faulty adapter that reads the log after every step fails on the calls", async () => {
  const readingAfter = (nvda: GuidepupNvda): ScreenReaderSession => ({
    ...guidepupSession(nvda),
    press: async (key) => { await nvda.press(key); await nvda.spokenPhraseLog(); },
  });
  await assert.rejects(assertSameAsDirect(READ_THROUGH, readingAfter), /calls/);
});

test("a faulty adapter that clears the two logs in the other order fails on the calls", async () => {
  const backwards = (nvda: GuidepupNvda): ScreenReaderSession => ({
    ...guidepupSession(nvda),
    clearSpokenPhraseLog: () => nvda.clearItemTextLog(),
    clearItemTextLog: () => nvda.clearSpokenPhraseLog(),
  });
  await assert.rejects(assertSameAsDirect(RESTART, backwards), /calls/);
});

test("all 13 operations reach guidepup once each, with the arguments as given", async () => {
  const options = { captureOptions: { initialTimeout: 1_000 } };
  const { nvda, calls } = fakeGuidepup();
  const session = guidepupSession(nvda);
  await session.start(options);
  await session.stop(options);
  await session.press("Tab", options);
  await session.perform(moveToNextLink, options);
  await session.type("text", options);
  await session.act(options);
  await session.next(options);
  assert.equal(await session.itemText(), "an item");
  await session.lastSpokenPhrase();
  await session.spokenPhraseLog();
  await session.clearSpokenPhraseLog();
  await session.clearItemTextLog();
  assert.deepEqual(session.getSettings(), { speech: {} });
  assert.deepStrictEqual(calls.map((c) => [c.method, ...c.args]), [
    ["start", options], ["stop", options], ["press", "Tab", options], ["perform", moveToNextLink, options],
    ["type", "text", options], ["act", options], ["next", options], ["itemText"], ["lastSpokenPhrase"],
    ["spokenPhraseLog"], ["clearSpokenPhraseLog"], ["clearItemTextLog"], ["getSettings"],
  ]);
  assert.equal(session.keyboardCommands, nvda.keyboardCommands);
});

test("a guidepup with no getSettings has no settings to report", () => {
  const { nvda } = fakeGuidepup();
  delete nvda.getSettings;
  assert.equal(guidepupSession(nvda).getSettings(), null);
});

test("the worker's exported `nvda` is the session over guidepup's object, not the object itself", async () => {
  const setup = await import("./capture-setup.ts");
  await setup.ensureGuidepup();
  const guidepup = await import("@guidepup/guidepup");
  assert.notEqual(setup.nvda as unknown, guidepup.nvda);
  await setup.nvda.press("Tab");
  assert.deepEqual(loaded.calls, ["press Tab"]);
});

/** The async operations, each with the arguments the worker would give it. */
const ASYNC_OPERATIONS: Record<string, (reader: ScreenReaderSession) => Promise<unknown>> = {
  start: (r) => r.start(),
  stop: (r) => r.stop(),
  press: (r) => r.press("Tab"),
  perform: (r) => r.perform(moveToNextLink),
  type: (r) => r.type("text"),
  act: (r) => r.act(),
  next: (r) => r.next(),
  itemText: (r) => r.itemText(),
  lastSpokenPhrase: (r) => r.lastSpokenPhrase(),
  spokenPhraseLog: (r) => r.spokenPhraseLog(),
  clearSpokenPhraseLog: (r) => r.clearSpokenPhraseLog(),
  clearItemTextLog: (r) => r.clearItemTextLog(),
};

/** Like guidepup's class: every method needs its `this`, and each call stays pending until the test settles it. */
class PendingGuidepup {
  #settle: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
  constructor() {
    for (const name of Object.keys(ASYNC_OPERATIONS)) {
      Object.defineProperty(this, name, { value: function (this: PendingGuidepup) { return this.#pending(); } });
    }
  }
  #pending() {
    return new Promise((resolve, reject) => { this.#settle = { resolve, reject }; });
  }
  settle() {
    assert.ok(this.#settle, "the call never reached guidepup");
    return this.#settle;
  }
}

for (const [name, call] of Object.entries(ASYNC_OPERATIONS)) {
  test(`\`${name}\` keeps guidepup's \`this\`, ends only when guidepup's call ends, and passes its failure on`, async () => {
    const backend = new PendingGuidepup();
    const session = guidepupSession(backend as unknown as GuidepupNvda);
    let ended = false;
    const slow = call(session).then(() => { ended = true; });
    await new Promise((done) => setImmediate(done));
    assert.equal(ended, false, "resolved while guidepup's call was still running");
    backend.settle().resolve("done");
    await slow;

    const failing = call(session);
    backend.settle().reject(new Error("NVDA not running"));
    await assert.rejects(failing, /NVDA not running/);
  });
}
