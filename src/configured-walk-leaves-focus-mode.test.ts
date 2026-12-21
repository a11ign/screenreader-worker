/**
 * A PANEL THAT STAYS OPEN, WITH FOCUS LEFT IN ITS FIELD, TYPES NOTHING (A11-773).
 *
 * The fake NVDA turns pass-through on when quick navigation lands on the field that holds DOM focus, and types every
 * later quick-navigation key. Escape in focus mode is NVDA's exit; in browse mode it reaches the page.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { runConfiguredForm } from "./capture-probes.ts";

const SITE = "https://search.example/";
const typing = { hasFocus: true, crossOrigin: false, tag: "input", type: "text", role: null, editable: true };
const onButton = { hasFocus: true, crossOrigin: false, tag: "button", type: null, role: null, editable: false };

const page = rs.hoisted(() => {
  const state = {
    open: false, cursor: -1, focusMode: false, focusIn: null as null | string, submitted: false, typed: [] as string[],
    keysTyped: 0, log: [] as string[], url: "", focusOnOpen: false, presses: [] as string[],
  };
  const controls = () => [
    { name: "Show search", say: `Show search, button, ${state.open ? "expanded" : "collapsed"}` },
    ...(state.open ? [{ name: "Search the site", say: "Search the site, edit, blank" }, { name: "Search", say: "Search, button" }] : []),
  ];
  const nvda = {
    keyboardCommands: { moveToNextFormField: "next", reportCurrentFocus: "focus", toggleBetweenBrowseAndFocusMode: "mode" },
    perform: async (command: string) => {
      if (command === "next") {
        if (state.focusMode) { state.keysTyped += 1; return; }
        state.cursor = (state.cursor + 1) % controls().length;
        const landed = controls()[state.cursor];
        state.log.push(landed.say);
        if (state.focusIn && landed.name === state.focusIn) state.focusMode = true;
      }
      if (command === "mode") state.focusMode = !state.focusMode;
    },
    act: async () => {
      if (state.cursor === 0) {
        state.open = !state.open;
        if (state.open && state.focusOnOpen) state.focusIn = "Search the site";
        state.log.push(state.open ? "expanded" : "collapsed");
      } else { state.submitted = true; state.log.push("submitted"); }
    },
    press: async (key: string) => { state.presses.push(key); if (state.focusMode) state.focusMode = false; },
    type: async (text: string) => { state.typed.push(text); state.focusIn = "Search the site"; },
    spokenPhraseLog: async () => [...state.log],
    lastSpokenPhrase: async () => state.log.at(-1) ?? "",
  };
  return { state, nvda };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: page.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async (holdEscape?: () => Promise<boolean>) => {
    if (!(await holdEscape?.())) { await page.nvda.press("Escape"); }
    page.state.cursor = -1;
  },
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 10,
}));

rs.mock("./browser-session.ts", () => ({
  currentPageUrl: async () => page.state.url,
  installSubmitEventLog: async () => ({ installed: false }),
  collectSubmitEventLog: async () => ({ submits: null }),
  openPageSession: () => ({
    evaluate: async () => (page.state.focusIn ? typing : onButton),
    close: () => undefined, onEvent: () => undefined,
    send: async (method: string) => {
      if (method === "Runtime.evaluate") return { result: { objectId: "focused" } };
      if (method === "Accessibility.getPartialAXTree") return { nodes: [{ name: { value: page.state.focusIn } }] };
      return {};
    },
  }),
}));

async function pass(over: Partial<typeof page.state>) {
  Object.assign(page.state, {
    open: false, cursor: -1, focusMode: false, focusIn: null, submitted: false, typed: [], keysTyped: 0, log: [], url: SITE,
    focusOnOpen: false, presses: [], ...over,
  });
  const interaction: { formChanges: unknown[]; stateChanges: unknown[]; sweepLog: string[]; formFill?: { filled: unknown[]; submitted: boolean } } = { formChanges: [], stateChanges: [], sweepLog: [] };
  const diag = createDiagnostics();
  await runConfiguredForm({
    formState: { state: "error", open: "Show search", submit: "Search", fields: [{ field: "Search the site", value: "kites" }] },
    interaction, results: { postSubmitFields: ["read already"] }, deadline: Date.now() + 60_000, diag,
    trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 }, pageUrl: SITE,
  });
  return { interaction, diag, ...page.state };
}

test("focus left in the field after the fill: the submit walk types no quick-navigation key and submits", async () => {
  const { interaction, submitted, keysTyped, typed } = await pass({});
  assert.equal(interaction.formFill?.submitted, true);
  assert.deepEqual([submitted, typed, keysTyped], [true, ["kites"], 0]);
});

test("open: moves focus into the field (the dialog-control shape): the fill still types the value and nothing leaks", async () => {
  const { interaction, submitted, keysTyped, typed } = await pass({ focusOnOpen: true });
  assert.deepEqual(interaction.formFill?.filled, [{ field: "Search the site", action: "type" }]);
  assert.deepEqual([submitted, typed, keysTyped], [true, ["kites"], 0]);
});

test("landing on the opener or the button while focus is in the field sends no Escape", async () => {
  const { diag } = await pass({});
  const exits = diag.entries.filter((e) => e.event === "configuredWalkFocusExit");
  assert.ok(exits.length > 0);
  assert.ok(exits.every((e) => e.sent === e.landedOnFocus));
  assert.ok(exits.some((e) => e.sent === false), "a landing elsewhere was marked unsent");
});
