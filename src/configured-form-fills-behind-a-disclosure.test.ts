/**
 * THE WHOLE CONFIGURED PASS, ON A FORM BEHIND A CLOSED DISCLOSURE — A11-639.
 *
 * `runConfiguredForm` with its real walk, open, fill and submit. Only the screen reader and the browser are
 * fake, so this proves the wiring and not what NVDA says on a real page.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { runConfiguredForm } from "./capture-probes.ts";

const SITE = "https://search.example/";

/** A page with one button, and a search form that the button shows. */
const page = rs.hoisted(() => {
  const state = {
    open: false, cursor: -1, presses: 0, log: [] as string[], typed: [] as string[], url: "",
    pressGoesTo: "", pressSays: "", opener: "Show search", field: "Search the site", submit: "Search",
  };
  const controls = () => [
    `${state.opener}, button, ${state.open ? "expanded" : "collapsed"}`,
    ...(state.open ? [`${state.field}, edit, blank`, `${state.submit}, button`] : []),
  ];
  const say = (phrase: string) => { state.log.push(phrase); };
  const nvda = {
    keyboardCommands: {
      moveToNextFormField: "next", reportCurrentFocus: "focus", toggleBetweenBrowseAndFocusMode: "mode",
    },
    perform: async (command: string) => {
      if (command === "next") {
        state.cursor = (state.cursor + 1) % controls().length;
        say(controls()[state.cursor]);
      }
      if (command === "focus") say(controls()[state.cursor].replace("button, ", "button, focused, "));
    },
    act: async () => {
      if (state.cursor === 0) {
        state.presses += 1;
        state.open = !state.open;
        state.url = state.pressGoesTo || state.url;
        say(state.pressSays || (state.open ? "expanded" : "collapsed"));
      } else say("Enter a search term, alert");
    },
    press: async () => undefined,
    // With the role typed at: keys sent to a button are not a filled field.
    type: async (text: string) => { state.typed.push(`${controls()[state.cursor].split(", ")[1]}: ${text}`); },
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
  currentPageUrl: async () => page.state.url,
  installSubmitEventLog: async () => ({ installed: false }),
  collectSubmitEventLog: async () => ({ submits: null }),
}));

type Page = { open?: string; field?: string; submit?: string; pressGoesTo?: string; pressSays?: string };

async function fill({ open, field = "Search the site", submit = "Search", pressGoesTo = "", pressSays = "" }: Page) {
  Object.assign(page.state, {
    open: false, cursor: -1, presses: 0, log: [], typed: [], url: SITE, pressGoesTo, pressSays, field, submit,
    opener: open === "Search" ? "Search" : "Show search",
  });
  const interaction: {
    formChanges: unknown[]; stateChanges: unknown[]; sweepLog: string[];
    formFill?: Record<string, unknown>; leftSite?: { phase: string };
  } = { formChanges: [], stateChanges: [], sweepLog: [] };
  const diag = createDiagnostics();
  await runConfiguredForm({
    formState: { state: "error", open, submit, fields: [{ field, value: "kites" }] },
    interaction, results: { postSubmitFields: ["read already"] }, deadline: Date.now() + 60_000, diag,
    trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 }, pageUrl: SITE,
  });
  const marks = diag.entries.filter((entry) => entry.event === "configuredForm");
  return { interaction, marks, ...page.state };
}

const OPENED = { control: "Show search", found: true, pressed: true, state: "expanded", why: null };

test("with `open:`, the hidden field is filled and submitted, and the record survives the fill", async () => {
  const { interaction, marks, typed, presses, open } = await fill({ open: "Show search" });
  assert.deepEqual(typed, ["edit: kites"]);
  assert.deepEqual(interaction.formFill, {
    open: OPENED, state: "error", filled: [{ field: "Search the site", action: "type" }], unbound: [],
    submitted: true,
  });
  assert.equal(interaction.formChanges.length, 1);
  assert.equal(interaction.stateChanges.length, 0, "the press is not disclosure evidence");
  assert.deepEqual(marks.map((mark) => [mark.submitted, mark.open]), [[true, OPENED]]);
  assert.deepEqual([presses, open], [1, true], "pressed once, and left open for the re-read after the submit");
});

test("without `open:`, nothing is pressed, the field is unbound and no record is written", async () => {
  const { interaction, marks, typed, presses } = await fill({});
  assert.deepEqual([typed, presses], [[], 0]);
  assert.deepEqual(interaction.formFill, { state: "error", filled: [], unbound: ["Search the site"], submitted: false });
  assert.equal(marks[0].why, "no configured field was found on this page");
  assert.ok(!("open" in marks[0]));
});

test("a control that is not there still lets the fill run, and the mark says both", async () => {
  const { marks } = await fill({ open: "Filters" });
  assert.equal(marks[0].why, "no configured field was found on this page");
  assert.equal((marks[0].open as { why: string }).why, "the named control to open was not found");
});

test("a press that leaves the site is neither filled nor submitted", async () => {
  const { interaction, marks, typed } = await fill({ open: "Show search", pressGoesTo: "https://other.example/" });
  assert.equal(interaction.leftSite?.phase, "configuredForm");
  assert.deepEqual(typed, []);
  assert.equal(interaction.formChanges.length, 0);
  assert.deepEqual(marks.map((mark) => mark.why), ["the control named to open left the page's site"]);
  assert.deepEqual(interaction.formFill, { open: OPENED, state: "error", submitted: false });
});

const submittedBy = (changes: unknown[]) => changes.map((change) => (change as { control: string }).control);

test("an opener that shares its name with the field is not typed into", async () => {
  const { interaction, typed, presses, open } = await fill({ open: "Search", field: "Search", submit: "Go" });
  assert.deepEqual(typed, ["edit: kites"]);
  assert.deepEqual(submittedBy(interaction.formChanges), ["Go, button"]);
  assert.deepEqual([presses, open], [1, true]);
});

test("an opener that shares its name with the submit is not pressed again as the submit", async () => {
  const { interaction, presses, open } = await fill({ open: "Search" });
  assert.deepEqual(submittedBy(interaction.formChanges), ["Search, button"]);
  assert.deepEqual([presses, open], [1, true]);
});

test("a press that opens a new window is neither filled nor submitted", async () => {
  const { interaction, typed } = await fill({ open: "Show search", pressSays: "Opening new window" });
  assert.equal(interaction.leftSite?.phase, "configuredForm");
  assert.deepEqual(typed, []);
});
