/**
 * A11-913: NO QUICK-NAVIGATION KEY WHILE THE PAGE IS STILL REACTING TO THE LAST ONE. The real `guardedSweepIo`,
 * `sweepInDirection` and `landOnControl` over a fake page that focuses its search field a frame after it is scrolled to
 * the top. The fake's plain read answers before the page reacts, and the reaction has happened by the time the next key
 * arrives; only the settled read sees it first.
 */
import { strict as assert } from "node:assert";
import test from "node:test";
import { rs } from "@rstest/core";

import type { BrowseModeIo, FocusDescriptor } from "./browse-mode-guard.ts";
import { guardedSweepIo, KEY_NOT_PRESSED, landOnControl, recordLandingsNotMade, sweepInDirection } from "./capture-probes.ts";
import type { ReadSettledFocus } from "./settled-focus.ts";

const keys = rs.hoisted(() => ({ performed: [] as string[], press: () => {} }));
rs.mock("./capture-setup.ts", () => ({
  nvda: {
    keyboardCommands: {}, perform: async (command: string) => { keys.performed.push(command); keys.press(); },
    spokenPhraseLog: async () => [],
  },
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => undefined,
}));

const body: FocusDescriptor = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };
const searchField: FocusDescriptor = { ...body, tag: "input", type: "text" };

/** `stuck`: the blur does not take focus out of the field. */
function fakePage({ stuck = false }: { stuck?: boolean } = {}) {
  const state = { focus: body, scroll: "0,900", reaction: false, waits: 0, typed: 0 };
  const react = () => { if (state.reaction) { state.focus = searchField; state.reaction = false; } };
  const io: BrowseModeIo & { readSettled: ReadSettledFocus } = {
    readFocus: async () => state.focus,
    readSettled: async (previous, always) => {
      let waitedMs = 0;
      if (always || previous !== state.scroll) {
        state.waits += 1;
        waitedMs = 100 * state.waits;
        react();
      }
      return { scroll: state.scroll, focus: state.focus, waitedMs };
    },
    blur: async () => { if (!stuck) state.focus = body; },
    escape: async () => undefined,
  };
  /** A quick-navigation key: typed when a field has focus, else it moves; reaching the top makes the page react. */
  const press = (scroll: string) => {
    react();
    if (state.focus === searchField) state.typed += 1;
    if (scroll === "0,0" && state.scroll !== "0,0") state.reaction = true;
    state.scroll = scroll;
  };
  return { state, io, press };
}

const marks: Array<[string, Record<string, unknown>]> = [];
const diag = { mark: (name: string, fields: Record<string, unknown>) => { marks.push([name, fields]); } } as never;
const ctx = () => ({
  label: "heading", out: [] as string[], seenKeys: new Set<string>(), deadline: Infinity, diag: {},
  trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 },
}) as Parameters<typeof sweepInDirection>[1];

async function sweep(scrolls: string[]) {
  const page = fakePage();
  const guarded = await guardedSweepIo("sweep:heading", diag, page.io);
  const log: string[] = [];
  let next = 0;
  const result = await sweepInDirection({ key: "H" }, ctx(), {
    ...guarded,
    perform: async () => {
      const scroll = scrolls[next++];
      if (scroll) page.press(scroll);
      log.push(scroll ? `Heading number ${next}, heading, level 2` : "no previous heading");
    },
    spokenPhraseLog: async () => [...log],
    liveTexts: async () => [],
  });
  return { result, settleWaits: guarded.settleWaits!(), ...page.state };
}

test("a sweep that scrolls to the top types nothing into the field the page then focuses, and carries on", async () => {
  const run = await sweep(["0,400", "0,0", "0,0"]);
  assert.equal(run.typed, 0);
  assert.equal(run.result.stop, "exhausted");
  assert.equal(run.result.steps, 3);
});

test("a key that did not move the page costs no wait", async () => {
  const run = await sweep(["0,900", "0,900", "0,900"]);
  assert.equal(run.waits, 1, "only the first key, which has no earlier position to compare with");
});

test("the quick-navigation key that lands on a control waits for the page too, and is pressed once focus is clear", async () => {
  const page = fakePage();
  page.state.reaction = true; // the anchor has just scrolled to the top
  keys.performed.length = 0;
  keys.press = () => page.press("0,200");
  await landOnControl({ to: "nextEditField", label: "typing", interaction: {}, diag, io: page.io });
  assert.equal(page.state.typed, 0, "the field was left before the key");
  assert.deepEqual(keys.performed, ["nextEditField"]);
});

test("when focus stays in the field the landing key is not pressed, and the mark says why", async () => {
  const page = fakePage({ stuck: true });
  page.state.reaction = true;
  keys.performed.length = 0;
  keys.press = () => page.press("0,200");
  marks.length = 0;
  const landed = await landOnControl({ to: "nextEditField", label: "typing", interaction: {}, diag, io: page.io });
  assert.equal(landed, KEY_NOT_PRESSED);
  assert.deepEqual(keys.performed, []);
  assert.deepEqual(marks.at(-1), ["typingLanding", { landed: null, why: "focus stayed in a field, so the quick-navigation key was not pressed" }]);
});

test("a probe whose control was never reached is recorded as not asked, not as a page with nothing to say", () => {
  const why = "focus stayed in a field, so the probe pressed no key to reach its control";
  const observed: Parameters<typeof recordLandingsNotMade>[0] = { typedFeedback: { asked: true }, arrowNavigation: { asked: true } };
  recordLandingsNotMade(observed, [{ event: "typedFeedback", skipped: why }, { event: "arrowNavigation" }]);
  assert.deepEqual(observed, { typedFeedback: { asked: false, why }, arrowNavigation: { asked: true } });
});

test("a probe that stopped on the deadline or threw is recorded as not asked, by its last mark (A11-913)", () => {
  const asked = () => ({ asked: true });
  const observed: Parameters<typeof recordLandingsNotMade>[0] = {
    dialogEscape: asked(), arrowNavigation: asked(), focusReveal: asked(), routeChange: asked(), typedFeedback: asked(), focusOrder: asked(),
  };
  recordLandingsNotMade(observed, [
    { event: "dialogEscape", skipped: "deadline" },
    { event: "arrowNavigation", error: "arrowNav timed out" },
    { event: "focusReveal", skipped: "deadline" },
    { event: "routeChange", activating: "About, link" } as { event: string },
    { event: "routeChange", error: "socket closed" },
    { event: "typedFeedback", error: "an earlier attempt's" }, { event: "typedFeedback" },
    { event: "focusOrder", error: "the walk records its own stop" },
  ]);
  const late = { asked: false, why: "the capture ran out of time before the probe could ask the page" };
  // A11-1122: a probe that threw carries `failed`, which tells a consumer it was our error.
  const threw = (channel: string, message: string) => ({ asked: false, why: `the probe threw before it could answer: ${message}`,
    failed: { step: `the ${channel} probe`, message } });
  assert.deepEqual(observed, {
    dialogEscape: late, arrowNavigation: threw("arrowNavigation", "arrowNav timed out"), focusReveal: late, routeChange: threw("routeChange", "socket closed"),
    typedFeedback: asked(), focusOrder: asked(),
  });
});

test("what a sweep's reads waited for the page is counted: how many, in all, and the longest (A11-913)", async () => {
  const run = await sweep(["0,400", "0,0"]);
  const { waits } = run;
  assert.ok(waits > 1, "the sweep's reads waited");
  assert.deepEqual(run.settleWaits, { waits, totalMs: 100 * (waits * (waits + 1)) / 2, maxMs: 100 * waits });
});
