/**
 * THE CONFIGURED PASS KEEPS OPEN THE PANEL THAT `open:` SHOWED — A11-748.
 *
 * A panel that closes on Escape is shut by any Escape the pass sends while NVDA is in browse mode. Only NVDA and
 * the browser are fake here, and NVDA's mode is `fixtures/nvda-mode-model.ts`, so this proves which presses are sent.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { anchorForConfiguredPass, runConfiguredForm } from "./capture-probes.ts";
import { createNvdaModeModel } from "./fixtures/nvda-mode-model.ts";

const SITE = "https://search.example/";
const typing = { hasFocus: true, crossOrigin: false, tag: "input", type: "text", role: null, editable: true };
const onButton = { hasFocus: true, crossOrigin: false, tag: "button", type: null, role: null, editable: false };

const page = rs.hoisted(() => {
  const state = {
    model: null as null | ReturnType<typeof import("./fixtures/nvda-mode-model.ts").createNvdaModeModel>,
    open: false, cursor: -1, escapes: [] as string[], submitted: false, typed: [] as string[],
    log: [] as string[], url: "", escapeClosesPanel: true, focusOnOpen: "button" as "button" | "field",
    domFocus: "button" as "button" | "field",
  };
  const controls = () => [
    `Show search, button, ${state.open ? "expanded" : "collapsed"}`,
    ...(state.open ? ["Search the site, edit, blank", "Search, button"] : []),
  ];
  const say = (phrase: string) => { state.log.push(phrase); };
  const nvda = {
    keyboardCommands: { moveToNextFormField: "next", reportCurrentFocus: "focus", toggleBetweenBrowseAndFocusMode: "mode" },
    perform: async (command: string) => {
      if (command === "next") { state.cursor = (state.cursor + 1) % controls().length; say(controls()[state.cursor]); }
      if (command === "focus") say(controls()[state.cursor].replace("button, ", "button, focused, "));
      if (command === "mode") {
        state.model?.toggle();
        if (state.model?.inFocusMode()) state.domFocus = controls()[state.cursor].includes(", edit") ? "field" : "button";
      }
    },
    act: async () => {
      if (state.cursor === 0) {
        state.open = !state.open;
        state.domFocus = "button";
        if (state.open && state.focusOnOpen === "field") { state.domFocus = "field"; state.model?.focusEditable(); }
        say(state.open ? "expanded" : "collapsed");
      } else { state.domFocus = "button"; state.submitted = true; say("submitted"); }
    },
    press: async () => undefined,
    type: async (text: string) => { state.typed.push(text); },
    spokenPhraseLog: async () => [...state.log],
    lastSpokenPhrase: async () => state.log.at(-1) ?? "",
  };
  const escape = () => {
    if (state.model?.escape() === "taken") { state.escapes.push("consumed"); return; }
    state.escapes.push("reached-page");
    if (state.escapeClosesPanel) state.open = false;
  };
  return { state, nvda, escape };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: page.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async (holdEscape?: () => Promise<boolean>) => {
    if (!(await holdEscape?.())) page.escape();
    page.state.cursor = -1;
  },
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 10,
}));

rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  currentPageUrl: async () => page.state.url,
  installSubmitEventLog: async () => ({ installed: false }),
  collectSubmitEventLog: async () => ({ submits: null }),
  openPageSession: () => ({ evaluate: async () => (page.state.domFocus === "field" ? typing : onButton), close: () => undefined, send: async (method: string) => {
    if (method === "Runtime.evaluate") return { result: { objectId: page.state.domFocus } };
    return method === "Accessibility.getPartialAXTree" ? { nodes: [{ backendDOMNodeId: page.state.domFocus === "field" ? 2 : 1 }] } : {};
  }, onEvent: () => undefined }),
}));

async function pass(over: Partial<typeof page.state>) {
  Object.assign(page.state, {
    model: createNvdaModeModel(), domFocus: "button",
    open: false, cursor: -1, escapes: [], submitted: false, typed: [], log: [], url: SITE,
    escapeClosesPanel: true, focusOnOpen: "button", ...over,
  });
  const interaction: { formChanges: unknown[]; stateChanges: unknown[]; sweepLog: string[]; formFill?: { filled: unknown[]; submitted: boolean } } = { formChanges: [], stateChanges: [], sweepLog: [] };
  const diag = createDiagnostics();
  await runConfiguredForm({
    formState: { state: "error", open: "Show search", submit: "Search", fields: [{ field: "Search the site", value: "kites" }] },
    interaction, results: { postSubmitFields: ["read already"] }, deadline: Date.now() + 60_000, diag,
    trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 }, pageUrl: SITE,
  });
  const marks = diag.entries.filter((entry) => entry.event === "configuredEscape").map((entry) => [entry.where, entry.verdict, entry.sent]);
  return { interaction, marks, ...page.state };
}

test("a panel that closes on Escape survives open, fill and submit, and no Escape reaches the page", async () => {
  const { interaction, escapes, submitted, typed } = await pass({});
  assert.deepEqual(interaction.formFill?.filled, [{ field: "Search the site", action: "type" }]);
  assert.equal(interaction.formFill?.submitted, true);
  assert.deepEqual([submitted, typed], [true, ["kites"]]);
  assert.ok(!escapes.includes("reached-page"), `Escapes: ${escapes.join(",")}`);
});

test("every anchor of the pass is marked, with whether Escape was sent", async () => {
  const { marks } = await pass({});
  assert.deepEqual(marks.map(([where]) => where), ["configuredOpenWalk", "configuredOpen", "formFillStart", "formFillReanchor", "configuredSubmit"]);
  // After the fill focus is still in the field, and NVDA is back in browse mode on it: none is sent there.
  assert.deepEqual(marks.map(([, verdict, sent]) => [verdict, sent]), [["clear", false], ["clear", false], ["clear", false], ["types", false], ["types", false]]);
});

test("when the press moved focus into a text field, Escape is still sent: it is NVDA's exit from focus mode", async () => {
  const { marks, escapes, model } = await pass({ focusOnOpen: "field" });
  assert.deepEqual(marks[1], ["configuredOpen", "types", true]);
  assert.deepEqual(escapes.slice(0, 1), ["consumed"]);
  assert.equal(model?.inFocusMode(), false);
});

test("a focus read that fails sends Escape: unknown is not clear", async () => {
  const diag = createDiagnostics();
  const presses: boolean[] = [];
  await anchorForConfiguredPass("x", diag, {
    readFocus: async () => { throw new Error("no page"); }, anchor: async (hold) => { presses.push(!(await hold())); },
  });
  assert.deepEqual(presses, [true]);
  assert.deepEqual(diag.entries.filter((e) => e.event === "configuredEscape").map((e) => [e.verdict, e.sent]), [["unknown", true]]);
});
