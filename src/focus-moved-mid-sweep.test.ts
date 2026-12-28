/**
 * A11-1080: A SWEEP GOES BACK TO ITS PLACE WHEN THE PAGE MOVES THE FOCUS TO ANY ELEMENT. Through the real `collectByType`,
 * `walkSweep` and `guardedSweepIo`, over a modelled page: NVDA's browse cursor is at an item, and a page that focuses a
 * button moves the cursor to it and says it. No key is cancelled. No NVDA and no speech claim.
 */
import { rs } from "@rstest/core";
import { strict as assert } from "node:assert";
import test from "node:test";

import { collectByType, guardedSweepIo, walkSweep, type CollectSeams } from "./capture-probes.ts";
import type { CancelledKey, FocusDescriptor } from "./browse-mode-guard.ts";

rs.mock("./capture-setup.ts", () => ({
  nvda: { keyboardCommands: {} },
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => undefined,
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  reportedTitle: async () => "A page",
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

const body: NonNullable<FocusDescriptor> = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false, element: null, focusEvents: 0, focusedAt: null };
const PREV = { by: -1 };
const NEXT = { by: 1 };
type Command = typeof PREV;

const FIELDS = ["En English, button", "combo box, collapsed", "button", "Search Emojis or Stickers, edit", "game die, button", "Shake, button", "Resume snow, button"];
const SPOKEN = "Stolen, button";
/** Between two items, so the stolen button is none of them. */
const BUTTON = 2.5;

/**
 * `key`: before the key is handled. `said`: after it spoke, before the log is read, so the button is the last thing said.
 * `row`: after the log is read, before the next focus read. `gone`: as `row`, and left again at once.
 */
type When = "key" | "said" | "row" | "gone";
type Send = { n: number, key: string, at: number };
type Takes = (send: Send) => When | null;

/** How the page's read tells the move: `count` by `focusEvents`, `element` alone, as for a move inside a frame. */
type Signal = "count" | "element";

function world(names: string[], { takes = () => null, button = BUTTON, start = names.length, top = -1, signal = "count" }: { takes?: Takes, button?: number, start?: number, top?: number, signal?: Signal } = {}) {
  const state = { focus: body, at: start, log: [] as string[], keys: [] as string[], sends: 0, taken: 0, later: null as When | null };
  const cancelled: CancelledKey[] = [];
  const keys = { setKeyCancel: async () => undefined, cancelledKeys: () => cancelled, flush: async () => undefined };
  const take = (left = false) => {
    state.taken += 1;
    const events = signal === "count" ? state.taken : 0;
    const focusedAt = signal === "count" ? Date.now() : null;
    state.focus = left
      ? { ...body, focusEvents: events, focusedAt }
      : { ...body, tag: "button", element: signal === "count" ? "1:1" : `1:${state.taken}`, focusEvents: events, focusedAt };
    state.at = button;
    state.log.push(SPOKEN);
  };
  const perform = async (command: object) => {
    const by = (command as Command).by;
    const key = by < 0 ? "prev" : "next";
    state.keys.push(key);
    if (state.keys.length > 500) throw new Error("the sweep did not end");
    const when = takes({ n: state.sends += 1, key, at: state.at });
    if (when === "key") take();
    const found = by < 0 ? Math.ceil(state.at) - 1 : Math.floor(state.at) + 1;
    if (names[found] === undefined) state.log.push(`no ${by < 0 ? "previous" : "next"} form field`);
    else { state.at = found; state.log.push(names[found]); }
    if (when === "said") take();
    if (when === "row" || when === "gone") state.later = when;
  };
  const spokenPhraseLog = async () => {
    const log = [...state.log];
    const later = state.later;
    state.later = null;
    if (later) take(later === "gone");
    return log;
  };
  const io = {
    readFocus: async () => state.focus,
    blur: async () => { state.focus = body; },
    escape: async () => undefined,
    spokenMode: async () => "browse" as const,
    keys,
  };
  return { state, io, keys, perform, end: names.length, top, spokenPhraseLog };
}
type World = ReturnType<typeof world>;

type Mark = Record<string, unknown> & { place?: { regained: number, lost: boolean, sweptAgain: boolean } };
type Options = { label?: string, census?: number, maxSteps?: number, onItem?: (phrase: string) => void, listener?: boolean };

async function sweep(page: World, { label = "formField", listener = true, ...options }: Options = {}) {
  const marks: Array<[string, Mark]> = [];
  const observed: Record<string, { asked: boolean, complete?: boolean, stop?: { prev: string, next: string } }> = {};
  const anchor = (to: () => number) => async () => { page.state.at = to(); };
  const seams: CollectSeams = {
    pageState: async () => null,
    installLiveTextLog: async () => true,
    sweepIo: async (where, diag) => ({ ...(await guardedSweepIo(where, diag, { ...page.io, keys: listener ? page.keys : null })), perform: page.perform, spokenPhraseLog: page.spokenPhraseLog, liveTexts: async () => [] }),
    walk: (trips, walks) => walkSweep(trips, Object.assign(walks, {
      anchorEnd: anchor(() => page.end), anchorTop: anchor(() => page.top), escape: async () => undefined,
    })),
  };
  const diag = { entries: [], mark: (event: string, fields: Mark) => { marks.push([event, fields]); } };
  const list = await collectByType({ prev: PREV, next: NEXT }, {
    label, deadline: Infinity, diag: diag as never, observed, observedAs: "swept", trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 }, ...options,
  }, seams);
  return { list, observed: observed.swept, mark: marks.find(([event]) => event === "sweep")![1], keys: page.state.keys };
}

/** The page takes the focus before the first `times` sends that match. */
const takesAt = (matches: (send: Send) => boolean, when: When, times = 1): Takes => {
  let taken = 0;
  return (send) => (taken < times && matches(send) ? (taken += 1, when) : null);
};

/**
 * The move's time is read against the key's with a millisecond clock, and a model is faster than that: a `key` move is
 * aged, so it is older than the key that read the neighbour, as it is on a page whose focus moves before the key.
 */
function aged(page: World): World {
  const perform = page.perform;
  page.perform = async (command) => {
    await perform(command);
    if (page.state.focus.focusedAt && !page.state.later && page.state.log.at(-1) !== SPOKEN) page.state.focus = { ...page.state.focus, focusedAt: page.state.focus.focusedAt - 5 };
  };
  return page;
}

/** Every item and no row for the button, and as complete as the untouched page's sweep. */
function assertWhole(swept: Awaited<ReturnType<typeof sweep>>, names: string[], said: string, complete = true) {
  assert.equal(swept.observed.complete, complete, said);
  assert.deepEqual([...swept.list].sort(), [...names].sort(), said);
}

const HEADINGS = ["A", "B", "C", "D", "E", "F", "G"].map((name) => `${name}ardvark, heading`);
const MANY = Array.from({ length: 16 }, (_, at) => `${String.fromCharCode(65 + at)}ardvark, heading`);
/** A capped sweep reads every heading from its two ends and says `budget`: it is not complete, moved or not. */
const SHAPES: Array<[string, string[], boolean, Options, number]> = [
  ["backward", FIELDS, true, {}, BUTTON],
  ["backward, the button above every item", FIELDS, true, {}, -0.5],
  ["backward, the button below every item", FIELDS, true, {}, FIELDS.length - 0.5],
  ["forward from the top, after a capped backward walk", HEADINGS, false, { maxSteps: 4, label: "heading" }, BUTTON],
  ["forward from the top until the walks meet", MANY, false, { maxSteps: 12, census: MANY.length, label: "heading" }, 1.5],
];

for (const [shape, names, complete, options, button] of SHAPES) {
  for (const listener of [true, false]) {
    for (const when of ["key", "said", "row", "gone"] as const) {
      test(`${shape}, listener ${listener}: the focus moved (${when}) around each key in turn loses nothing`, async () => {
        const untouched = await sweep(world(names, { button }), { ...options, listener });
        assertWhole(untouched, names, "untouched", complete);
        if (options.census) assert.equal((untouched.mark.meeting as { met: boolean }).met, true, "the shape meets");
        for (let n = 1; n <= untouched.keys.length; n += 1) {
          for (const times of [1, 2, 3]) {
            // The known limit, below: the walk's first key, with nothing under the button, hears the button's words twice.
            if (n === 1 && times > 1 && when === "said" && button === names.length - 0.5) continue;
            let from = 0;
            const page = aged(world(names, { button, takes: takesAt((send) => send.n >= (from ||= n), when, times) }));
            const swept = await sweep(page, { ...options, listener });
            assertWhole(swept, names, `key ${n}, ${times} times`, complete);
          }
        }
      });
    }
  }
}

test("known limit: the button's own words heard twice running, each time after the key, are kept as a row", async () => {
  const page = world(FIELDS, { button: FIELDS.length - 0.5, takes: takesAt((send) => send.n <= 2, "said", 2) });
  const swept = await sweep(page);
  assert.deepEqual([...swept.list].sort(), [...FIELDS, SPOKEN].sort());
  assert.equal(swept.observed.complete, true);
});

const reading = (at: number) => (send: Send) => send.key === "prev" && send.at === at;

test("moved after a row is read: the sweep goes back and every item is read, with no row for the button", async () => {
  const swept = await sweep(world(FIELDS, { takes: takesAt(reading(5), "row") }));
  assertWhole(swept, FIELDS, "");
  assert.ok(swept.mark.place!.regained >= 1);
});

test("the same wrong neighbour heard twice, with a focus older than the key, is not kept", async () => {
  // Both times the page moves before the key at "Shake", so the key reads the button's neighbour.
  const page = aged(world(FIELDS, { takes: takesAt(reading(5), "key", 2) }));
  const swept = await sweep(page);
  assertWhole(swept, FIELDS, "");
});

test("a row heard again after a focus that moved after its key is kept", async () => {
  // The page answers the cursor's arrival at "Search", twice: the second time the row is taken to be right.
  const page = world(FIELDS, { takes: takesAt(reading(4), "row", 2) });
  const swept = await sweep(page);
  assertWhole(swept, FIELDS, "");
  assert.equal(swept.mark.place!.lost, false);
  assert.equal(swept.mark.place!.sweptAgain, false);
});

test("a move seen by the element alone never confirms a row, and ends placeLost", async () => {
  const page = world(FIELDS, { signal: "element", takes: (send) => (reading(4)(send) ? "row" : null) });
  const swept = await sweep(page);
  assert.equal(swept.observed.complete, false);
  assert.equal(swept.observed.stop?.prev, "placeLost");
});

test("a page that moves the focus on every arrival at one item: bounded, placeLost, not complete", async () => {
  for (const listener of [true, false]) {
    const page = world(FIELDS);
    const perform = page.perform;
    page.perform = async (command) => {
      await perform(command);
      if (page.state.at === 4) Object.assign(page.state, { at: BUTTON, focus: { ...body, tag: "button", element: "1:1", focusEvents: page.state.taken += 1, focusedAt: Date.now() } });
    };
    const swept = await sweep(page, { listener });
    assert.equal(swept.observed.complete, false);
    assert.equal(swept.observed.stop?.prev, "placeLost");
    assert.ok(swept.keys.length < 100, `bounded, but sent ${swept.keys.length} keys`);
  }
});

test("a button focused before the sweep, under content the page keeps inserting above it, changes no key and no row", async () => {
  const untouched = await sweep(world(FIELDS));
  const page = world(FIELDS);
  page.state.focus = { ...body, tag: "button", element: "1:1", identity: "1:1/0", focusEvents: 1, focusedAt: Date.now() };
  const readFocus = page.io.readFocus;
  let inserted = 0;
  // Each read finds it one place further down: its `identity` changes, the element does not.
  page.io.readFocus = async () => ({ ...(await readFocus()), identity: `1:1/${inserted += 1}` });
  const swept = await sweep(page);
  assert.ok(inserted > 5);
  assert.deepEqual(swept.keys, untouched.keys);
  assert.deepEqual(swept.list, untouched.list);
  assert.equal(swept.mark.place, undefined);
});

test("a focus read that fails between two good ones on the same element is no move", async () => {
  const untouched = await sweep(world(FIELDS));
  const page = world(FIELDS);
  page.state.focus = { ...body, tag: "button", element: "1:1", focusEvents: 1 };
  const readFocus = page.io.readFocus;
  let reads = 0;
  page.io.readFocus = async () => ((reads += 1) === 5 ? null as never : readFocus());
  const swept = await sweep(page);
  assert.ok(reads > 5);
  assert.deepEqual(swept.list, untouched.list);
  assert.deepEqual(swept.keys, untouched.keys);
});

test("the press walk: a press that moves the focus takes no row back, and each control is offered once", async () => {
  const offered: string[] = [];
  const page = world(FIELDS, { start: -1 });
  const untouched = await sweep(world(FIELDS, { start: -1 }), { onItem: () => undefined });
  const swept = await sweep(page, { onItem: (phrase) => {
    offered.push(phrase);
    // The press sends the focus to what it opened, and the cursor stays where the next key reads on.
    page.state.focus = { ...body, tag: "button", element: `1:${offered.length}`, focusEvents: page.state.taken += 1, focusedAt: Date.now() };
  } });
  assert.deepEqual(swept.keys, untouched.keys);
  assert.deepEqual(swept.list, untouched.list);
  assert.deepEqual(offered, untouched.list);
  assert.equal(swept.mark.place, undefined);
});

test("a stop voided by a move more often than it may be is placeLost, never a short list that says complete", async () => {
  for (const times of [3, 4, 5, 6, 9]) {
    for (const listener of [true, false]) {
      const page = aged(world(FIELDS, { button: -0.5, takes: takesAt(reading(3), "key", times) }));
      const swept = await sweep(page, { listener });
      if (swept.observed.complete) assertWhole(swept, FIELDS, `${times} times, listener ${listener}`);
      else assert.ok(Object.values(swept.observed.stop!).includes("placeLost"), JSON.stringify(swept.observed.stop));
    }
  }
});

test("the press walk: a row heard again presses nothing, so a move there is the page's own and the sweep goes back", async () => {
  const names = [...FIELDS];
  names[4] = names[2];
  const page = world(names, { start: -1 });
  const perform = page.perform;
  let taken = false;
  page.perform = async (command) => {
    await perform(command);
    // The second "button" is a row already heard: `onItem` does not run for it.
    // Forward: the walk that has a place to go back to when its walk presses.
    if (!taken && (command as Command).by > 0 && page.state.at === 4) { taken = true; page.state.later = "row"; }
  };
  const swept = await sweep(page, { onItem: () => undefined });
  assert.ok((swept.mark.place?.regained ?? 0) >= 1, "the sweep went back to its place");
});
