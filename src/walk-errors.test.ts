/**
 * A probe's walk that ends on an error keeps the error (A11-1122): its mark says at which step and with what message, and
 * `observed` says the probe could not do its work, which is not "the page had none".
 *
 * The capture runs as in production, through the guidepup adapter, over a made-up guidepup and page. A key named by
 * `fails` throws, as guidepup's does when its wait for a quiet page runs out.
 */
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { guidepupSession, type GuidepupNvda } from "./guidepup-session.ts" with { rstest: "importActual" };
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

/** The made-up world's state, and how a test puts it back. */
const made = rs.hoisted(() => {
  const atStart = {
    fails: [] as string[], failsOnce: [] as string[], reveals: false, escapeSays: false, failEscapeAfterFocus: false, mute: false,
    previous: "", echoes: [] as string[], formMovesLeft: null as number | null, failsLaterRows: false, rows: 0, tabs: 0, failsTabNumber: 0, retitles: false, tabFailed: false, changes: 0, caret: -1, focus: -1, submitted: false, log: [] as string[], last: "",
  };
  const state = structuredClone(atStart);
  const elements = () => [
    { type: "heading", say: "Title, heading, level 1" },
    { type: "formField", also: "editField", say: "Name, edit" },
    { type: "formField", also: "radio", say: "Yes, radio button" },
    { type: "formField", say: "Search, button" },
    { type: "table", say: "table with 2 rows and 2 columns" },
    { type: "link", say: "Home, link" },
  ];
  const refuse = (key: string) => {
    const once = state.failsOnce.indexOf(key);
    if (key === "Tab" && once >= 0) state.tabFailed = true;
    if (once >= 0) state.failsOnce.splice(once, 1);
    if (once >= 0 || state.fails.includes(key)) throw new Error("the walk timed out");
  };
  return { state, elements, refuse, reset: () => Object.assign(state, structuredClone(atStart)) };
});

const world = rs.hoisted(() => {
  const URL = "http://page.example/";
  const { state, elements, refuse, reset } = made;
  const tabbable = () => elements().filter((e) => e.type === "link" || e.type === "formField");
  const say = (phrase: string) => { state.log.push(phrase); };
  const move = (command: string) => {
    const [direction, type] = command.split(":") as [string, string];
    const list = elements();
    const is = (e: { type: string; also?: string }) => e.type === type || e.also === type;
    const from = Math.min(state.caret, list.length);
    const at = direction === "next" ? list.findIndex((e, i) => i > from && is(e)) : list.map((e, i) => i < from && is(e)).lastIndexOf(true);
    if (at < 0) return say(`no ${direction} ${type}`);
    state.caret = at;
    say(list[at]!.say);
  };
  const quickNav = (name: string, type: string) => ({ [`moveToNext${name}`]: `next:${type}`, [`moveToPrevious${name}`]: `previous:${type}` });
  const otherCommands = { toggleBetweenBrowseAndFocusMode: "toggle", moveToNextColumn: "column", moveToNextRow: "row" };
  const nvda = {
    keyboardCommands: {
      ...quickNav("Heading", "heading"), ...quickNav("Landmark", "landmark"), ...quickNav("Link", "link"), ...quickNav("Graphic", "graphic"),
      ...quickNav("List", "list"), ...quickNav("Frame", "frame"), ...quickNav("FormField", "formField"), ...quickNav("Table", "table"),
      ...quickNav("EditField", "editField"), ...quickNav("RadioButton", "radio"),
      reportCurrentFocus: "focus", moveToContainingBrowseModeDocument: "leave", refreshBrowseDocument: "refresh", ...otherCommands,
    } as Record<string, string>,
    perform: async (command: string) => {
      refuse(command);
      state.previous = command;
      // The first row down is the way into the table: a cell is read, and a later row can fail inside it.
      if (command === "row" && state.failsLaterRows) {
        state.rows += 1;
        if (state.rows > 1) throw new Error("the walk timed out");
        return say("row 2, column 1, Price");
      }
      if (command === "focus") {
        const focused = state.focus >= 0 ? tabbable()[state.focus] : elements()[state.caret];
        return say(`${focused?.say ?? "document"}, focused`);
      }
      if (state.echoes.includes(command)) return say("i");
      if (command.endsWith(":formField") && state.formMovesLeft !== null && state.formMovesLeft-- <= 0) return say("i");
      if (command.includes(":")) move(command);
    },
    act: async () => { refuse("act"); state.submitted = true; say("document"); },
    press: async (key: string) => {
      const afterFocus = state.previous === "focus";
      state.previous = key;
      if (state.failEscapeAfterFocus && afterFocus && key === "Escape") {
        state.failEscapeAfterFocus = false;
        throw new Error("the walk timed out");
      }
      refuse(key);
      if (key === "Control+End") state.caret = elements().length;
      if (key === "Control+Home") state.caret = -1;
      if (key === "Escape" && state.escapeSays) say("dialog closed");
      if (key === "Tab") {
        state.tabs += 1;
        if (state.tabs === state.failsTabNumber) throw new Error("the walk timed out");
        state.focus = (state.focus + 1) % tabbable().length;
        say(`${tabbable()[state.focus]!.say}, focused`);
      }
    },
    type: async (text: string) => {
      if (state.fails.includes("type")) throw new Error(`the walk timed out typing ${text}`);
      say(text);
    },
    spokenPhraseLog: async () => [...state.log],
    lastSpokenPhrase: async () => (state.mute ? "" : state.log.at(-1) ?? ""),
  };
  return { URL, state, nvda, tabbable, reset };
});

rs.mock("./capture-setup.ts", () => ({
  // The guidepup adapter as production builds it, over the made-up guidepup.
  nvda: guidepupSession(world.nvda as unknown as GuidepupNvda),
  modeSounds: { count: () => 0, next: async () => null, last: () => null, reported: () => ({ mode: "browse", ageMs: null }) },
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => { world.state.caret = -1; },
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  waitForPageToSettle: async () => undefined,
  refreshBrowseBuffer: async () => undefined,
  refuseForeignWindow: async () => undefined,
  reportedTitle: async () => "A page",
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => {
  const counts = () => ({ heading: 1, landmark: 0, link: 1, graphic: 0, formControl: 3, tabbable: world.tabbable().length });
  const button = { hasFocus: true, crossOrigin: false, tag: "button", type: null, role: null, editable: false };
  const matched = { targetMatch: "matched" };
  return {
    installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["dom"] }),
    currentPageUrl: async () => world.URL, lastResolvedPageUrl: () => null,
    mediaCensus: async () => ({ elements: [] }), formInputCensus: async () => ({ elements: [] }),
    // With `reveals`, the second Tab stop shows one more link than the page had.
    structuralCensus: async () => ({ ...counts(), link: world.state.reveals && world.state.focus >= 1 ? 2 : 1, names: [] }), domCensus: async () => counts(),
    truncatedAnnouncements: () => [], restoreTopDocumentFocus: async () => ({ blurred: true }),
    collectDialogWatch: async () => ({ entries: [], targetMatch: "matched" }),
    installFocusEventLog: async () => ({ installed: true, ...matched }), collectFocusEventLog: async () => ({ events: [], ...matched }),
    resetFocusToDocumentStart: async () => { world.state.focus = -1; return { blurred: true, ...matched }; },
    readOpenDialog: async () => ({ open: false, name: null }), focusIsInsideOpenDialog: async () => false,
    documentTitle: async () => ({ title: world.state.tabFailed && world.state.retitles ? "Another page" : "A page", targetMatch: "matched", candidates: 1 }),
    installSubmitEventLog: async () => ({ installed: false }), collectSubmitEventLog: async () => ({ submits: null }),
    pageExtent: async () => null, navigateExisting: async () => { world.state.caret = -1; world.state.focus = -1; },
    installDialogWatch: async () => ({ installed: true }), installDocumentWatches: async () => ({ installed: true }),
    focusedElementIdentity: async () => ({ inPage: true, identity: `stop ${world.state.focus}`, pageAnswered: true }),
    tabbableCount: async () => world.tabbable().length, bringPageToFront: async () => undefined, calmPage: async () => ({ error: null }),
    waitForScrollToSettle: async () => ({ settled: true, waitedMs: 0 }), msSinceScroll: async () => null,
    installLiveTextLog: async () => undefined, readLiveTexts: async () => [], readLiveTextSnapshot: async () => ({ texts: [], regions: [], changes: world.state.changes, dropped: 0 }),
    openPageSession: () => ({
      evaluate: async () => button, close: () => undefined, onEvent: () => undefined,
      send: async (_method: string, params: { awaitPromise?: boolean; expression?: string }) => ({ result: { value: params.awaitPromise
        ? { scroll: "0,0", focus: button }
        : params.expression?.startsWith("(window.__a11ignCancelKeys") ? true : { installed: true, framesNotWatched: 0 } } }),
    }),
    FOCUS_RESTORE_EXPRESSION: "",
    readLeftPageEvidence: async () => ({ focus: "document", tabbableAfter: 0 }),
    refocusStop: async () => undefined, readDocumentOrigin: async () => null, keepDialogWatchLog: async () => undefined,
  };
});

import type { BreaksFrom, Channel, FieldMoves, PressMarks, PressWalkEnd, Stop } from "./walk-errors.types.ts";
import { createDiagnostics, walkError } from "./capture-pure.ts";
import { navigateByStructureThenAudit, probeFocusReveal, probeRouteChange, recordProbeFailures, walkFieldsToPress } from "./capture-probes.ts";

type Failed = { step: string; message: string };

/** One capture; `failsFrom` names the mark after which `keys` start to break, for a walk that shares its key with an earlier one. */
async function capture(keys: string[], options: Record<string, unknown> = {}, failsFrom?: BreaksFrom) {
  world.reset();
  const [from, broken] = typeof failsFrom === "object" ? [failsFrom.mark, "echoes" as const] : [failsFrom, "fails" as const];
  if (!from) world.state[broken] = keys;
  const diag = createDiagnostics();
  const mark = diag.mark.bind(diag);
  diag.mark = (event, detail) => { mark(event, detail); if (event === from) world.state[broken] = keys; };
  diag.mark("tabbableAtLoad", { count: world.tabbable().length, url: world.URL });
  const result = await navigateByStructureThenAudit({
    deadline: Date.now() + 300_000, diag, checkReadDocument: async () => undefined, probeForms: true, probeFocus: true, ...options,
  });
  const marks = (event: string) => diag.entries.filter((e) => e.event === event) as unknown as Record<string, unknown>[];
  const failed = (channel: string) => (result.observed[channel] as { failed?: Failed } | undefined)?.failed;
  return { ...result, marks, failed };
}

const keptTheError = (failure: Failed | undefined, channel: string) => {
  assert.match(failure?.message ?? "", /the walk timed out/, channel);
  assert.ok(failure!.step.length > 0, `${channel} says at which step`);
};

test("with nothing failing, no channel says `failed`: the control for every test below", async () => {
  const result = await capture([], {
    probeTables: true, probeDialog: true, probeArrows: true, probeTyping: true, probeFocusContext: true, probeFocusReveal: true, probeNavigation: true,
  });
  assert.deepEqual(Object.entries(result.observed).filter(([, o]) => (o as { failed?: unknown }).failed), []);
  assert.ok(result.structure.headings.length > 0, "positive control: the sweeps read the page");
});

test("a sweep's walk", async () => {
  const result = await capture(["next:heading", "previous:heading"]);
  const mark = result.marks("sweep").find((m) => m.type === "heading") as { nextError?: { step: number; message: string } };
  assert.match(mark.nextError!.message, /the walk timed out/);
  assert.equal(typeof mark.nextError!.step, "number");
  keptTheError(result.failed("headings"), "headings");
  assert.equal(result.failed("links"), undefined);
});

test("a sweep whose forward walk alone failed says so, with that direction's error only", async () => {
  const result = await capture(["next:heading"]);
  const mark = result.marks("sweep").find((m) => m.type === "heading")!;
  assert.deepEqual(["prevError" in mark, "nextError" in mark], [false, true]);
  keptTheError(result.failed("headings"), "headings");
  assert.match(result.failed("headings")!.step, /forward/);
  assert.ok(!("swallowed" in mark), "no other key failed");
});

test("a page whose live regions changed is marked, and one with no change is not", async () => {
  assert.deepEqual((await capture([])).marks("liveText"), []);
  world.reset();
  world.state.changes = 4;
  const diag = createDiagnostics();
  await navigateByStructureThenAudit({ deadline: Date.now() + 300_000, diag, checkReadDocument: async () => undefined });
  assert.equal(diag.entries.filter((e) => e.event === "liveText").length, 1);
});

test("the route probe marks the page's live text before its link can replace the document", async () => {
  world.reset();
  world.state.changes = 4;
  const diag = createDiagnostics();
  await probeRouteChange({ interaction: { sweepLog: [] }, deadline: Date.now() + 300_000, diag });
  const events = diag.entries.map((e) => e.event);
  assert.equal(events.filter((event) => event === "liveText").length, 1);
  assert.ok(events.indexOf("liveText") > events.indexOf("routeChange"), "after the link is named, before it is pressed");
});

test("a failed probe with no reason of its own is not observed because of that failure", () => {
  const observed: Record<string, unknown> = {};
  recordProbeFailures({ observed: observed as never, interaction: {}, pressFailed: undefined, walkFailed: { step: "the Tab walk", message: "timed out" },
    walkedStops: 0, formsAsked: false, postSubmitFields: [] });
  assert.match((observed.focusOrder as { why: string }).why, /the Tab walk failed: timed out/);
});

test("an Escape that was answered after its first press failed is the page's answer", async () => {
  world.reset();
  // The Escape that fails is the one straight after a focus report: the dialog probe's first, not an earlier step's.
  Object.assign(world.state, { escapeSays: true, failEscapeAfterFocus: true });
  const diag = createDiagnostics();
  diag.mark("tabbableAtLoad", { count: world.tabbable().length, url: world.URL });
  const result = await navigateByStructureThenAudit({
    deadline: Date.now() + 300_000, diag, checkReadDocument: async () => undefined, probeForms: true, probeFocus: true, probeDialog: true,
  });
  const mark = diag.entries.find((e) => e.event === "dialogEscape") as unknown as { swallowed?: string[] };
  assert.deepEqual(mark.swallowed, ["the walk timed out"]);
  assert.equal((result.observed.dialogEscape as { failed?: Failed } | undefined)?.failed, undefined);
});

test("typed text that failed is named in no message", async () => {
  const result = await capture(["type"], { probeTyping: true });
  keptTheError(result.failed("typedFeedback"), "typedFeedback");
  assert.match(result.failed("typedFeedback")!.message, /typing the text/);
});

test("a link press that failed says what failed", async () => {
  const result = await capture(["act"], { probeNavigation: true });
  keptTheError(result.failed("routeChange"), "routeChange");
  // A11-1105: through guidepup's own adapter, the record says it was not measured too.
  const record = result.interaction.routeChange as { announced: unknown; error: string };
  assert.deepEqual([record.announced, record.error], [null, "not measured: the walk timed out"]);
});

test("a configured form with nothing failing marks no error", async () => {
  const result = await capture([], { formState: { state: "error", submit: "Search", fields: [] } });
  assert.deepEqual(result.marks("configuredFormError"), []);
});

test("the press walk: no budget was spent by presses never made", async () => {
  const result = await capture(["next:formField", "previous:formField"], {}, "focusOrder");
  for (const channel of ["stateChanges", "formChanges", "postSubmitFields"]) keptTheError(result.failed(channel), channel);
  const [budget] = result.marks("activationBudget") as { exhausted: boolean; skipped: number; notReached: number }[];
  assert.deepEqual([budget!.exhausted, budget!.skipped], [false, 0]);
  assert.ok(budget!.notReached > 0);
  assert.match((budget as unknown as { notReachedWhy: string }).notReachedWhy, /walk/);
});

test("the re-read after a submit", async () => {
  const result = await capture(["next:formField", "previous:formField"], {}, "pressWalk");
  assert.ok(result.interaction.formChanges.length > 0, "positive control: a submit was pressed");
  keptTheError(result.failed("postSubmitFields"), "postSubmitFields");
});

test("the table walk", async () => {
  const result = await capture(["next:table", "previous:table"], { probeTables: true });
  keptTheError(result.failed("tableCells"), "tableCells");

  // With nothing spoken at all, no cell was read, so the walk has nothing to be incomplete about.
  world.reset();
  Object.assign(world.state, { fails: ["next:table", "previous:table"], mute: true });
  const silent = await navigateByStructureThenAudit({ deadline: Date.now() + 300_000, diag: createDiagnostics(), checkReadDocument: async () => undefined, probeTables: true });
  assert.equal((silent.observed.tableCells as { asked: boolean }).asked, false);
});

test("a walk's error keeps how many steps it had taken", () => {
  assert.deepEqual(walkError({ stop: "error", steps: 3, error: "timed out" }), { step: 3, message: "timed out" });
});

test("a table's row walk that fails inside the table says so", async () => {
  world.reset();
  world.state.failsLaterRows = true;
  const result = await navigateByStructureThenAudit({ deadline: Date.now() + 300_000, diag: createDiagnostics(), checkReadDocument: async () => undefined, probeTables: true });
  assert.match((result.observed.tableCells as { failed?: Failed }).failed?.step ?? "", /\(row\)/);
});

test("a Tab walk that got round the page although one Tab failed is the page's tab order", async () => {
  world.reset();
  world.state.failsTabNumber = 3;
  const diag = createDiagnostics();
  diag.mark("tabbableAtLoad", { count: world.tabbable().length, url: world.URL });
  const result = await navigateByStructureThenAudit({ deadline: Date.now() + 300_000, diag, checkReadDocument: async () => undefined, probeFocus: true });
  const mark = diag.entries.find((e) => e.event === "focusOrder") as unknown as { stop: string; swallowed?: string[] };
  assert.equal(mark.stop, "cycled", "positive control: the walk got round");
  assert.equal((result.observed.focusOrder as { failed?: Failed }).failed, undefined);
});

test("a title that changed is focusContext's answer, although a Tab failed", async () => {
  world.reset();
  Object.assign(world.state, { failsOnce: ["Tab"], retitles: true });
  const diag = createDiagnostics();
  diag.mark("tabbableAtLoad", { count: world.tabbable().length, url: world.URL });
  const result = await navigateByStructureThenAudit({ deadline: Date.now() + 300_000, diag, checkReadDocument: async () => undefined, probeFocus: true, probeFocusContext: true });
  const mark = diag.entries.find((e) => e.event === "focusContext") as unknown as { titleAfter: string; failed?: Failed };
  assert.equal(result.observed.focusContext && mark.titleAfter, "Another page", JSON.stringify(mark));
});

test("the Tab walk", async () => {
  const result = await capture(["Tab"]);
  keptTheError(result.failed("focusOrder"), "focusOrder");
});

test("a Tab walk that reached stops before a key failed is incomplete, not never asked", () => {
  const observed = { focusOrder: { asked: true } };
  recordProbeFailures({ observed, interaction: {}, pressFailed: undefined, walkFailed: { step: "the Tab walk", message: "timed out" },
    walkedStops: 3, formsAsked: false, postSubmitFields: [] });
  assert.deepEqual(observed.focusOrder, { asked: true, complete: false, failed: { step: "the Tab walk", message: "timed out" } });
});

test("focusContext's and focusReveal's Tabs", async () => {
  const result = await capture(["Tab"], { probeFocusContext: true, probeFocusReveal: true });
  keptTheError(result.failed("focusContext"), "focusContext");
  keptTheError(result.failed("focusReveal"), "focusReveal");
});

test("a Tab that failed before the one that revealed something leaves focusReveal answered", async () => {
  world.reset();
  Object.assign(world.state, { reveals: true, failsOnce: ["Tab"] });
  const diag = createDiagnostics();
  diag.mark("tabbableAtLoad", { count: world.tabbable().length, url: world.URL });
  await probeFocusReveal({ interaction: { sweepLog: [] }, deadline: Date.now() + 60_000, diag });
  const mark = diag.entries.find((e) => e.event === "focusReveal") as unknown as { failed?: Failed; revealedAt: number; swallowed: string[] };
  assert.ok(mark.revealedAt >= 0, JSON.stringify(diag.entries));
  assert.deepEqual([mark.failed, mark.swallowed], [undefined, ["the walk timed out"]]);
});

test("a configured fill's key that fails is kept, without the text", async () => {
  const result = await capture(["type"], { formState: { state: "error", submit: "Search", fields: [{ field: "Name", value: "hunter2" }] } });
  const marked = JSON.stringify(result.marks("configuredFormError"));
  assert.match(marked, /fill/);
  assert.ok(!marked.includes("hunter2"));
  assert.match(marked, /typing the text/);
});

test("typing's and the arrows' landing on their control", async () => {
  const result = await capture(["next:editField", "next:radio"], { probeTyping: true, probeArrows: true });
  keptTheError(result.failed("typedFeedback"), "typedFeedback");
  keptTheError(result.failed("arrowNavigation"), "arrowNavigation");
});

test("the arrows' and Escape's own keys", async () => {
  const result = await capture(["Down", "Right", "Escape"], { probeArrows: true, probeDialog: true });
  keptTheError(result.failed("arrowNavigation"), "arrowNavigation");
  keptTheError(result.failed("dialogEscape"), "dialogEscape");
});

test("route change's walk to the first link", async () => {
  world.reset();
  world.state.fails = ["next:link"];
  const diag = createDiagnostics();
  await probeRouteChange({ interaction: { sweepLog: [], formChanges: [], stateChanges: [], leftSite: null }, deadline: Date.now() + 60_000, diag });
  const mark = diag.entries.find((e) => e.event === "routeChange") as unknown as { failed?: Failed };
  keptTheError(mark.failed, "routeChange");
});

test("a configured form's walk to its named control", async () => {
  const result = await capture(["next:formField", "previous:formField"], { formState: { state: "error", submit: "Search", fields: [{ field: "Name", action: "type", text: "x" }] } }, "formProbe");
  keptTheError(result.failed("formChanges"), "formChanges");
  assert.equal(result.marks("configuredFormError").length, 1);
});

/** What `observed` says of a press walk that ended with `stop`, as `end` describes it. */
async function afterPressWalk(stop: Stop, end: PressWalkEnd = {}) {
  const ending = await pressWalkEnding(stop, end);
  return ending.observed;
}

/** A press walk that ended with `stop`: what it answered, and what `observed` says given what it had done by then (`end`). */
async function pressWalkEnding(stop: Stop, end: PressWalkEnd = {}) {
  const { changes = [], fieldsLeft = true, leftSite = false, formsAsked = false } = end;
  world.reset();
  const pressFailed: NonNullable<Channel["failed"]>[] = [];
  const why = await walkFieldsToPress({
    offer: async () => undefined, stopsAt: Date.now() + 60_000, plan: undefined, diag: createDiagnostics(), trips: { count: 0 } as never,
    ended: () => leftSite, fieldsLeft: () => fieldsLeft, failed: (failure) => { pressFailed.push(failure); },
    walk: (async (...[, context]: Parameters<NonNullable<Parameters<typeof walkFieldsToPress>[0]["walk"]>>) => {
      Object.assign(context.observed ?? {}, { press: { asked: true, complete: false, stop } });
      return [];
    }) as never,
  });
  assert.ok(pressFailed.every(Boolean), "`failed` is told of a failure or not called");
  const observed: Record<string, Channel> = {};
  recordProbeFailures({ observed, interaction: { stateChanges: changes, formChanges: [] }, pressFailed: pressFailed[0], formsAsked, postSubmitFields: [] });
  return { why, observed };
}

const OUR_STOPS = ["focusModeStuck", "browseModeNotEstablished", "placeLost", "silent"];

for (const why of OUR_STOPS) {
  test(`a press walk that ends ${why} with nothing operated says so`, async () => {
    const { stateChanges } = await afterPressWalk({ prev: why, next: "exhausted" });
    assert.deepEqual(stateChanges?.failed, { step: "the press walk, backward", message: `ended early: ${why}` });
    assert.equal(stateChanges?.asked, false);
  });
}

test("a press walk cut short after some presses keeps them, as incomplete", async () => {
  const { stateChanges } = await afterPressWalk({ prev: "exhausted", next: "placeLost" }, { changes: ["pressed"] });
  assert.deepEqual(stateChanges, { asked: true, complete: false, failed: { step: "the press walk, forward", message: "ended early: placeLost" } });
});

test("the clock in one direction does not hide a stop of ours in the other", async () => {
  const { stateChanges } = await afterPressWalk({ prev: "deadline", next: "focusModeStuck" });
  assert.equal(stateChanges?.failed?.message, "ended early: focusModeStuck");
});

test("a press walk that lost nothing, or stopped for the clock, fails no channel", async () => {
  const stopped = { prev: "focusModeStuck", next: "exhausted" };
  assert.deepEqual(await afterPressWalk(stopped, { fieldsLeft: false, formsAsked: true }), {}, "every field had been offered");
  assert.deepEqual(await afterPressWalk(stopped, { leftSite: true, formsAsked: true }), {}, "the page's own doing");
  for (const why of ["deadline", "budget", "cap", "exhausted"]) {
    assert.deepEqual(await afterPressWalk({ prev: why, next: why }, { formsAsked: true }), {}, why);
  }
});

test("a press walk cut short fails the form channels only where probeForms asked for them", async () => {
  const stopped = { prev: "silent", next: "silent" };
  const channels = async (end: PressWalkEnd) => new Set(Object.keys(await afterPressWalk(stopped, end)));
  assert.deepEqual(await channels({}), new Set(["stateChanges"]));
  assert.deepEqual(await channels({ formsAsked: true }), new Set(["formChanges", "postSubmitFields", "stateChanges"]));
});

test("a capture whose press walk is stuck in focus mode does not read as no control changed", async () => {
  const result = await capture(["next:formField", "previous:formField"], {}, { mark: "focusOrder", echoes: true });
  const [mark] = result.marks("pressWalk") as PressMarks[];
  assert.equal(mark?.prevStop, "focusModeStuck", "positive control: the walk stopped on the echo");
  for (const channel of ["stateChanges", "formChanges", "postSubmitFields"]) {
    assert.equal(result.failed(channel)?.message, "ended early: focusModeStuck", channel);
  }
  const [budget] = result.marks("activationBudget") as PressMarks[];
  assert.ok((budget?.notReached ?? 0) > 0);
});

test("a press walk cut short in either direction answers why", async () => {
  const backward = await pressWalkEnding({ prev: "deadline", next: "exhausted" });
  const forward = await pressWalkEnding({ prev: "exhausted", next: "silent" });
  assert.deepEqual([backward.why, forward.why], ["the press walk ended early: deadline", "the press walk ended early: silent"]);
});

/** A capture in which NVDA echoes after `sweep` moves between fields in the sweeps, and after `press` more in the press walk. */
async function stuckAfter({ sweep, press }: FieldMoves) {
  world.reset();
  world.state.formMovesLeft = sweep;
  const diag = createDiagnostics();
  const mark = diag.mark.bind(diag);
  diag.mark = (event, detail) => { mark(event, detail); if (event === "focusOrder") world.state.formMovesLeft = press; };
  diag.mark("tabbableAtLoad", { count: world.tabbable().length, url: world.URL });
  const result = await navigateByStructureThenAudit({
    deadline: Date.now() + 300_000, diag, checkReadDocument: async () => undefined, probeForms: true, probeFocus: true,
  });
  const walked = diag.entries.find((entry) => entry.event === "pressWalk") as unknown as PressMarks;
  assert.equal(walked.prevStop, "focusModeStuck", "positive control: the press walk stopped on the echo");
  return { fields: result.structure.formFields.length, failed: (result.observed.stateChanges as Channel | undefined)?.failed?.message };
}

test("a press walk stuck after a field sweep that was itself stuck says so, although every swept field was offered", async () => {
  assert.deepEqual(await stuckAfter({ sweep: 1, press: 1 }), { fields: 1, failed: "ended early: focusModeStuck" });
});

test("after a whole field sweep, a stuck press walk says so only where a swept field was never offered", async () => {
  assert.deepEqual(await stuckAfter({ sweep: null, press: 3 }), { fields: 3, failed: undefined });
  assert.deepEqual(await stuckAfter({ sweep: null, press: 2 }), { fields: 3, failed: "ended early: focusModeStuck" });
});
