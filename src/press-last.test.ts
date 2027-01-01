/**
 * PRESS LAST (A11-808): every sweep and the Tab walk read the page as it loaded, and the presses come after them.
 *
 * `navigateByStructureThenAudit` runs as in production, over a fake NVDA and a fake page with a menu. Only the screen
 * reader and the browser reads are stubbed, so what a list or the Tab walk holds is what the real order of presses left.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rs } from "@rstest/core";

// eslint-disable-next-line max-lines-per-function -- one fake page and screen reader, which `rs.hoisted` needs in one closure
const world = rs.hoisted(() => {
  type Element = { type: "heading" | "link" | "formField" | "list"; say: () => string; act?: () => void };
  const URL = "http://page.example/";
  const state = {
    menu: "at-once" as "at-once" | "late" | "never-closes" | "none",
    open: false, submitted: false, leavesSite: false, url: URL,
    caret: -1, focus: -1, acts: 0, keys: [] as string[], navigations: 0, navigationFails: false,
    log: [] as string[], opensAfterTheRead: false,
    /** A11-1117: NVDA's mode, and the mode sounds it played. */
    focusMode: false, heard: [] as ("browse" | "focus")[],
    /** A submit button after the menu, or none. */
    submit: false,
    /** NVDA answers no form-field key once `mute` is set; `goesMute` asks the test to set it after the readings. */
    goesMute: false, mute: false, focusRestores: 0,
    /** Tab past the last stop puts the keyboard in the browser's toolbar, where NVDA's keys then go. A load gives it back unless `loadLeavesKeyboard`. */
    toolbarAtEnd: false, inToolbar: false, loadLeavesKeyboard: false, frontGivesKeyboard: false as boolean | "after-load",
    loadLandsElsewhere: false,
    /** A loaded page holds nothing, and stays so until a load after `emptyLoads` of them. */
    emptyLoads: 0, empty: false,
    /** NVDA+F5 presses. */
    refreshes: 0,
    /** A11-969: what the page answers, in turn, when asked how long ago it scrolled; past the end, never. */
    sinceScroll: [] as number[], scrollsAsked: 0,
    /** A11-1071: a CDP read that stalls a Tab press, before NVDA is asked (the scroll wait) or before the retry's Tab (the refocus). */
    onScrollSettle: undefined as (() => Promise<void>) | undefined,
    onRefocus: undefined as (() => Promise<void>) | undefined,
    onBringToFront: undefined as (() => Promise<void>) | undefined,
    refocuses: 0,
    /** A11-1046: what the page watch answers, and how often it was asked. */
    asLoaded: false, watchFails: false, asked: 0,
    tabbableAhead: 0,
    /** A11-1151: what a load throws from the moment a test sets it. */
    loadThrows: undefined as Error | undefined,
  };
  const elements = (): Element[] => state.empty ? [] : [
    { type: "heading", say: () => "Title, heading, level 1" },
    ...(state.menu === "none" ? [] : [{
      type: "formField" as const, say: () => `Menu, button, ${state.open ? "expanded" : "collapsed"}`,
      act: () => {
        if (state.menu === "late") { state.opensAfterTheRead = true; return; }
        state.open = state.menu === "never-closes" ? true : !state.open;
      },
    }]),
    ...(state.open ? [
      { type: "link" as const, say: () => "Menu item, link" },
      // Swept AFTER the form fields, so this is what a press in the sweep left for the sweeps after it.
      { type: "list" as const, say: () => "list, with 1 items, of the Menu item" },
    ] : []),
    ...(state.submit ? [{
      type: "formField" as const, say: () => "Search, button",
      act: () => { state.submitted = true; if (state.leavesSite) state.url = "http://elsewhere.example/"; },
    }] : []),
    ...(state.submitted ? [{ type: "formField" as const, say: () => "Name, edit, invalid entry" }] : []),
    { type: "link", say: () => "Home, link" },
  ];
  const tabbable = () => elements().filter((e) => e.type === "link" || e.type === "formField");
  const say = (phrase: string) => { state.log.push(phrase); };

  const move = (command: string) => {
    const [direction, type] = command.split(":");
    const list = elements();
    const from = Math.min(state.caret, list.length);
    const at = direction === "next"
      ? list.findIndex((e, i) => i > from && e.type === type)
      : list.map((e, i) => i < from && e.type === type).lastIndexOf(true);
    if (at < 0) { say(`no ${direction} ${type}`); return; }
    state.caret = at;
    say(list[at]!.say());
  };

  const quickNav = (type: string) => ({ [`moveToNext${type}`]: `next:${type}`, [`moveToPrevious${type}`]: `previous:${type}` });
  const nvda = {
    keyboardCommands: {
      ...quickNav("Heading"), ...quickNav("Landmark"), ...quickNav("Link"), ...quickNav("Graphic"), ...quickNav("List"), ...quickNav("Frame"),
      moveToNextFormField: "next:formField", moveToPreviousFormField: "previous:formField",
      reportCurrentFocus: "focus", moveToContainingBrowseModeDocument: "leave",
      refreshBrowseDocument: "refresh", toggleBetweenBrowseAndFocusMode: "toggle",
    } as Record<string, string>,
    perform: async (command: string) => {
      if (command === "refresh") state.refreshes += 1;
      // NVDA+Space is NVDA's own, wherever the keyboard is.
      if (command === "toggle") { state.focusMode = !state.focusMode; state.heard.push(state.focusMode ? "focus" : "browse"); return; }
      if (state.inToolbar) return;
      if (command === "refresh") return;
      if (command === "focus") {
        const focused = state.keys.at(-1) === "Tab" ? tabbable()[state.focus] : elements()[state.caret];
        say(`${focused?.say() ?? "document"}, focused`);
        // A menu that opens late: after the read that asked whether it had.
        if (state.opensAfterTheRead) state.open = true;
        return;
      }
      if (state.mute && command.endsWith(":formField")) return;
      if (command !== "leave") move(command.replace(/:(Heading|Landmark|Link|Graphic|List|Frame)$/, (m) => m.toLowerCase()));
    },
    act: async () => {
      state.acts += 1;
      const element = elements()[state.caret];
      element?.act?.();
      say("document");
    },
    press: async (key: string) => {
      state.keys.push(key);
      if (key === "Control+End") state.caret = elements().length;
      if (key === "Control+Home") state.caret = -1;
      if (key === "Tab") {
        const ring = tabbable();
        if (state.toolbarAtEnd && state.focus === ring.length - 1) {
          state.inToolbar = true;
          say("Search tabs, button");
          return;
        }
        state.focus = (state.focus + 1) % ring.length;
        say(`${ring[state.focus]!.say()}, focused`);
      }
    },
    type: async () => undefined,
    spokenPhraseLog: async () => [...state.log],
    lastSpokenPhrase: async () => state.log.at(-1) ?? "",
  };

  const reset = (over: Partial<typeof state>) => {
    Object.assign(state, {
      menu: "at-once", open: false, submitted: false, leavesSite: false, url: URL, caret: -1, focus: -1, acts: 0, keys: [],
      navigations: 0, navigationFails: false, log: [], opensAfterTheRead: false, submit: false, goesMute: false, mute: false, focusRestores: 0, toolbarAtEnd: false, inToolbar: false, loadLeavesKeyboard: false,
      frontGivesKeyboard: false, loadLandsElsewhere: false, emptyLoads: 0, empty: false, refreshes: 0, sinceScroll: [], scrollsAsked: 0, onScrollSettle: undefined, onRefocus: undefined, onBringToFront: undefined, refocuses: 0, tabbableAhead: 0, asLoaded: false, watchFails: false, asked: 0, focusMode: false, heard: [], loadThrows: undefined, ...over,
    });
  };
  const load = async () => {
    if (state.loadThrows) throw state.loadThrows;
    if (state.navigationFails) throw new Error("navigation timed out");
    state.navigations += 1;
    state.empty = state.navigations <= state.emptyLoads;
    Object.assign(state, { open: false, submitted: false, url: URL, caret: -1, focus: -1, opensAfterTheRead: false });
    if (!state.loadLeavesKeyboard) state.inToolbar = false;
    if (state.loadLandsElsewhere) state.url = "http://elsewhere.example/";
  };
  const sound = (index: number) => (state.heard[index] ? { mode: state.heard[index]!, atMs: 0 } : null);
  const modeSounds = { count: () => state.heard.length, next: async (since: number) => sound(since), last: () => sound(state.heard.length - 1),
    reported: () => ({ mode: state.heard.at(-1) ?? "browse", ageMs: null }) };
  return { URL, state, nvda, modeSounds, elements, tabbable, reset, load };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: world.nvda,
  modeSounds: world.modeSounds,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => { await world.nvda.press("Escape"); await world.nvda.press("Control+Home"); },
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  waitForPageToSettle: async () => undefined,
  refreshBrowseBuffer: async () => undefined,
  refuseForeignWindow: async () => undefined,
  reportedTitle: async () => "A page",
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => {
  const counts = () => ({ heading: 1, landmark: 0, link: 1, graphic: 0, formControl: 1, tabbable: world.tabbable().length });
  const button = { hasFocus: true, crossOrigin: false, tag: "button", type: null, role: null, editable: false };
  const matched = { targetMatch: "matched" };
  return {
    installPageStateWatch: async () => {},
    restorePageAsLoaded: async () => {
      world.state.asked += 1;
      if (world.state.watchFails) throw new Error("the page did not answer");
      return world.state.asLoaded ? { asLoaded: true, changed: [] } : { asLoaded: false, changed: ["dom"] };
    },
    currentPageUrl: async () => world.state.url, lastResolvedPageUrl: () => null,
    mediaCensus: async () => ({ elements: [] }),
    formInputCensus: async () => ({ elements: [] }),
    structuralCensus: async () => ({ ...counts(), names: [] }),
    domCensus: async () => counts(),
    truncatedAnnouncements: () => [],
    restoreTopDocumentFocus: async () => { world.state.focusRestores += 1; return { blurred: true }; },
    // Each document logs one dialog open at its load, and the first also one the walk opened.
    collectDialogWatch: async () => ({
      entries: [{ kind: "opened", id: 0, role: "dialog", name: "Banner", modal: false, atEpochMs: Date.now(), trigger: "load", focusMovedIn: false },
        ...(world.state.navigations ? [] : [{ kind: "opened", id: 1, role: "dialog", name: "Tip", modal: false, atEpochMs: Date.now(), trigger: "focus", focusMovedIn: false }])],
      targetMatch: "matched",
    }),
    installFocusEventLog: async () => ({ installed: true, ...matched }),
    collectFocusEventLog: async () => ({ events: [], ...matched }),
    resetFocusToDocumentStart: async () => { world.state.focus = -1; return { blurred: true, ...matched }; },
    readOpenDialog: async () => ({ open: false, name: null }),
    focusIsInsideOpenDialog: async () => false,
    documentTitle: async () => ({ title: "A page", targetMatch: "matched", candidates: 1 }),
    installSubmitEventLog: async () => ({ installed: false }),
    collectSubmitEventLog: async () => ({ submits: null }),
    pageExtent: async () => null,
    navigateExisting: () => world.load(),
    installDialogWatch: async () => ({ installed: true }),
    readLiveTextSnapshot: async () => null,
    installDocumentWatches: async () => ({ installed: true }),
    focusedElementIdentity: async () => ({ inPage: !world.state.inToolbar, identity: `stop ${world.state.focus}`, pageAnswered: true }),
    tabbableCount: async () => {
      // An empty page is polled to its limit: the clock is moved on rather than waited for.
      if (world.state.empty) { const now = Date.now(); Date.now = () => now + 6_000; }
      return world.tabbable().length;
    },
    bringPageToFront: async () => {
      await world.state.onBringToFront?.();
      const gives = world.state.frontGivesKeyboard;
      if (gives === true || (gives === "after-load" && world.state.navigations > 0)) world.state.inToolbar = false;
    },
    calmPage: async () => ({ error: null }),
    waitForScrollToSettle: async () => {
      await world.state.onScrollSettle?.();
      return { settled: true, waitedMs: 0 };
    },
    msSinceScroll: async () => { world.state.scrollsAsked += 1; return world.state.sinceScroll.shift() ?? null; },
    installLiveTextLog: async () => undefined,
    readLiveTexts: async () => [],
    openPageSession: () => ({
      evaluate: async () => ({ ...button, hasFocus: !world.state.inToolbar }), close: () => undefined, onEvent: () => undefined,
      // `awaitPromise` is the settled focus read before a key (A11-913), a `__a11ignCancelKeys` expression arms or
      // disarms the key listener (A11-915), and the rest is the input watch installing.
      send: async (_method: string, params: { awaitPromise?: boolean; expression?: string }) => ({ result: { value: params.awaitPromise
        ? { scroll: "0,0", focus: { ...button, hasFocus: !world.state.inToolbar } }
        : params.expression?.startsWith("(window.__a11ignCancelKeys") ? true : { installed: true, framesNotWatched: 0 } } }),
    }),
    FOCUS_RESTORE_EXPRESSION: "",
    readTabStopsBefore: async () => 0,
    readLeftPageEvidence: async () => ({ focus: "document", tabbableAfter: world.state.tabbableAhead }),
    refocusStop: async () => { world.state.refocuses += 1; await world.state.onRefocus?.(); },
  };
});

import { createDiagnostics } from "./capture-pure.ts";
import { captureFault, FAULT } from "./capture-faults.ts";
import { forBackend, readingWith } from "./screen-reader-backend.ts";
import { finishDialogWatch } from "./capture-core.ts";
import { liveModeSoundSeams, navigateByStructureThenAudit, runProbeSequence, walkAndReturn, type ProbeSequenceIo } from "./capture-probes.ts";
import { hasSomethingToPress, mustReloadBeforePressing, pressRefusal, pressStopsAt, runPressStep, type PressStepInput, type PressStepIo } from "./press-last.ts";
import { reloadBeforeWalk, type WalkStartReload } from "./walk-start-reload.ts";

async function capture(page: Partial<typeof world.state>, options: Record<string, unknown> = {}, onMark: (event: string) => void = () => undefined, { moreAtLoad = 0, dialogAtStart = false } = {}) {
  world.reset(page);
  const diag = createDiagnostics();
  const mark = diag.mark.bind(diag);
  diag.mark = (event, detail) => { mark(event, detail); onMark(event); };
  diag.mark("tabbableAtLoad", { count: world.tabbable().length + moreAtLoad, url: world.URL });
  if (dialogAtStart) diag.mark("dialogAtStart", { open: true, name: "Join" });
  const result = await navigateByStructureThenAudit({
    deadline: Date.now() + 300_000, diag, checkReadDocument: async () => undefined, probeForms: true, probeFocus: true, ...options,
  });
  const marks = (event: string) => diag.entries.filter((e) => e.event === event) as unknown as Record<string, unknown>[];
  return { ...result, marks, acts: world.state.acts };
}

const readingsOf = (result: Awaited<ReturnType<typeof capture>>) => [result.structure.links, result.structure.lists, result.structure.formFields, result.interaction.focusOrder];

function assertNothingFromThePanel(result: Awaited<ReturnType<typeof capture>>) {
  assert.ok(result.structure.links.includes("Home, link"), "positive control: the links were swept");
  assert.ok(result.interaction.focusOrder.some((stop) => stop.startsWith("Menu, button")), `positive control: the Tab walk ran ${JSON.stringify([result.interaction.focusOrder, result.marks("focusOrder")])}`);
  assert.equal(JSON.stringify(readingsOf(result)).includes("Menu item"), false, JSON.stringify(readingsOf(result)));
  assert.equal(JSON.stringify(readingsOf(result)).includes("expanded"), false);
}

test("a menu that opens at once: no list and no Tab stop holds its contents, and its state change is still recorded", async () => {
  const result = await capture({ menu: "at-once" });
  assertNothingFromThePanel(result);
  const [change] = result.interaction.stateChanges;
  assert.match(change!.after, /expanded/);
  assert.equal(change!.restored, true);
  assert.deepEqual(result.observed.focusOrder, { asked: true, leftOpen: [] });
  assert.equal(result.marks("probeOrder")[0]!.order, "sweep,focus,press");
});

test("a menu that opens late reads collapsed after the press: the readings hold none of it, and it is not shown closed", async () => {
  const result = await capture({ menu: "late" });
  assertNothingFromThePanel(result);
  assert.match(result.interaction.stateChanges[0]!.after, /collapsed/);
  assert.equal(result.interaction.stateChanges[0]!.restored, null);
});

test("a menu that never closes: the readings hold none of it, and the re-read after the submit says it was open", async () => {
  const result = await capture({ menu: "never-closes", submit: true });
  assertNothingFromThePanel(result);
  assert.equal(result.interaction.stateChanges[0]!.restored, false);
  assert.ok(result.interaction.postSubmitFields.includes("Name, edit, invalid entry"), "the re-read is of the page the submit left");
  assert.deepEqual((result.observed.postSubmitFields as { leftOpen?: string[] }).leftOpen, ["Menu, button, collapsed"]);
});

test("a submit that changes the page changes no reading taken before it", async () => {
  const result = await capture({ menu: "at-once", submit: true });
  assert.equal(result.interaction.formChanges.length, 1);
  assert.equal(JSON.stringify(readingsOf(result)).includes("invalid entry"), false);
  assert.ok(result.interaction.postSubmitFields.includes("Name, edit, invalid entry"));
  assert.deepEqual((result.observed.postSubmitFields as { leftOpen?: string[] }).leftOpen, []);
});

test("focus-first: the Tab walk, then the sweeps, then the presses", async () => {
  const result = await capture({}, { probeOrder: "focus-first" });
  assert.equal(result.marks("probeOrder")[0]!.order, "focus,sweep,press");
  assertNothingFromThePanel(result);
});

test("a press that leaves the site says so in the press phase and keeps every reading", async () => {
  const result = await capture({ submit: true, leavesSite: true });
  const left = (result.interaction as { leftSite?: { phase: string } }).leftSite;
  assert.equal(left?.phase, "press");
  assert.ok(result.structure.links.includes("Home, link"));
  assert.ok(result.interaction.focusOrder.length > 0);
  assert.deepEqual(result.interaction.postSubmitFields, []);
  assert.equal(result.observed.postSubmitFields!.asked, false);
  assert.equal(result.observed.links!.asked, true, "the sweep's own record, not overwritten as never run");
});

test("a configured form has no press step", async () => {
  const result = await capture({}, { formState: { state: "error", submit: "Search", fields: [] } });
  assert.equal(result.marks("probeOrder")[0]!.order, "sweep,focus");
  assert.equal(result.marks("pressStartReload").length, 0);
  assert.equal(result.interaction.stateChanges.length, 0, "the menu was not pressed");
});

test("nothing to press: no key after the readings, no reload, and the fields are still counted as considered", async () => {
  const result = await capture({ menu: "none" });
  assert.equal(result.acts, 0);
  assert.equal(result.marks("pressStartReload").length, 0);
  assert.equal(result.marks("pressWalk").length, 0);
});

const budgetCounts = (mark: unknown) => {
  const { skipped, notReached, exhausted } = mark as { skipped: number; notReached: number; exhausted: boolean };
  return { skipped, notReached, exhausted };
};

test("a probe that types forces the reload before the presses; a page the probes left alone is not loaded again", async () => {
  const typed = await capture({}, { probeTyping: true });
  assert.equal(typed.marks("pressStartReload")[0]!.forced, true);
  assert.equal(typed.marks("pressStartReload")[0]!.reloaded, true);
  const untouched = await capture({});
  assert.equal(untouched.marks("pressStartReload")[0]!.forced, false);
  assert.equal(untouched.marks("pressStartReload")[0]!.reloaded, false);
  assert.equal(world.state.navigations, 0);
});

test("a forced reload that fails: nothing is pressed, every field is skipped, and `observed` says why", async () => {
  const result = await capture({ submit: true, navigationFails: true }, { probeTyping: true });
  assert.equal(result.acts, 0);
  assert.deepEqual(budgetCounts(result.marks("activationBudget")[0]), { skipped: 0, notReached: 2, exhausted: false });
  for (const channel of ["formChanges", "postSubmitFields"] as const) {
    assert.equal(result.observed[channel]!.asked, false);
    assert.match(result.observed[channel]!.why!, /could not be loaded again before pressing: navigation timed out/);
  }
});

test("time gone before the press step: nothing is pressed, every field is skipped, and `observed` says why", async () => {
  const clock = Date.now;
  try {
    // The clock jumps ten minutes once the Tab walk, the last reading before the press step, has been marked.
    const result = await capture({ submit: true }, {}, (event) => { if (event === "focusOrder") Date.now = () => clock() + 600_000; });
    assert.equal(result.acts, 0);
    assert.ok(result.structure.links.includes("Home, link"), "the readings were taken");
    assert.deepEqual(budgetCounts(result.marks("activationBudget")[0]), { skipped: 0, notReached: result.structure.formFields.length, exhausted: false });
    assert.match((result.marks("activationBudget")[0] as unknown as { notReachedWhy?: string }).notReachedWhy ?? "", /time/);
    assert.match(result.observed.formChanges!.why!, /ran out of time/);
    assert.equal(result.observed.postSubmitFields!.asked, false);
  } finally {
    Date.now = clock;
  }
});

test("the press walk is no sweep of the page, and starts with focus back in the top document", async () => {
  let restoresBeforeThePresses = 0;
  const result = await capture({}, {}, (event) => { if (event === "focusOrder") restoresBeforeThePresses = world.state.focusRestores; });
  assert.equal(result.marks("pressWalk").length, 1);
  assert.equal(result.marks("sweep").some((m) => m.type === "press"), false, "a `sweep` mark would read as a truncated channel");
  assert.equal(world.state.focusRestores, restoresBeforeThePresses + 1);
});

test("a press walk NVDA answers nothing in is recovered once, and then counts the fields as skipped", async () => {
  const result = await capture({ submit: true, goesMute: true }, {}, (event) => { if (event === "focusOrder") world.state.mute = true; });
  assert.equal(result.acts, 0);
  assert.deepEqual(result.marks("pressWalk")[0]!.silentRecovery, { tried: true, recovered: false });
  assert.deepEqual(budgetCounts(result.marks("activationBudget")[0]), { skipped: 0, notReached: result.structure.formFields.length, exhausted: false });
});

test("dialogs logged before the press step's reload are still in the capture's `dialogEvents`, and the load is not reported twice", async () => {
  const result = await capture({}, { probeTyping: true });
  const [carried] = result.marks("dialogWatchCarried");
  const diag = createDiagnostics();
  diag.mark("dialogWatchCarried", carried);
  // The reloaded document's log, read at the end of the capture: its banner is the same one, open at load again.
  const reloaded = async () => ({
    entries: [{ kind: "opened" as const, id: 0, role: "dialog" as const, name: "Banner", modal: false, atEpochMs: 1, trigger: "load" as const, focusMovedIn: false }],
    targetMatch: "matched" as const,
  });
  const events = await finishDialogWatch(diag, 0, reloaded);
  assert.deepEqual(events!.map((e) => e.name), ["Banner", "Tip"]);
});

test("after a submit the page is loaded again, so the route-change probe is not of the submitted page", async () => {
  const result = await capture({ submit: true }, { probeNavigation: true });
  assert.equal(result.marks("afterPressReload")[0]!.reloaded, true);
  assert.equal(world.state.submitted, false);
  assert.ok(result.interaction.postSubmitFields.includes("Name, edit, invalid entry"), "read before the load");
});

test("a route-change probe the presses left no time for is recorded as not run", async () => {
  const clock = Date.now;
  try {
    const result = await capture({ submit: true }, { probeNavigation: true }, (event) => { if (event === "pressWalk") Date.now = () => clock() + 600_000; });
    assert.equal(result.observed.routeChange!.asked, false);
    assert.match(result.observed.routeChange!.why!, /ran out of time/);
  } finally {
    Date.now = clock;
  }
});

test("a configured form still marks `formProbe`", async () => {
  const result = await capture({}, { formState: { state: "error", submit: "Search", fields: [] } });
  assert.equal(result.marks("formProbe").length, 1);
});

// --- a walk that leaves the page (A11-882) -----------------------------------------------------------------------------

test("a walk that leaves the page: the keyboard is put back before the presses, with no probe having forced a load", async () => {
  const result = await capture({ toolbarAtEnd: true });
  assert.equal(result.marks("focusOrder")[0]!.stop, "left-page", "positive control: the walk left the page");
  assert.equal(result.marks("keyboardReturn")[0]!.by, "reload");
  assert.equal(result.interaction.stateChanges.length, 1, "the menu was pressed");
});

test("after a walk that left the page, focusContext asks the watch of the keyboard's load like any other (A11-1046)", async () => {
  const result = await capture({ toolbarAtEnd: true, frontGivesKeyboard: true, asLoaded: true }, { probeFocusContext: true });
  const { reloaded, skipped, changed } = result.marks("contextStartReload")[0]!;
  assert.deepEqual({ reloaded, skipped, changed }, { reloaded: false, skipped: "pageAsLoaded", changed: [] });
  assert.equal(world.state.navigations, 1, "the keyboard's load alone");
  assert.equal(result.marks("pressStartReload")[0]!.forced, false);
});

const PROBE_LOADS = ["contextStartReload", "revealStartReload", "pressStartReload"] as const;
const BOTH_PROBES = { probeFocusContext: true, probeFocusReveal: true };
const loadsOf = (result: Awaited<ReturnType<typeof capture>>) => PROBE_LOADS.map((event) => {
  const { reloaded, skipped, changed } = result.marks(event)[0]!;
  return { reloaded, skipped, changed };
});

test("a page the walk and the probes left as loaded is not loaded again before either probe or the presses (A11-1046)", async () => {
  const result = await capture({ asLoaded: true }, BOTH_PROBES);
  assert.deepEqual(loadsOf(result), Array(3).fill({ reloaded: false, skipped: "pageAsLoaded", changed: [] }));
  assert.equal(result.marks("pressStartReload")[0]!.forced, false);
  assert.ok(result.acts > 0, "positive control: the presses ran");
});

test("a changed page is loaded before each, and the mark says what changed", async () => {
  const result = await capture({}, BOTH_PROBES);
  assert.deepEqual(loadsOf(result), Array(3).fill({ reloaded: true, skipped: undefined, changed: ["dom"] }));
});

test("loadBeforeEveryProbe loads before each without touching the page", async () => {
  const result = await capture({ asLoaded: true }, { ...BOTH_PROBES, loadBeforeEveryProbe: true });
  assert.deepEqual(loadsOf(result), Array(3).fill({ reloaded: true, skipped: undefined, changed: ["asked"] }));
  assert.equal(world.state.asked, 0);
});

test("a page as loaded that no longer holds its count of tab stops is still loaded", async () => {
  const result = await capture({ asLoaded: true }, BOTH_PROBES, () => undefined, { moreAtLoad: 1 });
  assert.equal(result.marks("contextStartReload")[0]!.reloaded, true);
});

test("a load that was made and failed is not marked as one left out", async () => {
  const result = await capture({ navigationFails: true }, BOTH_PROBES);
  const mark = result.marks("contextStartReload")[0]!;
  assert.match(String(mark.error), /navigation timed out/);
  assert.equal(mark.skipped, undefined);
});

test("focus-first: the sweeps load the page after the probes, also where neither probe needed a load", async () => {
  const result = await capture({ asLoaded: true }, { ...BOTH_PROBES, probeOrder: "focus-first" });
  assert.equal(result.marks("contextStartReload")[0]!.reloaded, false);
  assert.equal(result.marks("sweepStartReload")[0]!.reloaded, true);
});

test("a capture that began in a dialog is loaded as before, whatever the page watch would say", async () => {
  const result = await capture({ asLoaded: true }, { probeFocusContext: true }, () => undefined, { dialogAtStart: true });
  const { changed, reloaded } = result.marks("contextStartReload")[0]!;
  assert.deepEqual({ changed, reloaded }, { changed: ["dialog-at-start"], reloaded: true });
});

test("a keyboard that did not come back: the load before the presses is made whatever the page watch would say", async () => {
  const result = await capture({ asLoaded: true, toolbarAtEnd: true, loadLeavesKeyboard: true });
  const { forced, changed, skipped } = result.marks("pressStartReload")[0]!;
  assert.deepEqual({ forced, changed, skipped }, { forced: true, changed: ["keys-blocked"], skipped: undefined });
  assert.equal(world.state.asked, 0);
});

test("focusReveal loads its own page after focusContext, which moved the focus", async () => {
  // A11-1112: focusContext's restore proves browse mode, so the window coming forward has to give the keyboard back.
  const result = await capture({ toolbarAtEnd: true, frontGivesKeyboard: true }, { probeFocusContext: true, probeFocusReveal: true });
  assert.equal(result.marks("revealStartReload")[0]!.reloaded, true);
});

test("a new profile's load leaves the keyboard in the toolbar: the window is brought to the front BEFORE the load", async () => {
  const result = await capture({ toolbarAtEnd: true, loadLeavesKeyboard: true, frontGivesKeyboard: true, asLoaded: true }, { probeFocusContext: true });
  assert.equal(result.marks("keyboardReturn")[0]!.by, "bringToFront");
  assert.equal(result.marks("contextStartReload")[0]!.skipped, "pageAsLoaded");
});

test("a load that does not give the keyboard back: the window is brought to the front", async () => {
  const result = await capture({ toolbarAtEnd: true, loadLeavesKeyboard: true, frontGivesKeyboard: true });
  assert.equal(result.marks("keyboardReturn")[0]!.by, "bringToFront");
  assert.equal(result.interaction.stateChanges.length, 1);
});

test("a keyboard that does not come back: nothing is pressed, and no channel reads as a page with no controls", async () => {
  const result = await capture({ toolbarAtEnd: true, loadLeavesKeyboard: true }, { probeNavigation: true, probeTyping: true, probeArrows: true, probeDialog: true });
  assert.equal(result.acts, 0);
  for (const channel of ["formChanges", "postSubmitFields", "routeChange", "dialogEscape", "arrowNavigation", "typedFeedback"]) {
    const observed = (result.observed as Record<string, { asked: boolean; why?: string }>)[channel]!;
    assert.equal(observed.asked, false, channel);
    assert.match(observed.why!, /did not hold the keyboard/, channel);
  }
  const checks = result.marks("browseModeCheck").filter((m) => m.where === "establishBrowseMode" && !(m.focusWas as { hasFocus: boolean }).hasFocus);
  assert.ok(checks.length > 0, "positive control: browse mode was asked for with the keyboard gone");
  for (const check of checks) {
    assert.equal(check.established, false);
    assert.match(String(check.why), /did not hold the keyboard/);
  }
});

test("a configured form is not filled or submitted without the keyboard, and says so", async () => {
  const result = await capture({ toolbarAtEnd: true, loadLeavesKeyboard: true, submit: true }, { formState: { state: "error", submit: "Search", fields: [] } });
  assert.equal(result.acts, 0);
  for (const channel of ["formChanges", "postSubmitFields"] as const) {
    assert.match(result.observed[channel]!.why!, /did not hold the keyboard/, channel);
  }
});

test("a load that lands on another page gives the keyboard back and still presses no key probe", async () => {
  const result = await capture({ toolbarAtEnd: true, loadLandsElsewhere: true }, { probeArrows: true, probeNavigation: true });
  const observed = result.observed as Record<string, { asked: boolean; why?: string }>;
  for (const channel of ["arrowNavigation", "routeChange"]) assert.match(observed[channel]!.why ?? "", /landed on/, channel);
});

test("focus-first, keyboard lost: the sweeps after the walk press nothing, and no channel reads as absent from the page", async () => {
  const result = await capture({ toolbarAtEnd: true, loadLeavesKeyboard: true }, { probeOrder: "focus-first" });
  assert.equal(result.marks("sweep").length, 0);
  assert.equal(result.marks("browseModeCheck").filter((m) => String(m.where).startsWith("sweep:")).length, 0);
  const observed = result.observed as Record<string, { asked: boolean; why?: string }>;
  for (const channel of ["headings", "links", "formFields", "formChanges", "postSubmitFields"]) {
    assert.match(observed[channel]?.why ?? "", /did not hold the keyboard/, channel);
  }
});

test("focus-first, keyboard put back: the sweeps run as usual", async () => {
  const result = await capture({ toolbarAtEnd: true }, { probeOrder: "focus-first" });
  assert.ok(result.structure.links.includes("Home, link"));
});

test("a walk that stays in the page asks for the keyboard nowhere", async () => {
  const result = await capture({});
  assert.equal(result.marks("keyboardReturn").length, 0);
  assert.equal(world.state.navigations, 0);
});

// --- a reload that leaves the page empty (A11-943) ----------------------------------------------------------------------

/** A capture whose page a probe changed before the walk, so the walk loads it again; the load's count is one more than now. */
async function captureWithAReloadBeforeTheWalk(page: Partial<typeof world.state>, options: Record<string, unknown> = {}, moreAtLoad = 1) {
  const clock = Date.now;
  try {
    return await capture(page, options, (event) => {
      // The clock moved by the empty page's polls is put back before anything else reads it.
      if (["walkStartReload", "pressStartReload", "sweepStartReload", "afterPressReload", "keyboardReturn"].includes(event)) Date.now = clock;
    }, { moreAtLoad });
  } finally {
    Date.now = clock;
  }
}

test("a page that stayed empty is not walked or route-probed, and `observed` says why instead of no-tabbable", async () => {
  const result = await captureWithAReloadBeforeTheWalk({ emptyLoads: 99 }, { probeNavigation: true, probeArrows: true });
  assert.equal(result.marks("walkStartReload")[0]!.stayedEmpty, true);
  assert.equal(result.marks("focusOrder").length, 0);
  assert.equal(result.acts, 0);
  const observed = result.observed as Record<string, { asked: boolean; why?: string }>;
  for (const channel of ["focusOrder", "routeChange", "arrowNavigation"]) {
    assert.equal(observed[channel]!.asked, false, channel);
    assert.match(observed[channel]!.why!, /held 0 tab stops after 10 s/, channel);
  }
});

test("a page that the next reload fills again is pressed and route-probed, though the walk stays not run", async () => {
  const result = await captureWithAReloadBeforeTheWalk({ emptyLoads: 1 }, { probeNavigation: true });
  assert.equal(result.marks("pressStartReload")[0]!.error, null);
  assert.equal(result.observed.focusOrder!.asked, false);
  // The fake browser does not carry the route probe through, so what is asked is only that the empty page no longer holds it back.
  assert.doesNotMatch((result.observed.routeChange as { why?: string }).why ?? "", /held 0 tab stops/);
});

test("focus-first, the page stayed empty: the sweeps after the walk do not read it as the page", async () => {
  const result = await captureWithAReloadBeforeTheWalk({ emptyLoads: 99 }, { probeOrder: "focus-first" });
  assert.equal(result.marks("sweep").length, 0);
  assert.match((result.observed.headings as { why?: string }).why!, /held 0 tab stops/);
});

// Counts that match at the walk, so the first load is the one each of these names.
const whyOf = (result: Awaited<ReturnType<typeof capture>>, channel: string) => (result.observed as Record<string, { why?: string }>)[channel]?.why ?? "";

const KEY_PROBES = { probeDialog: true, probeTyping: true, probeFocusContext: true, probeFocusReveal: true, probeNavigation: true };
const KEY_CHANNELS = ["typedFeedback", "dialogEscape", "focusContext", "routeChange", "focusReveal"];
const CRASHED = "the page never answered: its renderer crashed while it loaded";

test("A11-1244: a renderer crash on the reload after a walk that left the page is the reason no key probe ran", async () => {
  const loadThrows = captureFault(FAULT.PAGE_NEVER_ANSWERED, CRASHED);
  const result = await capture({ toolbarAtEnd: true, loadThrows }, KEY_PROBES);
  for (const channel of KEY_CHANNELS) assert.equal(whyOf(result, channel), `the page could not be loaded again after the walk left it: ${CRASHED}`, channel);
});

test("A11-1244: a clean reload that leaves the keyboard lost still says the document did not hold it", async () => {
  const result = await capture({ toolbarAtEnd: true, loadLeavesKeyboard: true }, KEY_PROBES);
  for (const channel of KEY_CHANNELS) assert.match(whyOf(result, channel), /did not hold the keyboard/, channel);
});

test("A11-1244: a failed load that replaced no page, with the keyboard back, still allows keys", async () => {
  const result = await capture({ toolbarAtEnd: true, frontGivesKeyboard: true, navigationFails: true }, { probeArrows: true });
  assert.equal(result.marks("keyboardReturn")[0]?.by, "bringToFront");
  assert.doesNotMatch(whyOf(result, "arrowNavigation"), /could not be loaded|keyboard/);
});

test("an empty page before the presses: nothing is pressed or route-probed, and both say why", async () => {
  const result = await captureWithAReloadBeforeTheWalk({ emptyLoads: 99 }, { probeNavigation: true, probeTyping: true }, 0);
  assert.equal(result.marks("pressStartReload")[0]!.stayedEmpty, true);
  assert.equal(result.acts, 0);
  for (const channel of ["formChanges", "routeChange"]) assert.match(whyOf(result, channel), /held 0 tab stops/, channel);
});

test("an empty page after the presses: the route-change probe is not run, and says why", async () => {
  const result = await captureWithAReloadBeforeTheWalk({ emptyLoads: 99, submit: true }, { probeNavigation: true }, 0);
  assert.equal(result.marks("afterPressReload")[0]!.stayedEmpty, true);
  assert.match(whyOf(result, "routeChange"), /held 0 tab stops/);
});

test("an empty page after a walk that left it: no key probe runs, and each says why", async () => {
  const result = await captureWithAReloadBeforeTheWalk({ emptyLoads: 99, toolbarAtEnd: true }, { probeArrows: true, probeNavigation: true }, 0);
  assert.equal((result.marks("keyboardReturn")[0]!.reload as { stayedEmpty?: boolean }).stayedEmpty, true);
  for (const channel of ["arrowNavigation", "routeChange"]) assert.match(whyOf(result, channel), /held 0 tab stops/, channel);
});

test("the browse-mode ask is NVDA+Space sent without guidepup's wait for speech, never NVDA+F5", async () => {
  const sent: unknown[] = [];
  world.reset({ inToolbar: true });
  await liveModeSoundSeams(async (command, options) => { sent.push([command, options]); }).press();
  assert.deepEqual(sent, [[world.nvda.keyboardCommands.toggleBetweenBrowseAndFocusMode, { capture: false }]]);
  assert.equal(world.state.refreshes, 0);
});

test("the question waits for the action that holds guidepup's queue, and is sent when that ends", async () => {
  const sent: unknown[] = [];
  let end = () => {};
  let holder: { action: string; ended: Promise<void> } | null = { action: "press Escape", ended: new Promise<void>((resolve) => { end = resolve; }) };
  Object.assign(world.nvda, { queueHolder: () => holder });
  try {
    const pressed = liveModeSoundSeams(async (command) => { sent.push(command); }).press();
    // A real moment, not one tick: the wait has a key's time limit, not none.
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.deepEqual(sent, [], "not queued behind the held action");
    holder = null;
    end();
    await pressed;
    assert.equal(sent.length, 1);
  } finally { Object.assign(world.nvda, { queueHolder: undefined }); }
});

// --- the step on its own, over its `PressStepIo` seam -------------------------------------------------------------------

const RELOAD: WalkStartReload = { atLoad: 3, atWalk: 3, afterReload: null, reloaded: false, error: null };

function step(over: Partial<PressStepInput> = {}, io: Partial<PressStepIo> = {}) {
  const calls: string[] = [];
  const input: PressStepInput = {
    fields: ["Menu, button, collapsed"], gates: {}, forceReload: false, captureDeadline: 1_000_000,
    offer: async (phrase) => { calls.push(`offer ${phrase}`); }, skipUnoffered: () => { calls.push("skip"); }, leftSite: () => false, ...over,
  };
  const seams: PressStepIo = {
    reload: async () => { calls.push("reload"); return RELOAD; },
    walkFields: async () => { calls.push("walk"); return null; },
    reread: async () => { calls.push("reread"); return []; },
    ...io,
  };
  return { calls, run: (now = 0) => runPressStep(input, seams, () => now) };
}

test("the step loads, walks and re-reads in that order", async () => {
  const { calls, run } = step();
  assert.equal((await run()).notRun, null);
  assert.deepEqual(calls, ["reload", "walk", "reread"]);
});

test("a walk cut short counts what it did not reach", async () => {
  const { calls, run } = step({}, { walkFields: async () => "deadline" });
  await run();
  assert.deepEqual(calls, ["reload", "skip", "reread"]);
});

test("no press starts that could not end by the deadline plus the walk's 45 s", async () => {
  const { calls, run } = step();
  assert.match((await run(pressStopsAt(1_000_000) + 1)).notRun!, /ran out of time/);
  assert.deepEqual(calls, ["skip", "reread"]);
  assert.equal(pressStopsAt(1_000_000), 1_000_000 + 45_000 - 2_600);
});

test("what earns a reload, what forbids a press, and what there is to press", () => {
  const none = { dialogEscape: null, arrowNavigation: null, typedFeedback: null };
  assert.equal(mustReloadBeforePressing(none), false);
  for (const probe of Object.keys(none)) assert.equal(mustReloadBeforePressing({ ...none, [probe]: {} }), true, probe);
  assert.equal(mustReloadBeforePressing({ ...none, focusProbeLoaded: true }), true, "focusContext or focusReveal loaded and focused the page");
  const failed = { ...RELOAD, atWalk: 9, error: "navigation timed out" };
  assert.equal(pressRefusal(failed, false), "navigation timed out");
  assert.equal(pressRefusal({ ...RELOAD, error: "no mark" }, false), null, "no reload was wanted");
  assert.equal(pressRefusal({ ...RELOAD, error: "no mark" }, true), "no mark");
  assert.equal(hasSomethingToPress(["Name, edit"], { probeForms: true }), false);
  assert.equal(hasSomethingToPress(["Name, edit", "Menu, button, collapsed"], {}), true);
});

test("a forced reload loads a page whose tab-stop count did not change", async () => {
  const calls: string[] = [];
  const seams = {
    tabbableCount: async () => 3, currentPageUrl: async () => world.URL, navigate: async () => { calls.push("navigate"); },
    settle: async () => undefined, prepare: async () => undefined, calm: async () => ({ error: null }),
    installFocusListener: async () => ({ installed: true }), installDialogWatch: async () => ({ installed: true }), installPageWatch: async () => {}, refreshBuffer: async () => undefined, sleep: async () => undefined, now: () => 0,
  };
  await reloadBeforeWalk({ count: 3, url: world.URL }, seams);
  assert.deepEqual(calls, []);
  assert.equal((await reloadBeforeWalk({ count: 3, url: world.URL }, seams, { force: true })).reloaded, true);
  assert.deepEqual(calls, ["navigate"]);
});

test("`runProbeSequence` runs the comparison and then the presses, after both readings", async () => {
  const calls: string[] = [];
  const io: ProbeSequenceIo = {
    establishBrowseMode: async () => undefined, anchorCaretAtEnd: async () => undefined,
    markPageState: async () => null, restoreFocusBeforeSweeps: async () => null,
  };
  const push = (name: string) => async () => { calls.push(name); };
  await runProbeSequence({ probeOrder: undefined, diag: createDiagnostics(), runSweep: push("sweep"), runFocus: push("focus"), compare: push("compare"), runPress: push("press") }, io);
  assert.deepEqual(calls, ["sweep", "focus", "compare", "press"]);
});

const install = mkdtempSync(join(tmpdir(), "own-nvda-"));
writeFileSync(join(install, "nvda.exe"), "");
process.env.A11Y_OWN_NVDA_DIR = install;
after(() => rmSync(install, { recursive: true, force: true }));

/** A capture read by `backend`, on a page that had just scrolled when the first press asked. */
async function pressed(backend: "guidepup" | "own", pressAtOnce = false) {
  forBackend(backend, 0, pressAtOnce);
  if (backend === "own") readingWith({ beginCapture: () => undefined } as never);
  try {
    const result = await capture({ menu: "at-once", sinceScroll: [200] });
    return { asked: world.state.scrollsAsked, rests: result.marks("pressWalk")[0]!.rests as { count: number; ms: number; unread: number } | undefined };
  } finally {
    forBackend("guidepup");
  }
}

test("our NVDA rests before a press that follows a scroll, and the pressWalk mark says how often and how long", async () => {
  const own = await pressed("own");
  assert.ok(own.asked >= 2, `asked ${own.asked} times`);
  assert.equal(own.rests?.count, 1);
  assert.ok(own.rests!.ms >= 50, `rested ${own.rests!.ms} ms`);
  assert.equal(own.rests!.unread, 0);
});

test("ownPressAtOnce leaves the rest out, and guidepup never rests", async () => {
  assert.deepEqual(await pressed("own", true), { asked: 0, rests: undefined });
  assert.deepEqual(await pressed("guidepup"), { asked: 0, rests: undefined });
});

/** Run the capture with one CDP read stalled for longer than a stop is given, then let it answer; what was sent to NVDA afterwards. */
async function captureWithStalledPress(page: Partial<typeof world.state>, stall: "onScrollSettle" | "onRefocus" | "onBringToFront") {
  rs.useFakeTimers();
  try {
    let answer: (() => void) | undefined;
    const stalled = () => answer ? Promise.resolve() : new Promise<void>((resolve) => { answer = resolve; });
    let outcome: unknown;
    capture({ ...page, [stall]: stalled }).then((done) => { outcome = done; }, (error) => { outcome = error; });
    for (let waited = 0; outcome === undefined && waited < 200_000; waited += 100) await rs.advanceTimersByTimeAsync(100);
    const sent = { keys: world.state.keys.length, spoken: world.state.log.length };
    answer?.();
    await rs.advanceTimersByTimeAsync(5_000);
    return { outcome: outcome as Error & { code?: string }, sentAfter: { keys: world.state.keys.length - sent.keys, spoken: world.state.log.length - sent.spoken } };
  } finally {
    rs.useRealTimers();
  }
}

test("a Tab press the walk gave up on asks NVDA nothing when its scroll wait answers (A11-1071)", async () => {
  const { outcome, sentAfter } = await captureWithStalledPress({}, "onScrollSettle");
  assert.equal(outcome.code, "focus-walk-deadline");
  assert.deepEqual(sentAfter, { keys: 0, spoken: 0 });
});

test("a retry the walk gave up on presses no Tab when its refocus answers (A11-1071)", async () => {
  const { outcome, sentAfter } = await captureWithStalledPress({ toolbarAtEnd: true, tabbableAhead: 3 }, "onRefocus");
  assert.equal(outcome.code, "focus-walk-deadline");
  assert.deepEqual(sentAfter, { keys: 0, spoken: 0 });
});

test("a retry the walk gave up on moves no focus when the window comes forward late (A11-1071)", async () => {
  const { outcome, sentAfter } = await captureWithStalledPress({ toolbarAtEnd: true, tabbableAhead: 3 }, "onBringToFront");
  assert.equal(outcome.code, "focus-walk-deadline");
  assert.equal(world.state.refocuses, 0);
  assert.deepEqual(sentAfter, { keys: 0, spoken: 0 });
});

test("a walk whose attempt is about to be abandoned fails with its own fault before it presses Tab (A11-1071)", async () => {
  await assert.rejects(capture({}, { abandonsAtMs: Date.now() + 5_000 }), (error: Error & { code?: string }) => error.code === "focus-walk-deadline");
  assert.equal(world.state.keys.includes("Tab"), false);
});

test("every probe's load goes through the one decision: a watch that fails loads all three and says so (A11-1046)", async () => {
  const result = await capture({ asLoaded: true, watchFails: true, toolbarAtEnd: false }, BOTH_PROBES);
  assert.deepEqual(loadsOf(result), Array(3).fill({ reloaded: true, skipped: undefined, changed: ["watch-failed"] }));
});

test("a page that says nothing of its focus or scroll is recorded as unread, not as unmoved", async () => {
  assert.deepEqual(await liveModeSoundSeams(async () => undefined).page(), { focusEvents: null, scroll: null });
});

// A11-1151: the six crashes ended the browser during this load, and the capture went on to be answered with no browser.
test("a browser lost in the load after a walk that left the page ends the probes there", async () => {
  const lost = captureFault(FAULT.BROWSER_LOST, "CDP: the browser closed the connection");
  const probes = capture({ toolbarAtEnd: true, onBringToFront: async () => { world.state.loadThrows = lost; } }, {}, (event) => {
    assert.notEqual(event, "keyboardReturn", "nothing is recorded as returned once the browser is gone");
  });
  await assert.rejects(probes, (error) => error === lost);
});

// A11-1151: the two focus probes catch their own errors, and a swallowed one would leave no load mark for the later steps to read.
for (const flag of ["probeFocusContext", "probeFocusReveal"]) {
  test(`a browser lost in the load before ${flag} is not swallowed by the probe`, async () => {
    const lost = captureFault(FAULT.BROWSER_LOST, "CDP: the browser closed the connection");
    await assert.rejects(capture({}, { [flag]: true }, (event) => { if (event === "probeOrder") world.state.loadThrows = lost; }), (error) => error === lost);
  });
}

const RETURN_STEPS = ["windowToFront", "keyboardAsked", "tabStopsCounted", "dialogLogTaken", "navigate", "settle", "prepare", "calm", "listeners",
  "bufferRefresh", "landedUrl", "contentCounted", "pageWatch", "keyboardAskedAgain"];
const stepsOf = (entries: readonly object[]) => (entries as { event?: string; step?: string }[])
  .filter((entry) => entry.event === "keyboardReturnStep").map((entry) => entry.step);
/** A page as loaded, and the marks a walk of it starts from. */
function loaded(page: Partial<typeof world.state>) {
  world.reset(page);
  const diag = createDiagnostics();
  diag.mark("tabbableAtLoad", { count: world.tabbable().length, url: world.URL });
  return diag;
}
const oneRound = (diag: ReturnType<typeof createDiagnostics>, afterStep?: (step: string) => void) =>
  walkAndReturn({ deadline: Date.now() + 300_000, diag, prepare: async () => undefined, afterStep });

test("A11-1183: every step of the keyboard's return is marked before it starts, in order, and no other reload is", async () => {
  const returned = await capture({ toolbarAtEnd: true });
  assert.deepEqual(returned.marks("keyboardReturnStep").map((mark) => mark.step), RETURN_STEPS);
  const twice = await capture({ toolbarAtEnd: true, loadLeavesKeyboard: true, frontGivesKeyboard: "after-load" });
  assert.deepEqual(twice.marks("keyboardReturnStep").map((mark) => mark.step), [...RETURN_STEPS, "windowToFrontAgain", "keyboardAskedLast"]);
  const loadedBeforePressing = await capture({}, { probeTyping: true });
  assert.equal(loadedBeforePressing.marks("pressStartReload")[0]!.reloaded, true, "positive control");
  assert.equal(loadedBeforePressing.marks("keyboardReturnStep").length, 0);
});

test("A11-1183: a browser lost in the load leaves the navigate step as the last one", async () => {
  const lost = captureFault(FAULT.BROWSER_LOST, "CDP: the browser closed the connection");
  const diag = loaded({ toolbarAtEnd: true, loadThrows: lost });
  await assert.rejects(oneRound(diag), (error) => error === lost);
  assert.equal(stepsOf(diag.entries).at(-1), "navigate");
});

test("A11-1183: a round of the loop is the capture's own walk and return, and a hook at navigate stops the load", async () => {
  assert.deepEqual(await oneRound(loaded({ toolbarAtEnd: true })), { stop: "left-page", by: "reload" });
  assert.equal(world.state.navigations, 1);
  const stopped = oneRound(loaded({ toolbarAtEnd: true }), (step) => { if (step === "navigate") throw captureFault(FAULT.BROWSER_LOST, "asked"); });
  await assert.rejects(stopped, { code: FAULT.BROWSER_LOST });
  assert.equal(world.state.navigations, 0, "nothing was loaded after the hook");
  const stayed = loaded({});
  assert.deepEqual(await oneRound(stayed), { stop: "cycled", by: null });
  assert.equal(stepsOf(stayed.entries).length, 0);
});
