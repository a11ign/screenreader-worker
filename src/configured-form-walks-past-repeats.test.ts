/**
 * THE CONFIGURED FILL AND SUBMIT WALKS, ON PAGES THAT TRIP THEIR OLD RULES — A11-749.
 *
 * `runConfiguredForm` with its real walks; only the screen reader and the browser are fake, so this proves the
 * wiring and not what NVDA says on a real page. The fake answers "no next form field" past its last control, as NVDA
 * does, and counts the presses of the next-field key.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { runConfiguredForm } from "./capture-probes.ts";

const SITE = "https://shop.example/";
const ADD = "Add to basket, button";

const page = rs.hoisted(() => {
  const state = { controls: [] as string[], cursor: -1, nexts: 0, log: [] as string[], typed: [] as string[], activated: [] as string[] };
  const nvda = {
    keyboardCommands: { moveToNextFormField: "next", reportCurrentFocus: "focus", toggleBetweenBrowseAndFocusMode: "mode" },
    perform: async (command: string) => {
      if (command === "next") {
        state.nexts += 1;
        if (state.cursor + 1 < state.controls.length) state.cursor += 1;
        else { state.log.push("no next form field"); return; }
        state.log.push(state.controls[state.cursor]);
      }
      if (command === "focus") state.log.push(state.controls[state.cursor].replace(", ", ", focused, "));
    },
    act: async () => { state.activated.push(state.controls[state.cursor]); state.log.push("Enter a search term, alert"); },
    press: async () => undefined,
    type: async (text: string) => { state.typed.push(`${state.controls[state.cursor]}: ${text}`); },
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
  anchorToTop: async () => { page.state.cursor = -1; },
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 10,
}));

rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  currentPageUrl: async () => SITE,
  installSubmitEventLog: async () => ({ installed: false }),
  collectSubmitEventLog: async () => ({ submits: null }),
}));

async function configured(controls: string[], { field = "Email", submit = "Search" } = {}) {
  Object.assign(page.state, { controls, cursor: -1, nexts: 0, log: [], typed: [], activated: [] });
  const interaction: { formChanges: { control: string }[]; stateChanges: unknown[]; sweepLog: string[]; formFill?: Record<string, unknown> } =
    { formChanges: [], stateChanges: [], sweepLog: [] };
  const diag = createDiagnostics();
  await runConfiguredForm({
    formState: { state: "error", submit, fields: [{ field, value: "a@b.example" }] },
    interaction, results: { postSubmitFields: ["read already"] }, deadline: Date.now() + 60_000, diag,
    trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 }, pageUrl: SITE,
  });
  const marks = diag.entries.filter((entry) => entry.event === "configuredForm");
  const fillMarks = diag.entries.filter((entry) => entry.event === "formFill");
  return { interaction, marks, fillMarks, ...page.state };
}

test("two identically announced buttons ahead of the field do not end the fill: the field is filled", async () => {
  const { interaction, typed } = await configured([ADD, ADD, "Email, edit, blank", "Search, button"]);
  assert.deepEqual(typed, ["Email, edit, blank: a@b.example"]);
  assert.deepEqual(interaction.formFill?.unbound, []);
  assert.deepEqual(interaction.formFill?.filled, [{ field: "Email", action: "type" }]);
});

test("a box and a button both named like the submit: the button is pressed, and the mark says so", async () => {
  const { interaction, marks, activated } = await configured(["Email, edit, blank", "Search, edit, blank", "Search, button"]);
  assert.deepEqual(activated, ["Search, button"]);
  assert.deepEqual(interaction.formChanges.map((change) => change.control), ["Search, button"]);
  assert.equal(marks[0].submitRole, "button");
});

test("a button of the submit's name BEFORE a box of it is pressed, not the box", async () => {
  const { activated, marks } = await configured(["Search, button", "Email, edit, blank", "Search, edit, blank"]);
  assert.deepEqual(activated, ["Search, button"]);
  assert.equal(marks[0].submitRole, "button");
});

test("a form with no button of that name submits on Enter in its box, as before", async () => {
  const { interaction, marks, activated } = await configured(["Email, edit, blank", "Search, edit, blank"]);
  assert.deepEqual(activated, ["Search, edit, blank"]);
  assert.deepEqual(interaction.formChanges.map((change) => change.control), ["Search, edit, blank"]);
  assert.equal(marks[0].submitRole, "not-a-button");
});

test("a form with no control named as the submit is not submitted, and the walk ends at NVDA's own end answer", async () => {
  const { interaction, marks, nexts, activated } = await configured(["Email, edit, blank", ADD]);
  assert.deepEqual(activated, []);
  assert.equal(marks[0].submitted, false);
  assert.equal(marks[0].why, "the named submit control was not found");
  assert.equal(interaction.formFill?.submitted, false);
  assert.ok(nexts < 12, `walked ${nexts} stops`);
});

test("the fill's mark says which end stopped it", async () => {
  const { fillMarks } = await configured(["Email, edit, blank", "Search, button"]);
  assert.ok(fillMarks.some((mark) => mark.stopped === undefined));
  const ended = await configured([ADD, "Search, button"]);
  assert.ok(ended.fillMarks.some((mark) => mark.stopped === "exhausted"));
});
