/**
 * A11-918: AFTER A CANCELLED KEY A SWEEP GOES ON FROM THE LAST ITEM READ, OR SAYS IT DID NOT. Through the real
 * `collectByType`, `walkSweep` and `guardedSweepIo`, over a modelled page: NVDA's browse cursor is at an item, and a page
 * that takes the focus moves the cursor to the field it focused (the two `:19027` records). No NVDA and no speech claim.
 */
import { rs } from "@rstest/core";
import { strict as assert } from "node:assert";
import test from "node:test";

import { collectByType, guardedSweepIo, walkSweep, type CollectSeams } from "./capture-probes.ts";
import { typingFieldIdentity, type CancelledKey, type FocusDescriptor } from "./browse-mode-guard.ts";

// No NVDA here: the settle after an unrecorded key would poll a screen reader that is not there for its whole budget.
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

const body: NonNullable<FocusDescriptor> = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };
const field: NonNullable<FocusDescriptor> = { ...body, tag: "input", type: "text" };

const PREV = { by: -1 };
const NEXT = { by: 1 };
type Command = typeof PREV;

/** `:19027`'s form fields in document order, as the two records hold them. The search edit, which the page focuses, is at 3. */
const FIELDS = ["En English, button", "combo box, collapsed", "button", "Search Emojis or Stickers, edit", "game die, button", "Shake, button", "Resume snow, button"];
const SEARCH = 3;

type Send = { n: number, key: string, at: number };
/** Where the page puts the cursor when it takes the focus before this send; null when it does not. */
type Takes = (send: Send) => number | null;

/** The identity the page-side read gives the field focused by a take that puts the cursor at `to`; null when it gives none. */
type Identify = (to: number) => string | null;
const fieldByPlace: Identify = (to) => `field before ${to}`;

/** The page and NVDA. The cursor is at an item's index, or between two; the document's end is past the last, its top before the first. */
function world(names: string[], { takes = () => null, start = names.length, top = -1, end = names.length, identify = fieldByPlace }: { takes?: Takes, start?: number, top?: number, end?: number, identify?: Identify } = {}) {
  const state = { focus: body, armed: false, sends: 0, at: start, log: [] as string[], keys: [] as string[], reached: 0 };
  const cancelled: CancelledKey[] = [];
  const keys = {
    setKeyCancel: async (on: boolean) => { state.armed = on; },
    cancelledKeys: () => cancelled,
    flush: async () => undefined,
  };
  const take = (to: number) => {
    state.focus = { ...field, identity: identify(to) };
    state.at = to;
    state.log.push("Search, edit text, focus mode");
  };
  const perform = async (command: object) => {
    const by = (command as Command).by;
    const key = by < 0 ? "prev" : "next";
    state.sends += 1;
    state.keys.push(key);
    const to = takes({ n: state.sends, key, at: state.at });
    if (to !== null) {
      take(to);
      if (state.armed) cancelled.push({ key: "F", frame: "" }); else state.reached += 1;
      return;
    }
    const found = by < 0 ? Math.ceil(state.at) - 1 : Math.floor(state.at) + 1;
    if (names[found] === undefined) { state.log.push(`no ${by < 0 ? "previous" : "next"} form field`); return; }
    state.at = found;
    state.log.push(names[found]);
  };
  const io = {
    readFocus: async () => state.focus,
    blur: async () => { state.focus = body; },
    escape: async () => undefined,
    spokenMode: async () => (state.focus === field ? "focus" as const : "browse" as const),
    keys,
  };
  return { state, io, keys, take, perform, end, top, spokenPhraseLog: async () => [...state.log] };
}
type World = ReturnType<typeof world>;

type Mark = Record<string, unknown> & { place?: { regained: number, steps: number, sweptAgain: boolean, lost: boolean } };
type Options = { label?: string, maxSteps?: number, census?: number, onItem?: (phrase: string) => void, deadline?: number, overrun?: string[], keys?: World["keys"] | null };

/** One `collectByType` over the modelled page: its list, what `observed` says of it, its `sweep` mark and the keys sent. */
async function sweep(page: World, { label = "formField", keys = page.keys, deadline = Infinity, ...options }: Options = {}) {
  const marks: Array<[string, Mark]> = [];
  const observed: Record<string, { asked: boolean, complete?: boolean, stop?: { prev: string, next: string } }> = {};
  const anchor = (to: () => number) => async () => { page.state.at = to(); };
  const seams: CollectSeams = {
    pageState: async () => null,
    installLiveTextLog: async () => true,
    sweepIo: async (where, diag) => ({ ...(await guardedSweepIo(where, diag, { ...page.io, keys })), perform: page.perform, spokenPhraseLog: page.spokenPhraseLog }),
    // The real walk decision; only the positioning is the model's. Assigned onto the sweep's own object, which its later positionings call.
    walk: (trips, walks) => walkSweep(trips, Object.assign(walks, {
      anchorEnd: anchor(() => page.end), anchorTop: anchor(() => page.top), escape: async () => undefined,
    })),
  };
  const diag = { entries: [], mark: (event: string, fields: Mark) => { marks.push([event, fields]); } };
  const list = await collectByType({ prev: PREV, next: NEXT }, {
    label, deadline, diag: diag as never, observed, observedAs: "swept", trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 }, ...options,
  }, seams);
  return { list, observed: observed.swept, mark: marks.find(([event]) => event === "sweep")![1], keys: page.state.keys };
}

/** The page takes the focus once, before the first send that matches. */
function once(matches: (send: Send) => boolean, to: number): Takes {
  let taken = false;
  return (send) => {
    if (taken || !matches(send)) return null;
    taken = true;
    return to;
  };
}
const either = (...takes: Takes[]): Takes => (send) => takes.reduce<number | null>((to, take) => to ?? take(send), null);
const reading = (key: "prev" | "next", at: number) => (send: Send) => send.key === key && send.at === at;

const sameList = async (names: string[], takes: Takes, options: Options & { start?: number, top?: number, end?: number } = {}) => {
  const untouched = await sweep(world(names, { start: options.start, top: options.top, end: options.end }), options);
  const page = world(names, { takes, start: options.start, top: options.top, end: options.end });
  const swept = await sweep(page, options);
  assert.deepEqual([...swept.list].sort(), [...untouched.list].sort());
  assert.equal(page.state.reached, 0, "no key reached the page");
  return { swept, untouched };
};

test("backward: the :19027 form fields are all read when the page takes the focus after Shake", async () => {
  const { swept, untouched } = await sameList(FIELDS, once(reading("prev", 5), SEARCH));
  assert.equal(swept.list.length, 7);
  assert.deepEqual(swept.list, untouched.list);
  assert.equal(swept.observed.complete, true);
  assert.deepEqual(swept.mark.place, { regained: 1, steps: 5, sweptAgain: false, lost: false });
});

test("forward from where the backward walk ended: every item is read", async () => {
  const names = ["banner", "navigation", "search", "main", "aside", "footer"];
  const { swept } = await sameList(names, once(reading("next", 2), 4), { label: "landmark", start: 2 });
  assert.equal(swept.list.length, 6);
  assert.equal(swept.observed.complete, true);
});

test("forward from the top, after a capped backward walk: every item is read", async () => {
  const names = ["A", "B", "C", "D", "E", "F", "G"].map((name) => `${name}, heading`);
  const { swept } = await sameList(names, once(reading("next", 1), 3), { label: "heading", maxSteps: 4 });
  assert.equal(swept.mark.forward, "fromTop");
  assert.equal(swept.list.length, 7);
});

test("a name that repeats beside the lost place is not taken for it", async () => {
  const names = ["Alpha, link", "Beta, link", "Read more, link", "Gamma, link", "Delta, link", "Read more, link", "Epsilon, link"];
  const { swept } = await sameList(names, once(reading("prev", 5), 1), { label: "link" });
  assert.equal(swept.list.length, 6);
  assert.equal(swept.observed.complete, true);
});

test("focus taken behind the last item read loses nothing", async () => {
  const { swept } = await sameList(FIELDS, once(reading("prev", 3), 5.5));
  assert.equal(swept.observed.complete, true);
  assert.equal(swept.mark.place?.sweptAgain, false);
});

test("focus taken again at the same item stops the second read back short of going past it", async () => {
  const { swept } = await sameList(FIELDS, either(once(reading("prev", 5), SEARCH), once(reading("prev", 5), SEARCH)));
  assert.equal(swept.observed.complete, true);
  assert.deepEqual(swept.mark.place, { regained: 2, steps: 7, sweptAgain: false, lost: false });
});

test("after a cancelled key, a field the focus read finds also moves the cursor, and the place is had again", async () => {
  const run = () => {
    const page = world(FIELDS, { takes: once(reading("prev", 5), SEARCH) });
    const perform = page.perform;
    let visits = 0;
    page.perform = async (command) => {
      await perform(command);
      // The second time at "game die" is the repeated key (the first is the read back): the next focus read finds the field.
      if (page.state.at === 4 && (visits += 1) === 2) Object.assign(page.state, { focus: field, at: SEARCH });
    };
    return sweep(page);
  };
  const swept = await run();
  assert.equal(swept.list.length, 7);
  assert.equal(swept.observed.complete, true);
  assert.deepEqual([swept.mark.place?.regained, swept.mark.place?.sweptAgain], [2, false]);
});

/** `:19027` with a button that renames itself as the page takes the focus, so the last item read is not there to be had. */
function renaming(tries: number) {
  const names = [...FIELDS];
  let taken = 0;
  return world(names, { takes: (send) => {
    if (taken >= tries || !reading("prev", 5)(send)) return null;
    taken += 1;
    names[5] = `Shaken ${taken}, button`;
    return SEARCH;
  } });
}

test("a place that cannot be had again on either try: not complete, stop placeLost", async () => {
  const swept = await sweep(renaming(2));
  assert.equal(swept.observed.complete, false);
  assert.equal(swept.observed.stop?.prev, "placeLost");
  assert.deepEqual([swept.mark.place?.sweptAgain, swept.mark.place?.lost], [true, true]);
});

test("a place lost once: the kind is swept again and the second list is whole", async () => {
  const swept = await sweep(renaming(1));
  assert.equal(swept.list.length, 7);
  assert.equal(swept.observed.complete, true);
  assert.deepEqual([swept.mark.place?.sweptAgain, swept.mark.place?.lost], [true, false]);
});

test("a cancelled unrecorded tail step is sent again from the document's end", async () => {
  let prevs = 0;
  // The eighth "previous" hears "no previous"; the ninth is the tail step.
  const { swept } = await sameList(FIELDS, (send) => (send.key === "prev" && (prevs += 1) === 9 ? SEARCH : null));
  assert.equal(swept.mark.forward, "tail");
  assert.equal(swept.observed.complete, true);
});

test("a cancelled head step is taken again from the top, in either of its two keys", async () => {
  const names = ["A", "B", "C", "D", "E", "F", "G"].map((name) => `${name}, heading`);
  for (const key of ["next", "prev"] as const) {
    const { swept } = await sameList(names, once((send) => send.key === key && send.at === (key === "next" ? 0 : 1), 5),
      { label: "heading", maxSteps: 4, top: 0 });
    assert.equal(swept.mark.head, "read", key);
    assert.equal(swept.mark.place?.lost, false, key);
  }
});

test("a press walk swept again offers each control once", async () => {
  const names = [...FIELDS];
  const offered: string[] = [];
  let taken = false;
  const page = world(names, { start: -1, takes: (send) => {
    if (taken || !reading("next", 2)(send)) return null;
    taken = true;
    names[2] = "pressed, toggle";
    return 4;
  } });
  const swept = await sweep(page, { onItem: (phrase) => { offered.push(phrase); } });
  assert.equal(swept.mark.place?.sweptAgain, true);
  assert.equal(offered.length, new Set(offered).size);
  assert.equal(offered.filter((phrase) => phrase === "En English, button").length, 1);
});

test("the deadline passing while the place is being had ends the sweep on it, with no second try", async () => {
  const page = world(FIELDS, { takes: once(reading("prev", 5), SEARCH) });
  const perform = page.perform;
  page.perform = async (command) => {
    if ((command as Command).by > 0) await new Promise((resolve) => setTimeout(resolve, 600));
    await perform(command);
  };
  const swept = await sweep(page, { deadline: Date.now() + 300 });
  assert.equal(swept.observed.stop?.prev, "deadline");
  assert.equal(swept.mark.place?.sweptAgain, false);
});

test("no cancelled key: the listener changes no key, no row, no stop and no field of the mark", async () => {
  const listened = await sweep(world(FIELDS));
  const bare = await sweep(world(FIELDS), { keys: null });
  assert.deepEqual(listened.keys, bare.keys);
  assert.deepEqual(listened.list, bare.list);
  assert.deepEqual(listened.observed, bare.observed);
  assert.deepEqual(Object.keys(listened.mark), Object.keys(bare.mark));
  assert.equal(listened.mark.place, undefined);
});

test("a field the focus read finds, with no key cancelled, moves the cursor too, and no item is skipped", async () => {
  const page = world(FIELDS);
  const perform = page.perform;
  let taken = false;
  page.perform = async (command) => {
    await perform(command);
    // The read before the next key finds the field: the cursor is on it and no key was cancelled.
    if (!taken && page.state.at === 5) { taken = true; Object.assign(page.state, { focus: field, at: SEARCH }); }
  };
  const swept = await sweep(page);
  assert.equal(swept.list.length, 7);
  assert.equal(swept.observed.complete, true);
  assert.deepEqual(swept.mark.place, { regained: 1, steps: 5, sweptAgain: false, lost: false });
});

test("a second loss elsewhere is not taken for the first one by a single name or a container suffix", async () => {
  const names = ["Alpha, link", "Read more, link", "Beta, link", "Gamma, link", "Delta, link", "Read more, link", "Omega, link"];
  // Lost just below the second "Read more", then, at the repeated key, near the top.
  const { swept } = await sameList(names, either(once(reading("prev", 5), 4), once(reading("prev", 5), 0.5)), { label: "link" });
  assert.equal(swept.observed.complete, true);
});

test("the item under the caret at the document's end, which the backward walk never read, does not defeat the proof", async () => {
  const names = ["A", "B", "C", "D", "E", "F", "G"].map((name) => `${name}ardvark, link`);
  // `Control+End` leaves the caret ON the last link: the backward walk starts above it, and the tail walk reads it.
  const { swept } = await sameList(names, once(reading("prev", 4), 1.5), { label: "link", start: 6, end: 6 });
  assert.equal(swept.observed.complete, true);
  assert.deepEqual([swept.mark.place?.regained, swept.mark.place?.sweptAgain], [1, false]);
});

test("a deadline on a second try that is not kept is still named as an overrun", async () => {
  const names = [...FIELDS];
  const overrun: string[] = [];
  let prevs = 0;
  let renamed = false;
  const page = world(names, { takes: (send) => {
    if (renamed || !reading("prev", 5)(send)) return null;
    renamed = true;
    names[5] = "Shaken, button";
    return SEARCH;
  } });
  const perform = page.perform;
  page.perform = async (command) => {
    // The second try's first key, from the document's end, outlasts the deadline.
    if (renamed && page.state.at === page.end && (command as Command).by < 0 && (prevs += 1) === 1) await new Promise((resolve) => setTimeout(resolve, 600));
    await perform(command);
  };
  const swept = await sweep(page, { deadline: Date.now() + 300, overrun });
  assert.equal(swept.observed.stop?.prev, "placeLost");
  assert.deepEqual(overrun, ["formField"]);
});

const frame: FocusDescriptor = { ...body, tag: "iframe", crossOrigin: true };

/** The page takes the focus once, after the item at `when` is read, so the next focus read finds `focus` and no key is cancelled. */
function focusFoundAfter(page: World, when: number, focus: FocusDescriptor) {
  const perform = page.perform;
  let taken = false;
  page.perform = async (command) => {
    await perform(command);
    if (!taken && page.state.at === when) { taken = true; Object.assign(page.state, { focus, at: SEARCH }); }
  };
  return page;
}

for (const [name, focus, listener] of [
  ["a field, with no key listener", field, false],
  ["a cross-origin frame, with the key listener", frame, true],
  ["a cross-origin frame, with no key listener", frame, false],
] as const) {
  test(`the focus read finds ${name}: the sweep goes back to its place and reads every field`, async () => {
    const page = focusFoundAfter(world(FIELDS), 5, focus);
    const swept = await sweep(page, listener ? {} : { keys: null });
    assert.equal(swept.list.length, 7);
    assert.equal(swept.observed.complete, true);
    assert.equal(swept.mark.place?.regained, 1);
    assert.equal(swept.mark.keysCancelled === null, !listener);
  });
}

test("with no key listener, a place that cannot be had again on either try: not complete, stop placeLost", async () => {
  const names = [...FIELDS];
  const page = world(names);
  const perform = page.perform;
  let taken = 0;
  page.perform = async (command) => {
    await perform(command);
    if (taken < 2 && (command as Command).by < 0 && page.state.at === 5) {
      names[5] = `Shaken ${taken += 1}, button`;
      Object.assign(page.state, { focus: field, at: SEARCH });
    }
  };
  const swept = await sweep(page, { keys: null });
  assert.equal(swept.observed.complete, false);
  assert.equal(swept.observed.stop?.prev, "placeLost");
});

test("a focus read that fails in mid-sweep presses no key to go back, and the list is whole", async () => {
  for (const keys of [null, undefined]) {
    const untouched = await sweep(world(FIELDS), { keys });
    const page = world(FIELDS);
    const readFocus = page.io.readFocus;
    let failed = false;
    page.io.readFocus = async () => {
      if (failed || page.state.at !== 5) return readFocus();
      failed = true;
      return null as never;
    };
    const swept = await sweep(page, { keys });
    assert.equal(failed, true);
    assert.deepEqual(swept.keys, untouched.keys);
    assert.deepEqual(swept.list, untouched.list);
    assert.equal(swept.observed.complete, true);
  }
});

test("with no key listener, a page that takes the focus again during every read back ends the sweep, not complete", async () => {
  const page = world(FIELDS);
  const perform = page.perform;
  let taken = false;
  page.perform = async (command) => {
    await perform(command);
    taken ||= page.state.at === 5;
    // From "Shake" on, every key leaves the field focused again, so no way back can be read through.
    if (taken) Object.assign(page.state, { focus: field, at: SEARCH });
  };
  const swept = await sweep(page, { keys: null });
  assert.equal(swept.observed.complete, false);
  assert.equal(swept.observed.stop?.prev, "browseModeNotEstablished");
  assert.ok(swept.keys.length < 40, `bounded, but sent ${swept.keys.length} keys`);
});

/** Counts the keys sent while a field has the focus: with no listener, those are typed into the page. */
function typedKeys(page: World) {
  const typed = { count: 0 };
  const perform = page.perform;
  page.perform = async (command) => {
    if (page.state.focus === field) typed.count += 1;
    await perform(command);
  };
  return typed;
}

test("with no key listener, a field focused again during the way back is read before the key, not typed into", async () => {
  const page = world(FIELDS);
  const perform = page.perform;
  let taken = 0;
  page.perform = async (command) => {
    await perform(command);
    // The second arrival at "Shake" is the last key of the way back.
    if (taken < 2 && (command as Command).by < 0 && page.state.at === 5) { taken += 1; Object.assign(page.state, { focus: field, at: SEARCH }); }
  };
  const typed = typedKeys(page);
  const swept = await sweep(page, { keys: null });
  assert.equal(taken, 2);
  assert.equal(typed.count, 0);
  assert.equal(swept.list.length, 7);
  assert.equal(swept.observed.complete, true);
});

test("with no key listener, a field focused while a tail step is positioned is not typed into", async () => {
  const page = world(FIELDS);
  const perform = page.perform;
  let prevs = 0;
  let armed = false;
  page.perform = async (command) => {
    await perform(command);
    // The eighth "previous" hears "no previous"; the read before the tail step finds the field.
    if ((command as Command).by < 0 && (prevs += 1) === 8) { armed = true; Object.assign(page.state, { focus: field, at: SEARCH }); }
  };
  const { end } = page;
  let positionings = 0;
  Object.defineProperty(page, "end", { get: () => {
    // The first positioning is the tail walk's own, before that read; the second is the one that gets the place back.
    if (armed && (positionings += 1) === 2) page.state.focus = field;
    return end;
  } });
  const typed = typedKeys(page);
  const swept = await sweep(page, { keys: null });
  assert.ok(positionings >= 2);
  assert.equal(typed.count, 0);
  // The tail step is not sent a second time, so the kind is swept again, and that list is whole.
  assert.equal(swept.mark.place?.sweptAgain, true);
  assert.equal(swept.list.length, 7);
});

/** `:19027`'s graphics in document order, the reverse of the list job `fj-20261223T154249Z-39e80e` (worker 0.30.5) recorded. */
const GRAPHICS = [
  "content info landmark, Visit the Zedge Website in Your Browser, graphic, link",
  "Download Zedge on the Apple App Store, graphic, link",
  "Download Zedge on the Google Play Store, graphic, link",
  "Zedge logo, graphic, link",
  "Emojipedia Logo, graphic, visited, same page, link",
  "main landmark, Draft Emoji List for 2027 slash 2028 Unveiled, graphic, link",
  "10 Years of Emoji Gender Sequences: What Came Before and After, graphic, link",
  "Where Can (And Can't) A Hedgehog Stargaze, graphic, link",
  "Card Image, graphic, link",
  "CTA image, graphic, link",
  "Teddy Bear Holding Heart, graphic, link",
  "Triceratops Smiling, graphic, link",
  "Bunny Holding Carrot, graphic, link",
  "Quokka Smiling, graphic, link",
  "A Small Brown Platypus, graphic, link",
  "Golden Retriever Smiling, graphic, link",
  "Tiger With Heart, graphic, link",
  "Emojipedia seasonal snow globe, region, Emojipedia logo, graphic, heading, Emojipedia, level 1",
  "navigation landmark, Emojipedia logo, graphic, visited, same page, link",
].reverse();

/**
 * The page brings itself to its top when the cursor arrives at the second graphic from below, and takes the focus before
 * the next send; its search field lies between the first graphic and the second.
 */
function atEachTop(): Takes {
  let below = false;
  return ({ at }) => {
    const arrived = below && at === 1;
    below = at > 1;
    return arrived ? 0.5 : null;
  };
}

async function sweepGraphics(identify?: Identify) {
  const page = world(GRAPHICS, { takes: atEachTop(), identify });
  const swept = await sweep(page, { label: "graphic" });
  assert.equal(page.state.reached, 0, "no key reached the page");
  return swept;
}

/** What both 0.30.7 jobs recorded: each full read back sets off the next steal, until the key's sends are used up. */
function assertGaveUp(swept: Awaited<ReturnType<typeof sweep>>) {
  assert.equal(swept.list.length, 18);
  assert.equal(swept.observed.complete, false);
  assert.deepEqual(swept.mark.keysCancelled, { count: 4, pressedAgain: 3, late: 0, gaveUp: true });
  assert.deepEqual(swept.mark.place, { regained: 3, steps: 57, sweptAgain: false, lost: false });
}

test("the :19027 graphics are all read: the same field the second time proves the place in one step (A11-981)", async () => {
  const swept = await sweepGraphics(() => "the search field");
  assert.deepEqual([...swept.list].sort(), [...GRAPHICS].sort());
  assert.equal(swept.observed.complete, true);
  assert.deepEqual(swept.mark.keysCancelled, { count: 2, pressedAgain: 2, late: 0, gaveUp: false });
  assert.deepEqual(swept.mark.place, { regained: 2, steps: 20, sweptAgain: false, lost: false });
});

test("the same announcement after one step, from a different field, is no proof by itself", async () => {
  let fields = 0;
  assertGaveUp(await sweepGraphics(() => `field ${fields += 1}`));
});

test("a field with no identity is read back in full", async () => {
  assertGaveUp(await sweepGraphics(() => null));
});

test("a check that reads no field does not keep the identity of the one before", async () => {
  let losses = 0;
  assertGaveUp(await sweepGraphics(() => ((losses += 1) === 2 ? null : "the search field")));
});

test("a first loss found by the focus read, with no key cancelled, names its field too", async () => {
  const page = world(GRAPHICS, { takes: atEachTop(), identify: () => "the search field" });
  const perform = page.perform;
  let found = false;
  page.perform = async (command) => {
    const from = page.state.at;
    await perform(command);
    // The first time the page takes the focus is before the next read, which finds the field.
    if (found || !(from > 1 && page.state.at === 1)) return;
    found = true;
    Object.assign(page.state, { focus: { ...field, identity: "the search field" }, at: 0.5 });
  };
  const swept = await sweep(page, { label: "graphic" });
  assert.equal(swept.list.length, 19);
  assert.equal(swept.observed.complete, true);
  assert.deepEqual(swept.mark.keysCancelled, { count: 1, pressedAgain: 1, late: 0, gaveUp: false }, "only the second loss cancelled a key");
  assert.deepEqual(swept.mark.place, { regained: 2, steps: 20, sweptAgain: false, lost: false });
});

test("a field's identity is not taken from an element no key would be typed into", () => {
  assert.equal(typingFieldIdentity({ ...field, identity: "a" }), "a");
  assert.equal(typingFieldIdentity({ ...body, tag: "x-search", identity: "a" }), null, "a closed shadow root's host");
  assert.equal(typingFieldIdentity({ ...body, tag: "x-search", role: "combobox", identity: "a" }), null, "one that says it is a field");
  assert.equal(typingFieldIdentity({ ...body, tag: "div", editable: true, identity: "a" }), "a");
  assert.equal(typingFieldIdentity(field), null);
});
