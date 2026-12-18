/**
 * A SWEEP THAT CANNOT ESTABLISH BROWSE MODE PRESSES NOTHING (A11-702), through the real `sweepInDirection` and
 * `guardedSweepIo` call sites.
 */
import { strict as assert } from "node:assert";
import test from "node:test";

import { guardedSweepIo, sweepInDirection } from "./capture-probes.ts";
import type { BrowseModeIo, FocusDescriptor } from "./browse-mode-guard.ts";

const trips = () => ({ count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 });
const ctx = (label = "headings") => ({ label, out: [] as string[], seenKeys: new Set<string>(), trips: trips(), deadline: Infinity, diag: {} }) as Parameters<typeof sweepInDirection>[1];
const body: FocusDescriptor = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };
const searchField: FocusDescriptor = { ...body, tag: "input", type: "search" };

test("a beforeKey that refuses means zero perform calls and stop browseModeNotEstablished", async () => {
  let performs = 0;
  const result = await sweepInDirection({ key: "H" }, ctx(), {
    perform: async () => { performs += 1; },
    spokenPhraseLog: async () => [],
    beforeKey: async () => false,
  });
  assert.equal(performs, 0);
  assert.equal(result.stop, "browseModeNotEstablished");
  assert.equal(result.steps, 0);
});

test("beforeKey is called once per step, before that step's key", async () => {
  const order: string[] = [];
  const log: string[] = [];
  let n = 0;
  const result = await sweepInDirection({ key: "H" }, ctx(), {
    perform: async () => { order.push("press"); n += 1; log.push(n < 3 ? `Heading number ${n}, heading, level 2` : "no next heading"); },
    spokenPhraseLog: async () => [...log],
    beforeKey: async () => { order.push("check"); return true; },
  });
  assert.equal(result.stop, "exhausted");
  assert.deepEqual(order, ["check", "press", "check", "press", "check", "press"]);
});

/** A fake world whose focus the page can move mid-sweep. */
function fakeIo(startFocus: FocusDescriptor, { silent = false }: { silent?: boolean } = {}) {
  const state = { focus: startFocus, mode: "focus" as "focus" | "browse", blurs: 0 };
  const io: BrowseModeIo = {
    readFocus: async () => state.focus,
    blur: async () => { state.blurs += 1; state.focus = body; },
    escape: async () => undefined,
    toggleMode: async () => { state.mode = state.mode === "browse" ? "focus" : "browse"; return silent ? [] : [state.mode === "browse" ? "Browse mode" : "Focus mode"]; },
  };
  return { state, io };
}
const diagInto = (marks: Array<[string, Record<string, unknown>]>) => ({ mark: (name: string, fields: Record<string, unknown>) => { marks.push([name, fields]); } }) as never;

test("the sweep's check runs BEFORE its first key, and is marked", async () => {
  const marks: Array<[string, Record<string, unknown>]> = [];
  const { state, io } = fakeIo(searchField);
  const swept = await guardedSweepIo("sweep:headings", diagInto(marks), io);
  assert.equal(marks[0][0], "browseModeCheck");
  assert.equal(marks[0][1].established, true);
  assert.equal(marks[0][1].blurred, true);
  assert.equal(state.focus, body, "the search field was blurred before any key");
  assert.equal(await swept.beforeKey!("headings"), true);
});

test("a sweep whose check could not establish refuses every key, and says so", async () => {
  const marks: Array<[string, Record<string, unknown>]> = [];
  const { io } = fakeIo(body, { silent: true });
  const swept = await guardedSweepIo("sweep:links", diagInto(marks), io);
  let presses = 0;
  const result = await sweepInDirection({ key: "K" }, ctx("links"), { ...swept, perform: async () => { presses += 1; }, spokenPhraseLog: async () => [] });
  assert.equal(presses, 0);
  assert.equal(result.stop, "browseModeNotEstablished");
  assert.equal(marks[0][1].established, false);
});

test("focus that lands on a field mid-sweep runs the full check before the key, and refuses if it cannot clear it", async () => {
  const marks: Array<[string, Record<string, unknown>]> = [];
  const { state, io } = fakeIo(body);
  const swept = await guardedSweepIo("sweep:headings", diagInto(marks), io);
  assert.equal(await swept.beforeKey!("headings"), true);
  state.focus = searchField; // the page grabbed focus
  state.mode = "focus";
  assert.equal(await swept.beforeKey!("headings"), true, "the full check blurs it and establishes");
  assert.equal(marks.at(-1)![0], "browseModeCheck");
  assert.equal(marks.at(-1)![1].where, "sweep:headings:keyBlocked");
  const stuck = fakeIo(body);
  const swept2 = await guardedSweepIo("sweep:headings", diagInto([]), stuck.io);
  stuck.state.focus = searchField;
  stuck.io.blur = async () => undefined; // the page refuses the blur
  assert.equal(await swept2.beforeKey!("headings"), false);
  assert.equal(await swept2.beforeKey!("headings"), false, "and stays refused");
});

test("speech from a mid-sweep mode re-check is not taken for a step's element when the key itself says nothing", async () => {
  const log: string[] = [];
  const { state, io } = fakeIo(body);
  const listening = { ...io, toggleMode: async () => { const said = await io.toggleMode(); log.push(...said); return said; } };
  const swept = await guardedSweepIo("sweep:headings", diagInto([]), listening);
  state.focus = searchField; // the page grabbed focus before the first key; the re-check speaks "Browse mode"
  state.mode = "focus";
  const out: string[] = [];
  // The key is silent. With the baseline re-read, that is `silent`, which goes on to wait on NVDA itself: there is none in
  // this test, so that wait throws and ends the sweep. Without it, the re-check's own phrase is recorded as an element.
  await sweepInDirection({ key: "H" }, { ...ctx(), out }, {
    ...swept,
    perform: async () => undefined,
    spokenPhraseLog: async () => [...log],
  }).catch(() => undefined);
  assert.deepEqual(out, [], "NVDA's own mode announcement was recorded as an element");
});
