/**
 * A11-1080: A SWEEP GOES BACK TO ITS PLACE WHEN THE PAGE MOVES THE FOCUS TO ANY ELEMENT. Through the real `collectByType`,
 * `walkSweep` and `guardedSweepIo`, over a modelled page: NVDA's browse cursor is at an item, and a page that focuses a
 * button moves the cursor to it and says it. No key is cancelled. No NVDA and no speech claim.
 */
import { rs } from "@rstest/core";
import { strict as assert } from "node:assert";
import test from "node:test";

import { collectByType, guardedSweepIo, sweepInDirection, walkSweep, type CollectSeams } from "./capture-probes.ts";
import { focusMoveWatch, type CancelledKey, type FocusDescriptor, type FocusMove } from "./browse-mode-guard.ts";

rs.mock("./capture-setup.ts", () => ({
  // Late speech is read from NVDA itself, past the sweep's io: a test puts it on `globalThis.lateSpeech`.
  nvda: { keyboardCommands: {}, spokenPhraseLog: async () => (globalThis as { lateSpeech?: string[] }).lateSpeech ?? [] },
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

/** The end anchor at the top: the backward walk hears nothing, and the forward walk presses every control. */
function forwardPresses(takes?: Takes): World {
  const page = world(FIELDS, { start: -1, takes });
  page.end = -1;
  return page;
}

test("the press walk: a press that moves the focus takes no row back, and each control is offered once", async () => {
  const offered: string[] = [];
  const page = forwardPresses();
  const untouched = await sweep(forwardPresses(), { onItem: () => undefined });
  const swept = await sweep(page, { onItem: (phrase) => {
    offered.push(phrase);
    // The press sends the focus to what it opened, and the cursor stays where the next key reads on.
    page.state.focus = { ...body, tag: "button", element: `1:${offered.length}`, focusEvents: page.state.taken += 1, focusedAt: Date.now() };
  } });
  assert.deepEqual(swept.keys, untouched.keys);
  assert.deepEqual(swept.list, untouched.list);
  assert.deepEqual(offered, untouched.list);
  assert.equal(offered.length, FIELDS.length);
  assert.equal(swept.mark.place, undefined);
});

test("the press walk: a move that is the page's own takes no row back either, so no control is pressed twice", async () => {
  for (const at of [2, 4, FIELDS.length - 1]) {
    const offered: string[] = [];
    let taken = false;
    const page = forwardPresses((send) => {
      if (taken || send.key !== "next" || send.at !== at - 1) return null;
      taken = true;
      return "key"; // after the press before it has been accounted for
    });
    await sweep(page, { onItem: (phrase) => { offered.push(phrase); } });
    assert.equal(taken, true);
    assert.equal(offered.length, new Set(offered).size, `after row ${at}: ${offered.join("; ")}`);
  }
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

test("a move between the check and the first key is seen: the check's reads are what a key's read is compared with", async () => {
  const page = world(FIELDS);
  let moved = false;
  // The first end anchor is where the page takes the focus, after the check and before any key.
  Object.defineProperty(page, "end", { get: () => {
    if (!moved) {
      moved = true;
      queueMicrotask(() => { page.state.at = BUTTON; page.state.focus = { ...body, tag: "button", element: "1:1", focusEvents: 1, focusedAt: Date.now() }; });
    }
    return FIELDS.length;
  } });
  const swept = await sweep(page);
  assertWhole(swept, FIELDS, "");
});

test("a page that moves the focus on every arrival never reads as browse mode lost", async () => {
  const page = world(FIELDS);
  const perform = page.perform;
  page.perform = async (command) => {
    await perform(command);
    if (page.state.at === 4) Object.assign(page.state, { at: BUTTON, focus: { ...body, tag: "button", element: "1:1", focusEvents: page.state.taken += 1, focusedAt: Date.now() } });
  };
  const swept = await sweep(page);
  assert.equal(swept.mark.place!.sweptAgain, true, "the second try ran");
  assert.ok(!Object.values(swept.observed.stop!).includes("browseModeNotEstablished"), JSON.stringify(swept.observed.stop));
});

test("a field that keeps taking the focus on the way back is still browse mode not established, not a move", async () => {
  const page = world(FIELDS);
  const perform = page.perform;
  let events = 0;
  page.perform = async (command) => {
    await perform(command);
    if (events > 0 || page.state.at === 4) page.state.focus = { ...body, tag: "input", type: "text", element: "1:9", focusEvents: events += 1 };
  };
  const swept = await sweep(page);
  assert.equal(swept.observed.stop?.prev, "browseModeNotEstablished");
});

test("a listener that cannot be armed after a move is browse mode not established", async () => {
  const page = world(FIELDS, { takes: takesAt(reading(5), "row") });
  page.keys.setKeyCancel = async () => { if (page.state.taken > 0) throw new Error("gone"); };
  const swept = await sweep(page);
  assert.equal(swept.observed.stop?.prev, "browseModeNotEstablished");
});

test("the reads a walk makes for itself wait for no scroll that has not happened", async () => {
  const asked: boolean[] = [];
  const page = world(FIELDS);
  const readSettled = async (_previous: string | null, always: boolean) => { asked.push(always); return { scroll: "0,0", focus: page.state.focus, waitedMs: 0 }; };
  Object.assign(page.io, { readSettled });
  await sweep(page, { maxSteps: 3, onItem: () => undefined });
  assert.ok(asked.length > 3);
  assert.ok(!asked.includes(true));
});

test("a walk that ends on a row asks once for it: no read for the rows before", async () => {
  const count = async (maxSteps: number) => {
    const page = world(MANY);
    let reads = 0;
    const readFocus = page.io.readFocus;
    page.io.readFocus = async () => { reads += 1; return readFocus(); };
    const io = { ...(await guardedSweepIo("sweep:heading", { entries: [], mark: () => undefined } as never, page.io)), perform: page.perform, spokenPhraseLog: page.spokenPhraseLog, liveTexts: async () => [] };
    reads = 0;
    await sweepInDirection(PREV, context({ maxSteps }), io);
    return reads;
  };
  // One before each key and one for the last row.
  assert.deepEqual([await count(3), await count(6)], [4, 7]);
});

const context = (extra: Record<string, unknown> = {}) => ({
  label: "heading", out: [] as string[], seenKeys: new Set<string>(), trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 },
  deadline: Infinity, diag: {} as never, onItem: null, ...extra,
});

/**
 * One direction over a scripted NVDA: `said[n]` is what the n-th key speaks (`""`: nothing yet, it comes late).
 * `moves[n]`: the read before the n-th key finds the focus moved. `ends`: the keys after which a walk's end finds it moved.
 */
async function scripted(said: string[], { moves = {}, ends = [], maxSteps }: { moves?: Record<number, FocusMove>, ends?: number[], maxSteps?: number } = {}) {
  const log: string[] = [];
  const late = globalThis as { lateSpeech?: string[] };
  let keys = 0;
  let asked = 0;
  const io = {
    perform: async () => {
      const phrase = said[keys] ?? "no next heading";
      keys += 1;
      if (phrase.startsWith("late:")) late.lateSpeech = [...log, phrase.slice(5)];
      else if (phrase) log.push(phrase);
      else late.lateSpeech = [...log]; // nothing, and nothing later
    },
    spokenPhraseLog: async () => {
      const now = [...log];
      if (late.lateSpeech && now.length < late.lateSpeech.length) { const held = late.lateSpeech.at(-1)!; queueMicrotask(() => log.push(held)); }
      return now;
    },
    liveTexts: async () => [],
    consumeStrayMove: () => { const move = moves[asked] ?? null; asked += 1; return move; },
    movedSince: async () => (ends.includes(keys) ? { focusedAt: null } : null),
  };
  const ctx = context({ maxSteps });
  const result = await sweepInDirection(PREV, ctx, io);
  late.lateSpeech = undefined;
  return { result: result as { stop: string, steps: number, stopPhrase?: string, silentRetries?: number }, out: ctx.out, keys };
}

const OLD: FocusMove = { focusedAt: null };
const NEWER: FocusMove = { focusedAt: Number.MAX_SAFE_INTEGER };

test("a row is taken back three times and no more: the fourth doubt ends the walk placeLost, naming where", async () => {
  const three = await scripted(["Item a", "Item b", "Item b", "Item b", "Item b"], { moves: { 2: OLD, 3: OLD, 4: OLD } });
  assert.deepEqual([three.out, three.result.stop], [["Item a", "Item b"], "exhausted"]);
  const four = await scripted(["Item a", "Item b", "Item b", "Item b", "Item b"], { moves: { 2: OLD, 3: OLD, 4: OLD, 5: OLD } });
  assert.deepEqual(four.result, { stop: "placeLost", steps: 2, stopPhrase: "Item b" });
});

test("a row is kept only when it is the one taken back, heard again after a focus newer than its key", async () => {
  const kept = await scripted(["Item a", "Item b", "Item b"], { moves: { 2: NEWER, 3: NEWER } });
  assert.deepEqual([kept.out, kept.keys], [["Item a", "Item b"], 4]);
  const other = await scripted(["Item a", "Stolen", "Item b", "Item c"], { moves: { 2: NEWER, 3: NEWER } });
  assert.deepEqual(other.out, ["Item a", "Item c"], "another row there is taken back too");
});

const SAME = "Item a";

test("after a row is taken back its repeats are counted from nothing", async () => {
  const same = Array.from({ length: 50 }, () => SAME);
  const untouched = await scripted(same);
  assert.deepEqual([untouched.result.stop, untouched.keys], ["repeat", 26]);
  // Taken back before the eleventh key: that key's row is the first of a new count.
  const swept = await scripted(same, { moves: { 10: OLD } });
  assert.deepEqual([swept.result.stop, swept.keys], ["repeat", 36]);
});

test("a stop is voided three times in one place and no more", async () => {
  const end = "no next heading";
  const three = await scripted(["Item a", end, end, end, end], { ends: [2, 3, 4] });
  assert.deepEqual([three.result.stop, three.keys], ["exhausted", 5]);
  const four = await scripted(["Item a", end, end, end, end], { ends: [2, 3, 4, 5] });
  assert.deepEqual([four.result.stop, four.keys], ["placeLost", 5]);
});

test("a voided stop uses up none of the walk's cap", async () => {
  const swept = await scripted(["Item a", "no next heading", "Item b", "Item c", "Item d"], { ends: [2], maxSteps: 3 });
  assert.deepEqual([swept.out, swept.keys], [["Item a", "Item b", "Item c"], 4]);
});

test("late speech is still a row, its repeats still count, and silence still says how often it was asked", async () => {
  const late = await scripted(["Item a", "late:Item b", "Item c"]);
  assert.deepEqual(late.out, ["Item a", "Item b", "Item c"]);
  assert.deepEqual(late.result, { stop: "exhausted", steps: 3, stopPhrase: "Item c" }, "no more than a stop says");
  const repeated = await scripted(Array.from({ length: 50 }, (_, at) => (at === 10 ? `late:${SAME}` : SAME)));
  assert.deepEqual([repeated.result.stop, repeated.keys], ["repeat", 26]);
  const silent = await scripted(["Item a", ""]);
  assert.deepEqual([silent.result.stop, silent.result.silentRetries, silent.result.steps], ["silent", 3, 1]);
});

test("the focus watch: what is a move and what is not", () => {
  const at = (element: string | null | undefined, focusEvents?: number, focusedAt?: number) => ({ ...body, element, focusEvents, focusedAt });
  const moved = (...reads: FocusDescriptor[]) => {
    const watch = focusMoveWatch();
    reads.forEach(watch.see);
    return watch.take();
  };
  assert.equal(moved(at("a", 1)), null, "the first read");
  assert.equal(moved(at("a", 1), null, at("a", 1)), null, "a failed read between");
  assert.equal(moved(at("a", 1), at(null, 1)), null, "back to the body with no event");
  assert.equal(moved(at("a", 1), at(undefined, 1)), null, "a read that names no element");
  assert.equal(moved(at(null, undefined), at(null, 0)), null, "no count is a count of none");
  assert.deepEqual(moved(at("a", 1), at("b", 1)), { focusedAt: null }, "another element, no time known");
  assert.deepEqual(moved(at("a", 1), at("a", 2, 7)), { focusedAt: 7 }, "another event");
});

/** The walks still meet, and remove the same rows, when a row of either is taken back: a row heard twice would break the run. */
test("a row taken back is unheard by the meeting too", async () => {
  const options = { label: "heading", maxSteps: 12, census: MANY.length };
  const meeting = (swept: Awaited<ReturnType<typeof sweep>>) => swept.mark.meeting as { met: boolean, run: number, rowsRemoved: number };
  // `top: 0`: the caret is put ON the first item, so the step off and back reads it as the page's first (the head).
  const untouched = await sweep(world(MANY, { button: 1.5, top: 0 }), options);
  assert.equal(meeting(untouched).met, true);
  for (const [name, button, takes] of [
    // The button stands close below the backward walk's row: the way back is bounded by the walk's cap.
    ["backward", 5.5, takesAt((send) => send.key === "prev" && send.at === 6, "row")],
    ["forward", 1.5, takesAt((send) => send.key === "next" && send.at === 4, "row")],
    ["head", 1.5, takesAt((send) => send.key === "prev" && send.at === 1, "row")],
    ["head, twice", 1.5, takesAt((send) => send.key === "prev" && send.at <= 2 && send.at >= 1, "key", 2)],
  ] as const) {
    const page = aged(world(MANY, { button, top: 0, takes }));
    const swept = await sweep(page, options);
    assert.ok(page.state.taken > 0, `${name}: the page did take the focus`);
    assert.deepEqual(meeting(swept), meeting(untouched), name);
    assert.equal(swept.mark.place!.sweptAgain, false, `${name}: on the first try`);
  }
});

test("a move seen only by the check of a failed read still sends the sweep back", async () => {
  const page = world(FIELDS, { takes: takesAt(reading(5), "row") });
  const readFocus = page.io.readFocus;
  let failed = false;
  page.io.readFocus = async () => {
    if (failed || page.state.taken === 0) return readFocus();
    failed = true;
    return null as never;
  };
  const swept = await sweep(page);
  assert.equal(failed, true);
  assertWhole(swept, FIELDS, "");
});

test("a key given up is a place lost only when it was the page's moves that gave it up", async () => {
  const gaveUp = async (arm: boolean, verdict: "ready" | "moved") => {
    const page = world(FIELDS);
    const keys = { ...page.keys, setKeyCancel: async () => { if (!arm) throw new Error("gone"); } };
    const io = await guardedSweepIo("sweep:formField", { entries: [], mark: () => undefined } as never, { ...page.io, keys });
    await io.beforeKey!("formField");
    page.state.focus = { ...body, tag: "button", element: "1:1", focusEvents: 1 };
    await io.beforeKey!("formField");
    assert.equal(await io.press!(async () => undefined, async () => verdict, true), false);
    return io.lostToMoves!();
  };
  assert.equal(await gaveUp(true, "moved"), true);
  assert.equal(await gaveUp(false, "ready"), false, "the listener could not be armed");
});

test("the press walk: a move that lands after the press was accounted for presses no control twice", async () => {
  for (let pressed = 1; pressed <= FIELDS.length; pressed += 1) {
    const offered: string[] = [];
    const page = forwardPresses();
    const readFocus = page.io.readFocus;
    let readsLeft = 0;
    // The first read after a press accounts for it; the page moves the focus before the one after that.
    page.io.readFocus = async () => {
      if (readsLeft > 0 && (readsLeft -= 1) === 0) page.state.focus = { ...body, tag: "button", element: "late", focusEvents: page.state.taken += 1, focusedAt: Date.now() };
      return readFocus();
    };
    await sweep(page, { onItem: (phrase) => { if (offered.push(phrase) === pressed) readsLeft = 2; } });
    assert.equal(page.state.taken, 1, `after press ${pressed}: the page did take the focus`);
    assert.deepEqual(offered, [...new Set(offered)], `after press ${pressed}: ${offered.join("; ")}`);
  }
});

test("the press walk: a cap reached as the page moves the focus sends no key more", async () => {
  const options = { maxSteps: 3 };
  const untouched = await sweep(forwardPresses(), { ...options, onItem: () => undefined });
  const page = forwardPresses();
  const readFocus = page.io.readFocus;
  let readsLeft = 0;
  let pressed = 0;
  page.io.readFocus = async () => {
    if (readsLeft > 0 && (readsLeft -= 1) === 0) page.state.focus = { ...body, tag: "button", element: "late", focusEvents: page.state.taken += 1, focusedAt: Date.now() };
    return readFocus();
  };
  const swept = await sweep(page, { ...options, onItem: () => { if ((pressed += 1) === options.maxSteps) readsLeft = 2; } });
  // Nothing is read at the walk's end to ask about a row it will not take back, and no key follows.
  assert.deepEqual(swept.keys, untouched.keys);
});
