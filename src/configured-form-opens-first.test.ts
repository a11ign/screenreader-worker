/**
 * A CONFIGURED FORM OPENS THE CONTROL ITS OWNER NAMED, BEFORE IT FILLS — A11-639.
 *
 * A configured capture presses nothing in the sweep (A11-596), so a search box behind a "Show search" button was
 * never met: the capture said "no configured field was found", which reads like a name that drifted. `open:`
 * names the control to press, and the record says what became of it.
 *
 * The press is driven through its `io`, so these run the real walk, verdict and press against a fake page. That
 * the fields are then filled is `configured-form-fills-behind-a-disclosure.test.ts`.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createDiagnostics, isTheOpener, openRecord, openVerdict } from "./capture-pure.ts";
import { openBeforeFilling, type OpenIo } from "./capture-probes.ts";

const CLOSED = "Show search, button, collapsed";
const OPEN = "Show search, button, focused, expanded";
const STILL_CLOSED = "Show search, button, focused, collapsed";
const INTO_PANEL = "Search GOV.UK, combo box, focused";

type Fake = { stops?: string[]; focus?: string | Error; press?: Error; control?: string; deadline?: number };

/** A page whose form-field walk hears `stops` in order, then NVDA's own end answer, as it does past the last field. */
async function open({ stops = [CLOSED], focus = OPEN, press, control = "Show search", deadline }: Fake = {}) {
  const counts = { steps: 0, presses: 0, restores: 0 };
  const io: OpenIo = {
    anchor: async () => undefined,
    advance: async () => (stops.length === 0 ? (counts.steps++, "") : (stops[counts.steps++] ?? "no next form field")),
    press: async () => {
      counts.presses += 1;
      if (press) throw press;
      return "";
    },
    readFocus: async () => {
      if (focus instanceof Error) throw focus;
      return focus;
    },
    restore: async () => { counts.restores += 1; },
  };
  const interaction: { sweepLog: string[]; formFill?: unknown } = { sweepLog: [] };
  const diag = createDiagnostics();
  const context = { interaction, deadline: deadline ?? Date.now() + 60_000, diag };
  const { record } = await openBeforeFilling(control, context, io);
  return { record, counts, interaction, marks: diag.entries };
}

const pressed = (state: "expanded" | "collapsed" | null, why: string | null = null) =>
  ({ control: "Show search", found: true, pressed: true, state, why });
const unpressed = (found: boolean, why: string) =>
  ({ control: "Show search", found, pressed: false, state: null, why });

test("a collapsed button named in `open:` is pressed once, and the record says it opened", async () => {
  const { record, counts, interaction, marks } = await open({ stops: ["Menu, button", CLOSED] });
  assert.deepEqual(record, pressed("expanded"));
  assert.deepEqual(counts, { steps: 2, presses: 1, restores: 1 });
  assert.deepEqual(interaction.formFill, { open: record });
  const mark = marks.find((entry) => entry.event === "configuredFormOpen");
  assert.deepEqual([mark?.control, mark?.pressed, mark?.state], ["Show search", true, "expanded"]);
});

test("focus that moved into the panel says nothing about the button, so `state` is null", async () => {
  assert.deepEqual((await open({ focus: INTO_PANEL })).record, pressed(null));
});

test("a disclosure that did not open is recorded as such", async () => {
  assert.deepEqual((await open({ focus: STILL_CLOSED })).record,
    pressed("collapsed", "pressed, and it still reads collapsed"));
});

test("the config's casing is not NVDA's, and a disclosure that did not open is still seen", async () => {
  const { record } = await open({ control: "show  SEARCH", focus: STILL_CLOSED });
  assert.equal(record.why, "pressed, and it still reads collapsed");
});

test("an expanded button is not pressed: a second press would close it", async () => {
  const { record, counts } = await open({ stops: ["Show search, button, expanded"] });
  assert.deepEqual(record, unpressed(true, "already open"));
  assert.deepEqual([counts.presses, counts.restores], [0, 1]);
});

test("a link of that name is not pressed: it could leave the page", async () => {
  const { record, counts } = await open({ stops: ["Show search, link"] });
  assert.deepEqual(record, unpressed(true, "not a button: pressing it could leave the page"));
  assert.deepEqual([counts.presses, counts.restores], [0, 1]);
});

test("an already pressed toggle button is not pressed: that would hide what it shows", async () => {
  const { record, counts } = await open({ stops: ["Show search, toggle button, pressed"] });
  assert.deepEqual(record, unpressed(true, "already open"));
  assert.equal(counts.presses, 0);
  assert.equal(openVerdict("Show search, toggle button, not pressed"), "press");
});

test("a field of the same name ahead of the button is walked past", async () => {
  const { record, counts } = await open({ stops: ["Show search, edit, blank", CLOSED] });
  assert.equal(record.pressed, true);
  assert.equal(counts.steps, 2);
});

test("a control that is not on the page ends the walk at NVDA's \"no next form field\"", async () => {
  const { record, counts, interaction } = await open({ stops: ["Menu, button", "Email, edit"] });
  assert.deepEqual(record, unpressed(false, "the named control to open was not found"));
  assert.deepEqual(counts, { steps: 3, presses: 0, restores: 1 });
  assert.deepEqual(interaction.formFill, { open: record });
});

test("two identically announced buttons ahead of the opener do not end the walk", async () => {
  const add = "Add to basket, button";
  const { record, counts } = await open({ stops: [add, add, CLOSED] });
  assert.deepEqual(record, pressed("expanded"));
  assert.deepEqual(counts, { steps: 3, presses: 1, restores: 1 });
});

test("a walk that hears nothing ends there", async () => {
  const { record, counts } = await open({ stops: [] });
  assert.equal(record.found, false);
  assert.equal(counts.steps, 1);
});

test("a walk past the deadline presses nothing", async () => {
  const { record, counts } = await open({ deadline: 0 });
  assert.deepEqual(record, unpressed(false, "deadline"));
  assert.deepEqual(counts, { steps: 0, presses: 0, restores: 1 });
});

test("a press that throws is recorded, nothing is thrown, and browse mode is restored", async () => {
  const { record, counts, marks } = await open({ press: new Error("act timed out") });
  assert.deepEqual(record,
    { control: "Show search", found: true, pressed: false, state: null, why: "press failed: act timed out" });
  assert.equal(counts.restores, 1);
  assert.ok(marks.some((entry) => entry.event === "configuredFormOpen"));
});

test("a focus read that throws after the press keeps `pressed: true`", async () => {
  const { record } = await open({ focus: new Error("reportFocus timed out") });
  assert.deepEqual(record,
    { control: "Show search", found: true, pressed: true, state: null, why: "press failed: reportFocus timed out" });
});

test("browse mode is restored even when the walk itself throws", async () => {
  let restores = 0;
  const io: OpenIo = {
    anchor: async () => { throw new Error("esc failed"); },
    advance: async () => "",
    press: async () => "",
    readFocus: async () => "",
    restore: async () => { restores += 1; },
  };
  const context = { interaction: {}, deadline: Date.now() + 60_000, diag: createDiagnostics() };
  await assert.rejects(openBeforeFilling("Show search", context, io), /esc failed/);
  assert.equal(restores, 1);
});

test("`openVerdict` reads the role and the state NVDA says after the name", () => {
  assert.equal(openVerdict(CLOSED), "press");
  assert.equal(openVerdict("Show search, button"), "press", "no announced state: the owner still named it");
  assert.equal(openVerdict("banner landmark, Show search menu, menu button, collapsed, sub Menu"), "press");
  assert.equal(openVerdict("Show search, toggle button, expanded"), "already-open");
  assert.equal(openVerdict("Show search, combo box, collapsed"), "not-a-button");
  assert.equal(openVerdict("button options, link"), "not-a-button", "`button` inside a name is not the role");
});

test("the opener met again is told from a field or a submit of its name by the state it announces", () => {
  assert.equal(isTheOpener("Search, button, expanded", "Search"), true);
  assert.equal(isTheOpener("Search, toggle button, pressed", "Search"), true);
  assert.equal(isTheOpener("Search, button", "Search"), false);
  assert.equal(isTheOpener("Search, edit, blank", "Search"), false);
  assert.equal(isTheOpener("Search, button, expanded", undefined), false);
});

test("`openRecord` reads the state only when the focus read names the control", () => {
  const read = (after: string) => openRecord({ control: "Show search", after }).state;
  assert.equal(read(OPEN), "expanded");
  assert.equal(read("Close, button, focused, collapsed"), null, "another button's state is not this one's");
  assert.equal(read(""), null);
});

// Source-reading: `runConfiguredForm` drives NVDA, so the order is pinned as text too.
const PROBES = readFileSync(resolve(import.meta.dirname, "capture-probes.ts"), "utf8");

function opensBeforeFilling(source: string) {
  const from = source.indexOf("async function runConfiguredForm(");
  const body = source.slice(from, source.indexOf("\n}\n", from));
  const opens = body.search(/formState\.open\s*\?\s*await openBeforeFilling\(/);
  return opens >= 0 && opens < body.indexOf("await probeConfiguredForm(");
}

test("the configured pass opens, only when the config says to, before it fills", () => {
  assert.equal(opensBeforeFilling(PROBES), true);
});

test("the matcher can see the two steps swapped", () => {
  const fill = "await probeConfiguredForm({";
  const swapped = PROBES.replace(fill, "").replace("const opening = ", `${fill}});\n  const opening = `);
  assert.equal(opensBeforeFilling(swapped), false);
});
