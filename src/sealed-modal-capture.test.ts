/**
 * A11-819: a page a modal seals is read from inside it. THE REAL CAPTURE SEQUENCE AND PROBES over a fake NVDA and a fake
 * page, as `start-dialog-stays-open.test.ts` does it: only what needs Windows or CDP is stubbed. `enterSealedModal` is
 * faked here and driven in a real Chromium in `sealed-modal-chromium.test.ts`. It asserts nothing about what NVDA speaks.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { captureWithNvda } from "./capture-core.ts";
import { guardedSweepIo } from "./capture-probes.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { faultCode } from "./capture-faults.ts";
import { FOCUS_DESCRIPTOR_EXPRESSION, type FocusDescriptor } from "./browse-mode-guard.ts";
import { anchorWith } from "./capture-setup.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => {
  // A port nothing listens on, so a browser read this file does not stub fails at once rather than finding a browser.
  process.env.A11Y_CDP_PORT = "1";
  type Focus = "body" | "button" | "field";
  const state = {
    dialog: false,
    focus: "button" as Focus,
    /** NVDA's focus mode: on while the capture begins with focus in a field. */
    focusMode: false,
    /** A11-1117: the mode sounds NVDA played. */
    heard: [] as ("browse" | "focus")[],
    log: [] as string[],
    /** NVDA's own Elements List window: the Escape that closes it never reaches the page. */
    elementsList: false,
    /** Every key in order, with where the page stood as NVDA sent it. `inside`: DOM focus was in the modal. */
    keys: [] as { key: string; dialog: boolean; reachedPage: boolean; inside: boolean }[],
    /** Whether the open dialog seals the page, and where DOM focus is. */
    sealed: true,
    inside: false,
    /** The entry cannot put focus inside. */
    entryFails: false,
    /** The entry works once; every later one fails. */
    reentryFails: false,
    /** The hold cannot read the page. */
    pageUnreadable: false,
    /** Every quick-navigation key is typed: NVDA echoes it. */
    echo: false,
    /** Headings the census counts. */
    headings: 0,
    /** Every Tab leaves the page at once, so the walk records no stop. */
    emptyWalk: false,
    /** Elements Tab can reach, apart from the 1 the walk's selector matches (A11-892). */
    tabStops: 1,
    /** The page's own title, where the navigation landed, and what the browser says the page holds (A11-1076). */
    pageTitle: null as string | null,
    landed: null as string | null,
    content: null as object | null,
    /** What the read-through returns. */
    transcript: ["A page", "Accept, button"],
    /** NVDA+F5 reaches the browser, which replaces the document. */
    keyReloads: false,
    /** The order of the steps around the entry. */
    steps: [] as string[],
  };
  const press = async (key: string) => {
    const consumed = key === "Escape" && (state.focusMode || state.elementsList);
    state.keys.push({ key, dialog: state.dialog, reachedPage: !consumed, inside: state.inside });
    if (key === "Control+Home") state.steps.push("anchor");
    if (consumed) { state.focusMode = false; state.elementsList = false; }
    else if (key === "Escape") state.dialog = false;
    if (key === "Tab") { state.focus = "button"; state.inside = false; } // out of the dialog, as a walk past its last control leaves it
  };
  const nvda = {
    keyboardCommands: new Proxy({} as Record<string, string>, { get: (_target, name) => String(name) }),
    press,
    perform: async (command: string) => {
      state.keys.push({ key: command, dialog: state.dialog, reachedPage: false, inside: state.inside });
      state.elementsList ||= command === "browseModeElementsList";
      if (command === "toggleBetweenBrowseAndFocusMode") {
        state.focusMode = !state.focusMode;
        state.heard.push(state.focusMode ? "focus" : "browse");
      }
      // A11-913: NVDA answers NVDA+F5 in browse mode only.
      const heard = command === "refreshBrowseDocument" && !state.focusMode ? "Refreshed" : state.echo ? "h" : "no next item";
      state.log.push(command === "browseModeElementsList" ? "Elements list" : heard);
    },
    type: async () => undefined,
    lastSpokenPhrase: async () => "Accept, button",
    spokenPhraseLog: async () => [...state.log],
  };
  const sound = (index: number) => (state.heard[index] ? { mode: state.heard[index]!, atMs: 0 } : null);
  const modeSounds = { count: () => state.heard.length, next: async (since: number) => sound(since), last: () => sound(state.heard.length - 1),
    reported: () => ({ mode: state.heard.at(-1) ?? "browse", ageMs: null }) };
  return { state, nvda, modeSounds };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: world.nvda,
  modeSounds: world.modeSounds,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: (hold?: () => Promise<boolean>) => anchorWith({ press: (key) => world.nvda.press(key), settle: async () => undefined }, hold),
  markBufferQuiet: async () => undefined,
  markDocumentFocus: async () => undefined,
  waitForSpeechQuiet: async (label: string) => { if (label.startsWith("sealedModal")) world.state.steps.push(label); return { quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }; },
  refreshBrowseBuffer: async () => { world.state.steps.push("buffer"); return { documentReplaced: world.state.keyReloads }; },
  refuseForeignWindow: async () => undefined,
  waitForPageToSettle: async () => undefined,
  reportedTitle: async () => "A page",
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async () => ({}),
  openFrozenPage: async () => ({ browser: {}, guard: null }),
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  focusBrowserWindow: async () => undefined,
  startScreenReader: async () => false,
  ensureSpeechChannel: async () => undefined,
  resetSpeechLogs: async () => undefined,
  waitForDocument: async (diag: { mark: (event: string, info?: object) => void }) => { diag.mark("documentReady", { ok: true }); world.state.steps.push("document"); return "A page"; },
  requestedPageTitle: async () => world.state.pageTitle,
  recordStartupHealth: async () => undefined,
  readWithRetry: async () => world.state.transcript,
  failIfBrowserLost: async () => undefined,
  stopAndCleanup: async () => undefined,
  endCaptureProfile: async () => undefined,
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => {
  const tags = { body: "body", button: "button", field: "input" };
  const evaluate = async (expression: string) => {
    if (expression === FOCUS_DESCRIPTOR_EXPRESSION) return { hasFocus: true, crossOrigin: false, tag: tags[world.state.focus], type: world.state.focus === "field" ? "text" : "", role: "", editable: false };
    if (expression === "restore-focus") world.state.focus = "body";
    return null;
  };
  const census = async () => ({ formControl: 1, link: 0, graphic: 0, heading: world.state.headings, landmark: 0, tabbable: 1, openDialog: world.state.dialog ? "consent" : null });
  return {
    installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
    FOCUS_RESTORE_EXPRESSION: "restore-focus",
    installFocusEventLog: async () => { world.state.steps.push("listener"); return { installed: false }; },
    enterSealedModal: async () => {
      const s = world.state;
      s.steps.push("entry");
      if (!s.dialog || !s.sealed) return { sealed: false, entered: false, moved: false, name: null, focused: null, why: "no modal seals the page" };
      if (s.entryFails || (s.reentryFails && s.steps.filter((step) => step === "entry").length > 1)) return { sealed: true, entered: false, moved: false, name: "consent", focused: "body", why: "nothing in the modal took focus" };
      const moved = !s.inside || s.focus === "field";
      Object.assign(s, { inside: true, focus: "button", focusMode: false }); // NVDA leaves focus mode as focus leaves the field
      return { sealed: true, entered: true, moved, name: "consent", focused: "button Accept", why: "focus was moved inside" };
    },
    collectFocusEventLog: async () => ({ entries: null, targetMatch: null }),
    mediaCensus: async () => null,
    formInputCensus: async () => null,
    truncatedAnnouncements: async () => [],
    pageExtent: async () => null,
    installLiveTextLog: async () => undefined,
    readLiveTexts: async () => [],
    focusedElementIdentity: async () => ({ inPage: !world.state.emptyWalk, identity: world.state.emptyWalk ? null : "accept", pageAnswered: true }),
    focusIsInsideOpenDialog: async () => world.state.dialog,
    bringPageToFront: async () => undefined,
    waitForScrollToSettle: async () => ({ settled: true, waitedMs: 0 }),
    openPageSession: () => ({
      evaluate,
      // `awaitPromise` is the settled focus read before a key (A11-913), a `__a11ignCancelKeys` expression arms or
      // disarms the key listener (A11-915), and the rest is the input watch installing.
      send: async (_method: string, params: { awaitPromise?: boolean; expression?: string }) => ({ result: { value: params.awaitPromise
        ? { scroll: "0,0", focus: await evaluate(FOCUS_DESCRIPTOR_EXPRESSION) }
        : params.expression?.startsWith("(window.__a11ignCancelKeys") ? true : { installed: true, framesNotWatched: 0 } } }),
      onEvent: () => undefined,
      close: () => undefined,
    }),
    readOpenDialog: async () => world.state.pageUnreadable && world.state.steps.includes("entry") ? null : ({ open: world.state.dialog, name: world.state.dialog ? "consent" : null }),
    domCensus: census,
    structuralCensus: census,
    currentPageUrl: async () => "http://127.0.0.1/",
    calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
    viewportMeasure: async () => ({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 }),
    tabbableCount: async () => 1,
    tabStopCount: async () => world.state.tabStops,
    documentTitle: async () => ({ title: "A page", targetMatch: "matched", candidates: 1 }),
    installDialogWatch: async () => ({ installed: false }),
    readLiveTextSnapshot: async () => null,
    installDocumentWatches: async () => ({ installed: false }),
    collectDialogWatch: async () => ({ entries: null, targetMatch: null }),
    resetFocusToDocumentStart: async () => ({ blurred: false, logSuppressed: false, startMoved: false, scope: "document" }),
    endCaptureUrls: () => undefined, lastResolvedPageUrl: () => world.state.landed, readPageContent: async () => world.state.content,
    navigationOutcome: async () => ({ url: "http://127.0.0.1/", status: 200, responseEnd: 1 }),
  };
});
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));

type Mark = { event: string; [key: string]: unknown };
type Observed = Record<string, { asked: boolean; complete?: boolean; why?: string; insideModal?: string; heldBy?: string; stop?: { next: string } }>;

const EVERY_PROBE = {
  probeForms: true, probeTables: true, probeFocus: true, probeNavigation: true, probeElementsList: true,
  probeDialog: true, probeArrows: true, probeTyping: true, probeFocusContext: true, probeFocusReveal: true,
};
const FORM = { state: "signed up", submit: "Send", open: "Sign up", fields: [{ field: "Email", value: "a@b.example" }] };
const PRESSING = ["Escape", "Enter", "Space"];

async function capture(world_: Partial<typeof world.state> = {}, opts: Record<string, unknown> = EVERY_PROBE) {
  Object.assign(world.state, {
    dialog: true, sealed: true, inside: false, focus: "body", entryFails: false, reentryFails: false, pageUnreadable: false, echo: false,
    headings: 0, emptyWalk: false, tabStops: 1, keyReloads: false, steps: [], log: [], keys: [], heard: [], elementsList: false, pageTitle: null, landed: null, content: null, transcript: ["A page", "Accept, button"], ...world_,
  });
  world.state.focusMode = world.state.focus === "field";
  const marks: Mark[] = [];
  const result = await captureWithNvda("http://127.0.0.1/", { ...opts, diagnosticsSink: marks });
  const keys = world.state.keys.map((sent) => sent.key);
  const sweeps = world.state.keys.filter((sent) => sent.key.startsWith("moveTo") && sent.key !== "moveToContainingBrowseModeDocument");
  return { marks, keys, sweeps, observed: result.observed as unknown as Observed, pressed: keys.filter((key) => PRESSING.includes(key)) };
}

const marksOf = (marks: Mark[], event: string) => marks.filter((mark) => mark.event === event);

test("a sealed capture with every probe on sends no Escape, Enter or Space, and the dialog stays open", async () => {
  const run = await capture();
  assert.ok(run.sweeps.length > 0 && run.keys.includes("Tab"), "the sweeps and the walk ran");
  assert.deepEqual(run.pressed, [], run.keys.join(","));
  assert.ok(!run.keys.includes("browseModeElementsList"), "the Elements List is closed with Escape, so it is not opened");
  assert.equal(world.state.dialog, true);
  assert.match(String(marksOf(run.marks, "elementsList")[0]?.skipped), /"consent" seals the page/);
  assert.equal(marksOf(run.marks, "focusReveal")[0]?.skipped, "dialogAtStart");
});

test("a sealed capture with a configured form presses nothing either, and says the form was not run", async () => {
  const run = await capture({}, { ...EVERY_PROBE, probeForms: false, formState: FORM });
  assert.deepEqual(run.pressed, [], run.keys.join(","));
  assert.match(String(run.observed.formChanges.why), /seals the page/);
  assert.match(String(run.observed.postSubmitFields.why), /seals the page/);
});

test("every step a sealed capture was asked for and did not run is asked: false with one reason naming the modal", async () => {
  const { observed } = await capture();
  const channels = ["stateChanges", "formChanges", "postSubmitFields", "dialogEscape", "arrowNavigation", "typedFeedback", "routeChange"];
  assert.deepEqual(channels.map((channel) => observed[channel].asked), channels.map(() => false));
  assert.deepEqual([...new Set(channels.map((channel) => observed[channel].why))],
    ['not run: the modal "consent" seals the page, and no key or control in it is pressed']);
});

test("a channel nobody asked for keeps its own reason on a sealed capture", async () => {
  const { observed } = await capture({}, { probeFocus: true });
  assert.match(String(observed.dialogEscape.why), /opt-in/);
});

test("with focus starting in a text field, and with a page the hold cannot read, still nothing is pressed", async () => {
  for (const start of [{ focus: "field" as const }, { pageUnreadable: true }]) {
    const run = await capture(start);
    assert.deepEqual(run.pressed, [], `${JSON.stringify(start)}: ${run.keys.join(",")}`);
  }
});

test("the entry comes after the document is named and before the listener, the buffer refresh and the first anchor", async () => {
  await capture();
  assert.deepEqual(world.state.steps.slice(0, 6), ["document", "entry", "sealedModalSettle", "listener", "buffer", "anchor"]);
});

test("every capture marks sealedModal once, after dialogAtStart", async () => {
  for (const dialog of [true, false]) {
    const { marks } = await capture({ dialog });
    assert.equal(marksOf(marks, "sealedModal").length, 1);
    assert.ok(marks.findIndex((m) => m.event === "sealedModal") > marks.findIndex((m) => m.event === "dialogAtStart"));
  }
});

test("a sweep that runs out inside the modal is incomplete and names it, and the transcript and the walk say so too", async () => {
  const { observed } = await capture();
  for (const channel of ["headings", "landmarks", "formFields", "links", "lists", "frames", "graphics"]) {
    const { complete, insideModal, heldBy, stop } = observed[channel];
    assert.deepEqual({ complete, insideModal, heldBy, next: stop?.next }, { complete: false, insideModal: "consent", heldBy: "consent", next: "exhausted" }, channel);
  }
  assert.deepEqual(observed.transcript, { asked: true, complete: false, insideModal: "consent", heldBy: "consent" });
  assert.equal(observed.focusOrder.insideModal, "consent");
  assert.equal(observed.tableCells.insideModal, "consent");
});

test("under focus-first, where the walk has left the dialog, each sweep starts inside it again", async () => {
  const run = await capture({}, { probeFocus: true, probeOrder: "focus-first" });
  assert.ok(run.keys.indexOf("Tab") < run.keys.indexOf(run.sweeps[0].key), "the walk ran first");
  assert.deepEqual(run.sweeps.filter((sent) => !sent.inside), []);
});

test("a sweep that hears its own key sends no remedy Escape and ends focusModeStuck", async () => {
  const run = await capture({ echo: true }, {});
  assert.deepEqual(run.pressed, []);
  assert.equal(run.observed.headings.stop?.next, "focusModeStuck");
});

test("a field that takes focus mid-sweep on a sealed capture refuses the sweep's keys, pressing nothing", async () => {
  Object.assign(world.state, { dialog: true, sealed: true, inside: false, entryFails: false, pageUnreadable: false, keys: [], steps: [] });
  const body: FocusDescriptor = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };
  const diag = createDiagnostics();
  diag.mark("dialogAtStart", { open: true, name: "consent" });
  diag.mark("sealedModal", { sealed: true, entered: true, name: "consent" });
  let focus: FocusDescriptor = body;
  const sweep = await guardedSweepIo("sweep:headings", diag, {
    readFocus: async () => focus, blur: async () => { focus = body; }, escape: () => world.nvda.press("Escape"),
  });
  focus = { ...body, tag: "input", type: "text" };
  assert.equal(await sweep.beforeKey!("headings"), false);
  assert.deepEqual(world.state.keys, []);
});

test("a modal gone when the sweeps start: they read what is there and name no modal", async () => {
  Object.assign(world.state, { dialog: false, sealed: true, keys: [], steps: [] });
  const diag = createDiagnostics();
  diag.mark("sealedModal", { sealed: true, entered: true, name: "consent" });
  const sweep = await guardedSweepIo("sweep:headings", diag, {
    readFocus: async () => ({ hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false }),
    blur: async () => undefined, escape: () => world.nvda.press("Escape"),
  });
  assert.equal(sweep.modal, null);
});

test("a sweep whose re-entry failed is incomplete and held by the modal, and does not say it started inside", async () => {
  const { observed } = await capture({ reentryFails: true }, {});
  const { complete, heldBy, insideModal } = observed.headings;
  assert.deepEqual({ complete, heldBy, insideModal }, { complete: false, heldBy: "consent", insideModal: undefined });
});

test("a capture that is not sealed presses as before, also with an aria-modal dialog over a live page", async () => {
  for (const dialog of [true, false]) {
    const run = await capture({ dialog, sealed: false, focus: "button" });
    assert.ok(run.pressed.includes("Escape"), `dialog ${dialog}: ${run.keys.join(",")}`);
    assert.ok(run.keys.includes("browseModeElementsList"));
    assert.equal(marksOf(run.marks, "sealedModalReentry").length, 0);
    assert.equal(run.observed.headings.insideModal, undefined);
    assert.equal(run.observed.transcript, undefined);
    assert.equal(run.observed.stateChanges, undefined);
    assert.equal(run.observed.routeChange.asked, true);
  }
});

test("after a failed entry, an empty structure still fails the capture", async () => {
  await assert.rejects(capture({ entryFails: true, headings: 2 }, {}), { code: "structure-sweeps-skipped" });
});

test("an empty walk's reason asks what Tab can reach, not what the walk's selector matches (A11-892)", async () => {
  const reasonWith = async (tabStops: number) => {
    const { marks } = await capture({ dialog: false, emptyWalk: true, tabStops }, { probeFocus: true });
    const [walk] = marksOf(marks, "focusOrder");
    assert.deepEqual([walk.stops, walk.tabbableAtStart], [0, 1], "an empty walk on a page the selector matches once");
    return walk.emptyReason;
  };
  assert.equal(await reasonWith(0), "no-tabbable");
  assert.notEqual(await reasonWith(1), "no-tabbable");
});

test("the capture itself refuses a transcript of only blank lines (A11-903)", async () => {
  await assert.rejects(capture({ transcript: ["blank", "blank"] }, {}), { code: "read-only-blank" });
});

test("a refresh key that replaced the document at the first anchor gets the focus listener and dialog watch back (A11-943)", async () => {
  const installs = async (keyReloads: boolean) => {
    const { marks } = await capture({ dialog: false, keyReloads }, { probeFocus: false });
    return marksOf(marks, "dialogWatchInstall").length;
  };
  assert.deepEqual([await installs(false), await installs(true)], [1, 2]);
});

// A11-1076. The default world's page content is unreadable (this file's `browser-session.ts` stub), as a browser that
// cannot say is: an empty read fails all the same, and before the structure check names the headings.
for (const headings of [0, 2]) {
  test(`an empty read with no dialog and ${headings} headings fails as page-not-read (A11-1076)`, async () => {
    await assert.rejects(() => capture({ dialog: false, headings, transcript: [] }), (error: Error) => faultCode(error) === "page-not-read");
  });
}

test("the capture's gate is given the requested address, the landed one and the browser's answer (A11-1076)", async () => {
  const content = { readyState: "loading", drawn: false, readable: false };
  for (const [line, landed] of [["http: slash slash 127.0.0.1 slash", null], ["http: slash slash 127.0.0.1 slash there", "http://127.0.0.1/there"]]) {
    await assert.rejects(() => capture({ dialog: false, transcript: [line!], landed, content }),
      (error: Error) => faultCode(error) === "page-never-drew", String(line));
  }
});

test("the capture's gate is given the page's own title (A11-1076)", async () => {
  // This world's window title is empty, so a title line is told by the document's title alone.
  const content = { readyState: "complete", drawn: true, readable: true };
  await assert.rejects(() => capture({ dialog: false, transcript: ["Shop", "blank"], pageTitle: "Shop", content }),
    (error: Error) => faultCode(error) === "page-not-read");
});
