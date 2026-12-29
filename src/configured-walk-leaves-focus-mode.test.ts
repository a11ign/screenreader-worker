/**
 * THE CONFIGURED PASS LEAVES FOCUS MODE THE WAY IT ENTERED IT (A11-773, A11-852).
 *
 * `runConfiguredForm` with its real walks, fill and input watch; the screen reader and the browser are fake. NVDA's
 * mode is `fixtures/nvda-mode-model.ts`, so this proves which keys are sent, not what a real NVDA announces. The four
 * page shapes are `fixtures/escape-closes-panel/`.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { setHoldingTimers } from "./held-timers.ts";
import { installInputWatch, runConfiguredForm } from "./capture-probes.ts";
import { createNvdaModeModel } from "./fixtures/nvda-mode-model.ts";

const SITE = "https://search.example/";

type Element = "body" | "opener" | "q" | "exact" | "submit";

const page = rs.hoisted(() => {
  const state = {
    model: null as null | ReturnType<typeof import("./fixtures/nvda-mode-model.ts").createNvdaModeModel>,
    open: false, cursor: -1, focus: "body" as Element, checked: false, submitted: false, origin: 1,
    closesOnEscape: false, focusOnOpen: false, focusLate: false, failToggle: false, exitDoesNothing: false,
    fillReplacesDocument: false, toggles: 0, escapesAtPage: 0, escapesTaken: 0, typed: [] as string[], log: [] as string[],
    emitInput: (() => undefined) as (data: string) => void,
    keyBounds: [] as [string, number][],
  };
  const controls = (): { element: Element; say: string }[] => [
    { element: "opener", say: `Show search, button, ${state.open ? "expanded" : "collapsed"}` },
    ...(state.open ? [
      { element: "q" as const, say: "Search the site, edit, blank" },
      { element: "exact" as const, say: `Exact match, check box, ${state.checked ? "checked" : "not checked"}` },
      { element: "submit" as const, say: "Search, button" },
    ] : []),
  ];
  const moveFocus = (element: Element) => {
    state.focus = element;
    if (element === "q") state.model?.focusEditable();
  };
  const nvda = {
    keyboardCommands: { moveToNextFormField: "next", reportCurrentFocus: "focus", toggleBetweenBrowseAndFocusMode: "mode" },
    perform: async (command: string) => {
      if (command === "next") {
        if (state.model?.quickNav() === "typed") { state.emitInput("f"); return; }
        state.cursor = (state.cursor + 1) % controls().length;
        state.log.push(controls()[state.cursor].say);
      }
      if (command === "focus") state.log.push(controls()[state.cursor].say.replace("button, ", "button, focused, "));
      if (command === "mode") {
        state.toggles += 1;
        if (state.failToggle) throw new Error("toggle timed out");
        if (state.exitDoesNothing && state.model?.inFocusMode()) return;
        state.model?.toggle();
        if (state.model?.inFocusMode()) state.focus = controls()[state.cursor].element;
      }
    },
    act: async () => {
      const { element } = controls()[state.cursor];
      state.focus = element;
      if (element === "opener") {
        state.open = !state.open;
        if (state.open && state.focusOnOpen) moveFocus("q");
        state.log.push(state.open ? "expanded" : "collapsed");
      } else { state.submitted = true; state.log.push("submitted"); }
    },
    // The promise names its key, so `withTimeout` can record what bound the key was given.
    press: (key: string) => Object.assign((async () => {
      if (key === "Space") state.checked = !state.checked;
      if (key !== "Escape") return;
      if (state.model?.escape() === "taken") { state.escapesTaken += 1; return; }
      state.escapesAtPage += 1;
      if (state.closesOnEscape && state.open) { state.open = false; state.focus = state.focusOnOpen ? "opener" : "body"; }
    })(), { key }),
    type: async (text: string) => {
      state.typed.push(text);
      if (state.fillReplacesDocument) { state.origin += 1; state.model?.reset(); state.focus = "body"; }
    },
    spokenPhraseLog: async () => [...state.log],
    lastSpokenPhrase: async () => state.log.at(-1) ?? "",
  };
  return { state, nvda, moveFocus };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: page.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T> & { key?: string }, ms: number) => {
    if (promise.key) page.state.keyBounds.push([promise.key, ms]);
    return promise;
  },
  errMsg: (error: Error) => error.message,
  anchorToTop: async (holdEscape?: () => Promise<boolean>) => {
    if (!(await holdEscape?.())) await page.nvda.press("Escape");
    page.state.cursor = -1;
  },
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 10,
}));

rs.mock("./browser-session.ts", () => {
  const described = (tag: string, type: string | null) => ({ hasFocus: true, crossOrigin: false, tag, type, role: null, editable: false });
  const elements = { body: described("body", null), opener: described("button", null), q: described("input", "text"), exact: described("input", "checkbox"), submit: described("button", null) };
  const nodeIds = { body: 1, opener: 2, q: 3, exact: 4, submit: 5 };
  return {
    installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
    currentPageUrl: async () => {
      if (page.state.focusLate && page.state.open) { page.state.focusLate = false; page.moveFocus("q"); }
      return SITE;
    },
    installSubmitEventLog: async () => ({ installed: false }),
    collectSubmitEventLog: async () => ({ submits: null }),
    openPageSession: () => ({
      evaluate: async (expression: string) => (expression === "performance.timeOrigin" ? page.state.origin : elements[page.state.focus]),
      close: () => undefined,
      onEvent: (listener: (method: string, params: unknown) => void) => {
        // The binding's event, as the page's input listener sends it.
        page.state.emitInput = (data) => listener("Runtime.bindingCalled", {
          name: "__a11ignInput", payload: JSON.stringify({ field: "input[text] q", frame: "main", event: "input", inputType: "insertText", data }),
        });
      },
      send: async (method: string, params: { expression?: string; objectId?: string; returnByValue?: boolean }) => {
        if (method === "Runtime.evaluate") {
          return params.returnByValue ? { result: { value: { installed: true, framesNotWatched: 0 } } } : { result: { objectId: page.state.focus } };
        }
        if (method === "Accessibility.getPartialAXTree") {
          return { nodes: [{ backendDOMNodeId: nodeIds[params.objectId as Element] }] };
        }
        return {};
      },
    }),
  };
});

const FIELDS = [{ field: "Search the site", value: "kites" }, { field: "Exact match", check: true }];

async function pass(over: Partial<typeof page.state> & { fields?: typeof FIELDS; postSubmitRead?: boolean; opener?: string | null } = {}) {
  const { fields = FIELDS, postSubmitRead = true, opener = "Show search", ...shape } = over;
  const model = createNvdaModeModel();
  Object.assign(page.state, {
    model, open: false, cursor: -1, focus: "body", checked: false, submitted: false, origin: 1, closesOnEscape: false,
    focusOnOpen: false, focusLate: false, failToggle: false, exitDoesNothing: false, fillReplacesDocument: false,
    toggles: 0, escapesAtPage: 0, escapesTaken: 0, typed: [], log: [], keyBounds: [], ...shape,
  });
  const interaction: {
    formChanges: unknown[]; stateChanges: unknown[]; sweepLog: string[];
    formFill?: { filled: { field: string }[]; unbound: string[]; submitted: boolean };
  } = { formChanges: [], stateChanges: [], sweepLog: [] };
  const diag = createDiagnostics();
  await installInputWatch(diag);
  await runConfiguredForm({
    formState: { state: "error", ...(opener ? { open: opener } : {}), submit: "Search", fields },
    interaction, results: { postSubmitFields: postSubmitRead ? ["read already"] : [] }, deadline: Date.now() + 60_000, diag,
    trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 }, pageUrl: SITE,
  });
  const marks = (event: string) => diag.entries.filter((entry) => entry.event === event);
  return { interaction, marks, ...page.state };
}

const SHAPES = [
  { name: "overlay-control", closesOnEscape: false, focusOnOpen: false, taken: 0 },
  { name: "overlay-escape", closesOnEscape: true, focusOnOpen: false, taken: 0 },
  { name: "dialog-control", closesOnEscape: false, focusOnOpen: true, taken: 1 },
  { name: "dialog-escape", closesOnEscape: true, focusOnOpen: true, taken: 1 },
];

for (const { name, closesOnEscape, focusOnOpen, taken } of SHAPES) {
  test(`${name}: both fields are filled and submitted, nothing is typed by the walk and no Escape reaches the page`, async () => {
    const run = await pass({ closesOnEscape, focusOnOpen });
    assert.deepEqual(run.interaction.formFill?.filled.map((f) => f.field), ["Search the site", "Exact match"]);
    assert.deepEqual(run.interaction.formFill?.unbound, []);
    assert.equal(run.interaction.formFill?.submitted, true);
    assert.deepEqual([run.submitted, run.typed, run.checked], [true, ["kites"], true]);
    assert.deepEqual([run.marks("configuredWalkTyped"), run.escapesAtPage, run.escapesTaken], [[], 0, taken]);
    assert.deepEqual(run.marks("formFillFocusExit").map((m) => m.via), ["toggle", "toggle"]);
    assert.deepEqual(run.marks("formFillBrowseRestored").map((m) => m.via), ["toggle", "toggle"]);
  });
}

test("the re-read after the submit sends no Escape to a panel that closes on it", async () => {
  const run = await pass({ closesOnEscape: true, postSubmitRead: false });
  assert.deepEqual([run.escapesAtPage, run.open], [0, true]);
});

test("without `open:`, the re-read after the submit still sends its Escape", async () => {
  const run = await pass({ open: true, opener: null, postSubmitRead: false });
  assert.deepEqual([run.submitted, run.escapesAtPage], [true, 1]);
});

test("focus that arrives after the anchor read clear gets one Escape at the next anchor, and NVDA takes it", async () => {
  const run = await pass({ closesOnEscape: true, focusLate: true });
  assert.deepEqual(run.marks("configuredEscape").slice(1, 3).map((m) => [m.where, m.sent]), [["configuredOpen", false], ["formFillStart", true]]);
  assert.deepEqual([run.escapesTaken, run.escapesAtPage, run.submitted], [1, 0, true]);
});

test("when the toggle into focus mode fails, nothing is typed, the fields are unbound and it is not pressed again", async () => {
  const run = await pass({ failToggle: true });
  assert.deepEqual([run.typed, run.checked, run.toggles], [[], false, 2]);
  assert.deepEqual(run.interaction.formFill?.filled, []);
  assert.deepEqual(run.interaction.formFill?.unbound, ["Search the site", "Exact match"]);
  assert.deepEqual(run.marks("formFillFocusExit").map((m) => [m.via, m.why]), Array(2).fill(["none", "the toggle into focus mode failed"]));
  assert.equal(run.marks("configuredForm")[0].why, "focus mode could not be entered for a configured field");
});

test("when the document is replaced during a fill, the toggle is not pressed again", async () => {
  const run = await pass({ fillReplacesDocument: true, fields: [FIELDS[0]] });
  assert.equal(run.toggles, 1);
  assert.deepEqual(run.marks("formFillFocusExit").map((m) => [m.via, m.why]), [["none", "the document was replaced during the fill"]]);
});

test("the safety net: an exit toggle that does nothing stops the pass after one typed key", async () => {
  const run = await pass({ exitDoesNothing: true });
  assert.deepEqual(run.marks("configuredWalkTyped").map((m) => m.entries), [1]);
  assert.equal(run.interaction.formFill?.submitted, false);
  assert.equal(run.submitted, false);
});

const CHOSEN = [{ field: "Search the site", choose: "kites" }, { field: "Exact match", check: true }];

for (const { page: kind, held, bound } of [{ page: "free", held: false, bound: 1000 }, { page: "held", held: true, bound: 12_000 }]) {
  test(`${kind} page: a fill's Enter and Space are each given ${bound} ms, and a typed fill's keys 1000`, async () => {
    if (held) setHoldingTimers({ settle: async () => undefined, pay: async () => undefined });
    try {
      const boundsGiven = async (fields: typeof FIELDS) => new Set((await pass({ fields })).keyBounds.map(([key, ms]) => `${key} ${ms}`));
      assert.deepEqual(await boundsGiven(CHOSEN as unknown as typeof FIELDS), new Set([`Enter ${bound}`, `Space ${bound}`]));
      assert.deepEqual(await boundsGiven([FIELDS[0]]), new Set(["Control+a 1000", "Delete 1000"]));
    } finally { setHoldingTimers(false); }
  });
}

test("the model: Escape after a toggle by hand reaches the page and focus mode stays on", () => {
  const model = createNvdaModeModel();
  model.toggle();
  assert.deepEqual([model.escape(), model.inFocusMode()], ["reached-page", true]);
  model.toggle();
  assert.deepEqual([model.inFocusMode(), model.escape()], [false, "reached-page"]);
});

test("the model: Escape after an automatic switch is taken, and quick navigation never turns focus mode on", () => {
  const model = createNvdaModeModel();
  assert.deepEqual([model.quickNav(), model.inFocusMode()], ["moved", false]);
  model.focusEditable();
  assert.deepEqual([model.quickNav(), model.escape(), model.inFocusMode()], ["typed", "taken", false]);
});
