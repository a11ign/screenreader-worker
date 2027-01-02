/**
 * A11-820: a modal open as the capture begins stays open while the page is read. THE REAL CAPTURE SEQUENCE AND PROBES
 * (`captureWithNvda`, `capture-probes.ts`) over a fake NVDA and a fake page: only what needs Windows or CDP is stubbed.
 * The fake NVDA holds the one rule this turns on: an Escape in focus mode is consumed, any other reaches the page and closes
 * the dialog. It asserts nothing about what a real NVDA speaks.
 *
 * The last case drives a real Chromium's native `showModal()` dialog, and skips with its reason where none is installed.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
const realSetImmediate = globalThis.setImmediate; // read before any test fakes it
import { onTestFinished, rs, test } from "@rstest/core";
import assert from "node:assert/strict";

import { captureWithNvda } from "./capture-core.ts";
import { guardedSweepIo } from "./capture-probes.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { FOCUS_DESCRIPTOR_EXPRESSION, focusTypesIntoPage, type FocusDescriptor } from "./browse-mode-guard.ts";
import { DOM_CENSUS_EXPRESSION, FOCUS_RESTORE_EXPRESSION } from "./browser-session.ts" with { rstest: "importActual" };
import { DIALOG_AT_START_EXPRESSION, readDialogAtStart } from "./dialog-at-start.ts";
import { escapeHoldFor } from "./pre-walk-dialog-state.ts";
import { readHiddenDrawer } from "./fixtures/only-item/hidden-drawer.ts";
import { connect, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";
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
    log: [] as string[],
    /** NVDA's own Elements List window: the Escape that closes it never reaches the page. */
    elementsList: false,
    /** A11-913: the page focuses its field at every Control+Home, and takes it back after a blur. */
    pageHoldsField: false,
    /** A11-1117: NVDA plays its focus mode sound at every NVDA+Space, as when it stays in focus mode. */
    stuckInFocus: false,
    /** A11-1117: the mode sounds NVDA played. */
    heard: [] as ("browse" | "focus")[],
    /** A11-1117: what each NVDA+Space was sent with. */
    toggleOptions: [] as unknown[],
    /** A11-1117: NVDA plays no mode sound; `queueHeld`: NVDA+Space cannot be sent. `title` is what NVDA says it is. */
    silent: false,
    queueHeld: false,
    title: "A page",
    navigationFails: false,
    /** A11-1112: a frame is the page's active element until the focus is put back on the page's own document. */
    inFrame: false,
    framesLeft: 0,
    /** A11-1112: the keyboard is in the browser's own controls until the window is brought to the front. */
    keyboardLost: false,
    /** What NVDA says when it is asked what has focus. */
    focused: "Accept, button",
    hiddenDrawer: false,
    /** Every key in order, with where the page stood as NVDA sent it. */
    keys: [] as { key: string; dialog: boolean; reachedPage: boolean }[],
  };
  const press = async (key: string) => {
    const consumed = key === "Escape" && (state.focusMode || state.elementsList);
    state.keys.push({ key, dialog: state.dialog, reachedPage: !consumed });
    if (consumed) { state.focusMode = false; state.elementsList = false; }
    else if (key === "Escape") state.dialog = false;
    if (key === "Tab") state.focus = "button";
    if (key === "Control+Home" && state.pageHoldsField) state.focus = "field";
  };
  const nvda = {
    keyboardCommands: new Proxy({} as Record<string, string>, { get: (_target, name) => String(name) }),
    press,
    perform: async (command: string, options?: { capture?: boolean }) => {
      state.keys.push({ key: command, dialog: state.dialog, reachedPage: false });
      state.elementsList ||= command === "browseModeElementsList";
      if (command === "toggleBetweenBrowseAndFocusMode") {
        if (state.queueHeld) throw new Error("the queue is held");
        state.toggleOptions.push(options);
        state.focusMode = state.stuckInFocus || !state.focusMode;
        if (!state.silent) state.heard.push(state.focusMode ? "focus" : "browse");
      }
      state.log.push(command === "browseModeElementsList" ? "Elements list" : "no next item");
    },
    type: async () => undefined,
    lastSpokenPhrase: async () => state.focused,
    spokenPhraseLog: async () => [...state.log],
  };
  const modeSounds = {
    count: () => state.heard.length,
    next: async (since: number) => (state.heard[since] ? { mode: state.heard[since]!, atMs: 0 } : null),
    last: () => (state.heard.length ? { mode: state.heard.at(-1)!, atMs: 0 } : null),
    reported: () => ({ mode: state.heard.at(-1) ?? "browse", ageMs: null }),
  };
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
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  refuseForeignWindow: async () => undefined,
  waitForPageToSettle: async () => undefined,
  reportedTitle: async () => world.state.title,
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
  waitForDocument: async (diag: { mark: (event: string, info?: object) => void }) => { diag.mark("documentReady", { ok: true }); return "A page"; },
  requestedPageTitle: async () => null,
  recordStartupHealth: async () => undefined,
  readWithRetry: async () => ["A page", "Accept, button"],
  failIfBrowserLost: async () => undefined,
  stopAndCleanup: async () => undefined,
  endCaptureProfile: async () => undefined,
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => {
  const tags = { body: "body", button: "button", field: "input" };
  const evaluate = async (expression: string) => {
    if (expression === FOCUS_DESCRIPTOR_EXPRESSION) return { hasFocus: !world.state.keyboardLost, crossOrigin: false, inFrame: world.state.inFrame, tag: tags[world.state.focus], type: world.state.focus === "field" ? "text" : "", role: "", editable: false };
    if (expression === "performance.timeOrigin") return 1;
    if (expression === "restore-focus" && !world.state.pageHoldsField) world.state.focus = "body";
    return null;
  };
  const census = async () => ({ formControl: 1, link: 0, graphic: 0, heading: 0, landmark: 0, tabbable: 1, openDialog: world.state.dialog ? "consent" : null });
  return {
    installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
    FOCUS_RESTORE_EXPRESSION: "restore-focus",
    restoreTopDocumentFocus: async () => { Object.assign(world.state, { inFrame: false, focus: "body" }); world.state.framesLeft += 1; return { blurred: true }; },
    installFocusEventLog: async () => ({ installed: true }), // a reload that cannot reinstall it failed
    collectFocusEventLog: async () => ({ entries: null, targetMatch: null }),
    mediaCensus: async () => null,
    formInputCensus: async () => null,
    truncatedAnnouncements: async () => [],
    pageExtent: async () => null,
    installLiveTextLog: async () => undefined,
    readLiveTexts: async () => [],
    focusedElementIdentity: async () => ({ inPage: true, identity: "accept", pageAnswered: true }),
    focusIsInsideOpenDialog: async () => world.state.dialog,
    bringPageToFront: async () => { world.state.keyboardLost = false; },
    waitForScrollToSettle: async () => ({ settled: true, waitedMs: 0 }),
    openPageSession: () => ({
      evaluate,
      // `awaitPromise` is the settled focus read before a key (A11-913); the rest is the input watch installing.
      send: async (_method: string, params: { awaitPromise?: boolean }) => ({ result: { value: params.awaitPromise
        ? { scroll: "0,0", focus: await evaluate(FOCUS_DESCRIPTOR_EXPRESSION) }
        : { installed: true, framesNotWatched: 0 } } }),
      onEvent: () => undefined,
      close: () => undefined,
    }),
    enterSealedModal: async () => ({ sealed: false, entered: false, moved: false, name: null, focused: null, why: "no modal seals the page" }),
    readOpenDialog: async () => (world.state.hiddenDrawer ? readHiddenDrawer() : { open: world.state.dialog, name: world.state.dialog ? "consent" : null }),
    domCensus: census,
    structuralCensus: census,
    currentPageUrl: async () => "http://127.0.0.1/",
    calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
    viewportMeasure: async () => ({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 }),
    tabbableCount: async () => 1,
    documentTitle: async () => ({ title: "A page", targetMatch: "matched", candidates: 1 }),
    installDialogWatch: async () => ({ installed: false }),
    readLiveTextSnapshot: async () => null,
    installDocumentWatches: async () => ({ installed: false }),
    collectDialogWatch: async () => ({ entries: null, targetMatch: null }),
    resetFocusToDocumentStart: async () => ({ blurred: false, logSuppressed: false, startMoved: false, scope: "document" }),
    endCaptureUrls: () => undefined, lastResolvedPageUrl: () => null,
    navigateExisting: async () => { if (world.state.navigationFails) throw new Error("navigation timed out"); },
    navigationOutcome: async () => ({ url: "http://127.0.0.1/", status: 200, responseEnd: 1 }),
  };
});
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));

type Mark = { event: string; where?: string; dialog?: string; held?: number; escaped?: boolean; blurred?: boolean; provenBy?: string | null; via?: string; settleWaits?: unknown; wayBack?: { step: string }[] };

async function capture(start: { dialog: boolean; focus: "body" | "button" | "field" }, opts: Record<string, unknown> = {}) {
  Object.assign(world.state, { framesLeft: 0, ...start, focusMode: start.focus === "field", elementsList: false, log: [], keys: [], heard: start.focus === "field" ? ["focus"] : [], toggleOptions: [] });
  const sink: Mark[] = [];
  await captureWithNvda("http://127.0.0.1/", { probeFocus: true, diagnosticsSink: sink, ...opts });
  const sweepKeys = world.state.keys.filter((sent) => sent.key.startsWith("moveTo"));
  const walkStart = world.state.keys.find((sent) => sent.key === "Tab");
  const escapes = world.state.keys.filter((sent) => sent.key === "Escape");
  return { marks: sink, sweepKeys, walkStart, escapes, keys: world.state.keys.map((sent) => sent.key) };
}

test("a dialog open as the capture begins is open at every sweep and at the walk's first Tab", async () => {
  const run = await capture({ dialog: true, focus: "button" });
  assert.ok(run.sweepKeys.length > 0, "the sweeps ran");
  assert.deepEqual(run.sweepKeys.filter((sent) => !sent.dialog).map((sent) => sent.key), []);
  assert.equal(run.walkStart?.dialog, true, "the walk ran, inside the dialog");
  assert.deepEqual(run.escapes, [], `no Escape at all: ${run.keys.join(",")}`);
  const held = run.marks.filter((mark) => mark.event === "escapeHeld");
  assert.equal(held[0]?.where, "firstAnchor");
  assert.equal(held[0]?.dialog, "consent");
  assert.equal(held[0]?.held, 1);
  assert.ok(held.some((mark) => mark.where === "focusOrder"), "the walk's anchor held too");
  assert.equal(world.state.dialog, true);
});

test("with focus in a text field the first Escape is sent and NVDA consumes it; after the blur none reaches the page", async () => {
  const run = await capture({ dialog: true, focus: "field" });
  assert.deepEqual(run.escapes.map((sent) => sent.reachedPage), [false], `keys: ${run.keys.join(",")}`);
  assert.equal(run.walkStart?.dialog, true);
  assert.equal(world.state.dialog, true);
  const check = run.marks.find((mark) => mark.event === "browseModeCheck" && mark.blurred);
  assert.equal(check?.escaped, false, "a held press is not recorded as sent");
});

test("with no dialog at the start every Escape is sent and nothing is marked held", async () => {
  const run = await capture({ dialog: false, focus: "button" });
  assert.equal(run.keys[0], "Escape", "the first anchor presses it");
  assert.equal(run.keys[1], "Control+Home");
  assert.equal(run.marks.filter((mark) => mark.event === "escapeHeld").length, 0);
});

async function captureBesideHiddenDrawer() {
  world.state.hiddenDrawer = true;
  Object.assign(world.nvda, { readingMode: { current: async () => "browse" } });
  onTestFinished(() => { world.state.hiddenDrawer = false; Reflect.deleteProperty(world.nvda, "readingMode"); });
  return capture({ dialog: false, focus: "button" }, { probeFocusReveal: true });
}

test("A11-1250: a banner beside a hidden drawer: no Escape before the page is read, and focusReveal is not held for a dialog", async () => {
  const run = await captureBesideHiddenDrawer();
  assert.equal(run.keys[0], "Control+Home", `the first anchor sends no Escape: ${run.keys.join(",")}`);
  const reveal = run.marks.filter((mark) => mark.event === "focusReveal");
  assert.ok(reveal.length > 0, "focusReveal marked what it did");
  assert.deepEqual(reveal.filter((mark) => JSON.stringify(mark).includes("dialogAtStart")), []);
});

test("probeDialog still presses both of its Escapes on the start dialog", async () => {
  const run = await capture({ dialog: true, focus: "button" }, { probeDialog: true });
  const probeStart = run.walkStart!;
  const after = run.escapes.filter((sent) => world.state.keys.indexOf(sent) > world.state.keys.indexOf(probeStart));
  assert.ok(after.length >= 2, `two deliberate presses: ${run.keys.join(",")}`);
  assert.equal(after[0].dialog, true, "the dialog was still open for the probe to ask about");
  assert.equal(world.state.dialog, false);
});

const EVERY_READING_PROBE = { probeTables: true, probeNavigation: true, probeArrows: true, probeTyping: true, probeFocusContext: true };

test("no probe's restore or anchor presses an Escape that reaches the page, in either probe order", async () => {
  for (const probeOrder of [undefined, "focus-first"]) {
    const run = await capture({ dialog: true, focus: "button" }, { ...EVERY_READING_PROBE, probeOrder });
    assert.deepEqual(run.escapes, [], `${probeOrder ?? "default"}: ${run.keys.join(",")}`);
    assert.equal(world.state.dialog, true);
    const places = new Set(run.marks.filter((mark) => mark.event === "escapeHeld").map((mark) => mark.where));
    for (const where of ["firstAnchor", "focusOrder", "arrowNavLanding", "arrowNav", "typingLanding", "typing", "routeChange", "routeChangeHeadingBefore", "sweep:list"]) {
      assert.ok(places.has(where), `${where} held: ${[...places].join(",")}`);
    }
    if (probeOrder) assert.ok(places.has("establishBrowseMode"), "the remedy between the two probes held");
  }
});

test("up to the Elements List nothing reaches the page; its own two closing presses are left as they were", async () => {
  const run = await capture({ dialog: true, focus: "button" }, { probeElementsList: true });
  const opened = run.keys.indexOf("browseModeElementsList");
  assert.ok(opened > 0, "the list was opened");
  assert.deepEqual(run.keys.slice(0, opened).filter((key) => key === "Escape"), []);
  assert.equal(run.marks.some((mark) => mark.event === "escapeHeld" && mark.where === "elementsList"), true);
  // KNOWN LIMIT: the first closes NVDA's window, the second reaches the page. A list left open wedges the box, so both stay.
  assert.deepEqual(run.escapes.map((sent) => sent.reachedPage), [false, true]);
});

test("a field that takes focus mid-sweep behind the start dialog refuses the sweep's keys: the held Escape leaves NVDA in focus mode", async () => {
  const body: FocusDescriptor = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };
  const run = async (dialog: boolean) => {
    Object.assign(world.state, { dialog, keys: [] });
    const diag = createDiagnostics();
    diag.mark("dialogAtStart", { open: dialog, name: dialog ? "consent" : null });
    let focus: FocusDescriptor = body;
    const sweep = await guardedSweepIo("sweep:headings", diag, {
      readFocus: async () => focus, blur: async () => { focus = body; }, escape: () => world.nvda.press("Escape"),
    });
    assert.equal(await sweep.beforeKey!("headings"), true);
    focus = { ...body, tag: "input", type: "text" };
    return { pressed: await sweep.beforeKey!("headings"), keys: world.state.keys.map((sent) => sent.key) };
  };
  assert.deepEqual(await run(true), { pressed: false, keys: [] });
  assert.deepEqual(await run(false), { pressed: true, keys: ["Escape"] });
});

test("a dialog that takes focus back a frame after the blur still has its Escape held (A11-913)", async () => {
  Object.assign(world.state, { dialog: true, keys: [] });
  const diag = createDiagnostics();
  diag.mark("dialogAtStart", { open: true, name: "consent" });
  const body: FocusDescriptor = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };
  const field: FocusDescriptor = { ...body, tag: "input", type: "text" };
  let focus: FocusDescriptor = body;
  const sweep = await guardedSweepIo("sweep:headings", diag, {
    readFocus: async () => focus,
    // The settled read gives the dialog its frame: the field has focus again by then.
    readSettled: async () => ({ scroll: "0,0", focus: focus === body ? (focus = field) : focus, waitedMs: 0 }),
    blur: async () => { focus = body; }, escape: () => world.nvda.press("Escape"),
  });
  focus = field;
  assert.equal(await sweep.beforeKey!("headings"), false);
  assert.deepEqual(world.state.keys, []);
});

test("a typing probe whose field the page will not let go of is recorded as not asked (A11-913)", async () => {
  world.state.pageHoldsField = true;
  try {
    Object.assign(world.state, { dialog: false, focus: "button", focusMode: false, elementsList: false, log: [], keys: [] });
    const opts: Record<string, unknown> = { probeFocus: true, probeTyping: true };
    const run = await captureWithNvda("http://127.0.0.1/", opts) as unknown as
      { observed: { typedFeedback: { asked: boolean; why?: string } } };
    assert.equal(run.observed.typedFeedback.asked, false);
    assert.match(run.observed.typedFeedback.why ?? "", /pressed no key/);
    assert.equal(world.state.keys.some((sent) => sent.key === "moveToNextEditField"), false);
  } finally { world.state.pageHoldsField = false; }
});

test.skipIf(Boolean(SKIP))("in a real Chromium a trusted Escape closes a showModal() dialog, and the guarded anchor does not", { timeout: 60_000 }, async () => {
  standInTimers.useRealClock();
  standInTimers.useStandInClock("real-pace");
  assert.equal(globalThis.setImmediate, realSetImmediate, "over a real browser the clock is at real pace, never run on");
  const page = `data:text/html,${encodeURIComponent("<h1>Shop</h1><dialog id=consent><button>Accept</button></dialog><script>consent.showModal()</script>")}`;
  const browser = await launch(page);
  const cdp = await connect(browser.port);
  try {
    const open = () => cdp.evaluate("document.getElementById('consent')?.open === true") as Promise<boolean>;
    const press = async (key: string) => {
      const event = { key, code: key, windowsVirtualKeyCode: key === "Escape" ? 27 : 36, modifiers: key === "Escape" ? 0 : 2 };
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    };
    await until("the dialog to open", 10_000, open);
    const hold = escapeHoldFor([{ event: "dialogAtStart", ...readDialogAtStart(await cdp.evaluate(DIALOG_AT_START_EXPRESSION))! }], {
      readOpen: async () => readDialogAtStart(await cdp.evaluate(DIALOG_AT_START_EXPRESSION)),
      readFocus: () => cdp.evaluate(FOCUS_DESCRIPTOR_EXPRESSION),
    }, () => {});
    await anchorWith({ press, settle: async () => undefined }, hold.shouldHold);
    assert.equal(await open(), true, "held: the dialog is still open");
    assert.equal(hold.held(), 1);
    await anchorWith({ press, settle: async () => undefined });
    await until("the unguarded Escape to close it", 5_000, async () => !(await open()));
  } finally {
    cdp.close();
    await browser.stop();
  }
});

test.skipIf(Boolean(SKIP))("in a real Chromium the guard's blur leaves a showModal() dialog's field for the dialog itself, not body", { timeout: 60_000 }, async () => {
  standInTimers.useRealClock();
  standInTimers.useStandInClock("real-pace");
  assert.equal(globalThis.setImmediate, realSetImmediate, "over a real browser the clock is at real pace, never run on");
  const page = `data:text/html,${encodeURIComponent("<h1>Shop</h1><dialog id=signup><h2>Sign up</h2><input autofocus></dialog><script>signup.showModal()</script>")}`;
  const browser = await launch(page);
  const cdp = await connect(browser.port);
  try {
    const focused = () => cdp.evaluate("document.activeElement.id || document.activeElement.tagName") as Promise<string>;
    await until("the field to take focus", 10_000, async () => (await focused()) === "INPUT");
    await cdp.evaluate(FOCUS_RESTORE_EXPRESSION);
    assert.equal(await focused(), "signup");
    assert.equal(focusTypesIntoPage(await cdp.evaluate(FOCUS_DESCRIPTOR_EXPRESSION)), "clear");
    const census = await cdp.evaluate(DOM_CENSUS_EXPRESSION) as { focusFrame: unknown };
    assert.equal(census.focusFrame, null, "a focused <dialog> is not read as a shadow root that cannot be seen into");
  } finally {
    cdp.close();
    await browser.stop();
  }
});

const reset = () => Object.assign(world.state, { dialog: false, focus: "button", focusMode: false, elementsList: false, log: [], keys: [] });

test("a probe whose browse mode NVDA does not prove fails the capture with that fault, before any further key (A11-913)", async () => {
  reset();
  Object.assign(world.state, { stuckInFocus: true, focusMode: true, heard: ["focus"] });
  try {
    const opts: Record<string, unknown> = { probeFocus: true, probeDialog: true, probeTyping: true };
    await assert.rejects(captureWithNvda("http://127.0.0.1/", opts), (error: Error & { code?: string }) => {
      assert.equal(error.code, "browse-mode-not-proven");
      assert.match(error.message, /^after the dialog probe on "Accept, button", NVDA is in focus mode after 3 checks \(focus-mode\)$/);
      return true;
    });
    const keys = world.state.keys.map((sent) => sent.key);
    const last = keys.lastIndexOf("toggleBetweenBrowseAndFocusMode");
    assert.deepEqual(keys.slice(last + 1).filter((key) => key.startsWith("moveTo")), []);
    assert.equal(keys.includes("moveToNextEditField"), false, "the typing probe never started");
  } finally { world.state.stuckInFocus = false; }
});

test("under focus-first the page is loaded again after the typing probe, before the sweeps (A11-913)", async () => {
  world.state.focused = "Name, edit";
  try {
    for (const probeOrder of [undefined, "focus-first"]) {
      reset();
      const run = await capture({ dialog: false, focus: "button" }, { probeArrows: true, probeTyping: true, probeOrder });
      assert.equal(run.marks.find((mark) => mark.event === "arrowNavBrowseRestored")?.provenBy, "modeSound");
      assert.equal(run.marks.filter((mark) => mark.event === "sweepStartReload").length, probeOrder ? 1 : 0, probeOrder ?? "default");
      assert.equal(run.marks.find((mark) => mark.event === "typingBrowseRestored")?.provenBy, "modeSound");
    }
  } finally { world.state.focused = "Accept, button"; }
});

test("a page that cannot be loaded again after the typing probe is not swept, and says so (A11-913)", async () => {
  Object.assign(world.state, { focused: "Name, edit", navigationFails: true });
  try {
    reset();
    const opts: Record<string, unknown> = { probeFocus: true, probeTyping: true, probeOrder: "focus-first" };
    const run = await captureWithNvda("http://127.0.0.1/", opts) as unknown as { observed: { headings: { asked: boolean; why?: string } } };
    assert.equal(run.observed.headings.asked, false);
    assert.match(run.observed.headings.why ?? "", /could not be loaded again after the probes before the sweeps: navigation timed out/);
    assert.equal(world.state.keys.some((sent) => sent.key === "moveToNextHeading" || sent.key === "moveToPreviousHeading"), false);
  } finally { Object.assign(world.state, { focused: "Accept, button", navigationFails: false }); }
});

test("each sweep's mark says what its reads waited for the page (A11-913)", async () => {
  const run = await capture({ dialog: false, focus: "button" });
  const sweeps = run.marks.filter((mark) => mark.event === "sweep");
  assert.ok(sweeps.length > 0, "the sweeps ran");
  assert.deepEqual(sweeps.filter((mark) => !mark.settleWaits), []);
});

// A11-1112: the live wiring of the way back. The focus is in a frame as the capture begins.
const restoredAt = (run: Awaited<ReturnType<typeof capture>>, probe: string) => run.marks.find((mark) => mark.event === `${probe}BrowseRestored`)!;
const stepsOf = (mark: Mark) => mark.wayBack?.map((taken) => taken.step);

async function capturedInFrame(inFrame: boolean, opts: Record<string, unknown>) {
  world.state.inFrame = inFrame;
  try { return await capture({ dialog: false, focus: "button" }, opts); } finally { world.state.inFrame = false; }
}

test("a probe that only anchors proves browse mode when a frame has the focus, and leaves the frame first", async () => {
  const run = await capturedInFrame(true, { probeFocusContext: true });
  const mark = restoredAt(run, "focusContext");
  assert.equal(mark.provenBy, "lastModeSound");
  assert.deepEqual(world.state.toggleOptions, [], "NVDA had said browse mode: not pressed");
  assert.deepEqual(stepsOf(mark), ["leaveFrame"]);
  assert.equal(world.state.framesLeft, 1);
});

test("a probe that only anchors does no more than that on a page with no frame", async () => {
  const run = await capturedInFrame(false, { probeFocusContext: true });
  const mark: Mark & { atMs?: number } = { ...restoredAt(run, "focusContext") };
  delete mark.atMs;
  assert.deepEqual(mark, { event: "focusContextBrowseRestored", via: "anchorToTop" });
  assert.equal(world.state.framesLeft, 0);
});

test("the dialog probe leaves the frame", async () => {
  const run = await capturedInFrame(true, { probeDialog: true });
  assert.deepEqual(stepsOf(restoredAt(run, "dialogEscape")), ["leaveFrame"]);
});

test("a probe that only anchors proves browse mode when the page does not hold the keyboard", async () => {
  world.state.keyboardLost = true;
  try {
    const run = await capture({ dialog: false, focus: "button" }, { probeFocusContext: true });
    assert.ok(run.marks.some((mark) => mark.event === "focusContextBrowseRestored" && mark.provenBy === "lastModeSound"));
  } finally { world.state.keyboardLost = false; }
});

// A11-1117: the live wiring of the question.
test("a page that focuses its field at every load is never loaded again, and no key waits for NVDA to stop speaking", async () => {
  world.state.pageHoldsField = true;
  try {
    const run = await capture({ dialog: false, focus: "field" }, { probeDialog: true });
    // The field focused again after the anchor is asked about again, and by then NVDA had said browse mode.
    assert.equal(restoredAt(run, "dialogEscape").provenBy, "lastModeSound");
    assert.equal(run.keys.includes("refreshBrowseDocument"), false);
    assert.ok(world.state.toggleOptions.length > 0);
    assert.deepEqual(world.state.toggleOptions.filter((options) => (options as { capture?: boolean } | undefined)?.capture !== false), []);
  } finally { world.state.pageHoldsField = false; }
});

test("a probe that only anchors, and that NVDA does not prove, fails the capture naming that probe", async () => {
  Object.assign(world.state, { inFrame: true, stuckInFocus: true });
  try {
    await assert.rejects(capture({ dialog: false, focus: "field" }, { probeFocusContext: true }),
      { code: "browse-mode-not-proven", message: /^after the focusContext probe on no field, / });
  } finally { Object.assign(world.state, { inFrame: false, stuckInFocus: false }); }
});

// A11-1117: with no title NVDA is mute, unless it was never asked: a held queue lets no title be heard either.
test("two silent presses and no title are screen-reader-mute; a key that could not be sent is not", async () => {
  const restore = () => capture({ dialog: false, focus: "field" }, { probeDialog: true });
  Object.assign(world.state, { title: "", silent: true });
  try {
    await assert.rejects(restore(), { code: "screen-reader-mute" });
    Object.assign(world.state, { silent: false, queueHeld: true });
    await assert.rejects(restore(), { code: "browse-mode-not-proven", message: /\(not-asked\): the queue is held$/ });
  } finally { Object.assign(world.state, { title: "A page", silent: false, queueHeld: false }); }
});
