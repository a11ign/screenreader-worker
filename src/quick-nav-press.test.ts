/**
 * A11-915: A KEY THE PAGE'S LISTENER CANCELS IS PRESSED AGAIN, through the real `guardedSweepIo`, `sweepInDirection` and
 * `collectByType`. The listener, the page's focus and NVDA's speech are scripted; `quick-nav-press-chromium.test.ts` has
 * the listener in a real page.
 */
import { afterEach, beforeEach, rs } from "@rstest/core";
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
beforeEach(() => standInTimers.useStandInClock());
afterEach(() => standInTimers.useRealClock());
import { strict as assert } from "node:assert";
import test from "node:test";

import { collectByType, guardedSweepIo, sweepInDirection, typeInWindow, walkSweep, type CollectSeams } from "./capture-probes.ts";
import { startInputWatch, type CancelledKey, type FocusDescriptor } from "./browse-mode-guard.ts";

// The tail step waits for NVDA to go quiet, and there is no NVDA here: its log read fails, and takes time to. One that
// answers at once makes the wait spin out its bound read by read.
rs.mock("@guidepup/guidepup", () => ({
  nvda: {
    keyboardCommands: {},
    spokenPhraseLog: () => new Promise((_resolve, reject) => { setTimeout(() => reject(new Error("NVDA is not running")), 100); }),
  },
}));

const body: FocusDescriptor = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };
const field: FocusDescriptor = { ...body, tag: "input", type: "text" };
const FIELD_SPEECH = "Search, edit text, focus mode";
const headings = ["Alpha, heading", "Beta, heading"];

type Mark = [string, Record<string, unknown>];

/**
 * The page and NVDA. `cancel` says, for the nth send, whether the page took focus just before it, so the listener
 * cancelled the key. A key NVDA keeps reads the next heading, then "no next heading".
 */
function world(cancel: (send: number) => boolean = () => false) {
  const state = { focus: body, armed: false, sends: 0, reached: 0, escapes: 0, read: 0, log: [] as string[] };
  const cancelled: CancelledKey[] = [];
  const keys = {
    setKeyCancel: async (on: boolean) => { state.armed = on; },
    cancelledKeys: () => cancelled,
    flush: async () => undefined,
  };
  const perform = async () => {
    state.sends += 1;
    if (cancel(state.sends)) {
      state.focus = field;
      state.log.push(FIELD_SPEECH);
      if (state.armed) cancelled.push({ key: "H", frame: "" }); else state.reached += 1;
      return;
    }
    state.log.push(headings[state.read] ?? "no next heading");
    state.read += 1;
  };
  const io = {
    readFocus: async () => state.focus,
    blur: async () => { state.focus = body; },
    escape: async () => { state.escapes += 1; },
    keys,
  };
  return { state, cancelled, keys, io, perform, spokenPhraseLog: async () => [...state.log] };
}

const diagInto = (marks: Mark[], entries: unknown[] = []) =>
  ({ entries, mark: (name: string, fields: Record<string, unknown>) => { marks.push([name, fields]); } }) as never;

async function guarded(page: ReturnType<typeof world>, marks: Mark[] = [], entries: unknown[] = []) {
  const swept = await guardedSweepIo("sweep:heading", diagInto(marks, entries), page.io);
  return { ...swept, perform: page.perform, spokenPhraseLog: page.spokenPhraseLog };
}

const ctx = (out: string[]) => ({
  label: "heading", out, seenKeys: new Set<string>(), trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 },
  deadline: Infinity, diag: {} as never, onItem: null,
});

async function swept(page: ReturnType<typeof world>, marks: Mark[] = []) {
  const out: string[] = [];
  const io = await guarded(page, marks);
  const result = await sweepInDirection({}, ctx(out), io);
  return { out, result, io, tally: await io.endKeyCancel!() };
}

test("a cancelled key is pressed again, and is not a step", async () => {
  const untouched = await swept(world());
  const marks: Mark[] = [];
  const page = world((send) => send === 2);
  const { out, result, tally } = await swept(page, marks);
  assert.deepEqual(out, untouched.out);
  assert.equal(result.stop, "exhausted");
  assert.equal(result.steps, untouched.result.steps);
  assert.equal(page.state.sends, 4);
  assert.deepEqual(tally, { count: 1, pressedAgain: 1, late: 0, gaveUp: false });
  assert.equal(page.state.reached, 0, "no key reached the page");
});

test("the check after a cancelled key blurs and sends Escape although focus reads clear", async () => {
  const marks: Mark[] = [];
  const page = world((send) => send === 1);
  // The page lets go of the field before the check reads focus.
  const perform = page.perform;
  page.perform = async () => { await perform(); page.state.focus = body; };
  await swept(page, marks);
  const check = marks.find(([, fields]) => fields.where === "sweep:heading:keyCancelled")![1];
  assert.deepEqual([check.before, check.blurred, check.escaped], ["clear", true, true]);
  assert.equal(page.state.escapes, 1);
});

test("four cancelled sends end the sweep, not exhausted, and the other direction presses nothing", async () => {
  const page = world(() => true);
  const out: string[] = [];
  const io = await guarded(page);
  const back = await sweepInDirection({}, ctx(out), io);
  const forward = await sweepInDirection({}, ctx(out), io);
  assert.equal(back.stop, "browseModeNotEstablished");
  assert.equal(forward.stop, "browseModeNotEstablished");
  assert.equal(page.state.sends, 4);
  assert.deepEqual(out, []);
  assert.deepEqual(await io.endKeyCancel!(), { count: 4, pressedAgain: 3, late: 0, gaveUp: true });
});

test("in a sealed dialog the held Escape means the key is not pressed again", async () => {
  const page = world((send) => send === 1);
  // The sealed modal of A11-819 holds every Escape; with no browser here its open state cannot be read, which holds too.
  const io = await guarded(page, [], [{ event: "sealedModal", entered: true, name: "consent" }]);
  const result = await sweepInDirection({}, ctx([]), io);
  assert.equal(result.stop, "browseModeNotEstablished");
  assert.equal(page.state.sends, 1);
  assert.equal(page.state.escapes, 0);
  assert.deepEqual(await io.endKeyCancel!(), { count: 1, pressedAgain: 0, late: 0, gaveUp: false });
});

test("the speech of the field that took focus is not a row", async () => {
  const page = world((send) => send === 1);
  const { out } = await swept(page);
  assert.deepEqual(out, headings);
});

test("a cancellation reported after its step was read stops the sweep", async () => {
  const page = world();
  const perform = page.perform;
  page.perform = async () => {
    await perform();
    // Reported during the second step's log read, after the round trip that followed its key.
    if (page.state.sends === 2) setImmediate(() => page.cancelled.push({ key: "H", frame: "" }));
  };
  const io = await guarded(page);
  const result = await sweepInDirection({}, ctx([]), {
    ...io, spokenPhraseLog: async () => { await new Promise((resolve) => setImmediate(resolve)); return [...page.state.log]; },
  });
  assert.equal(result.stop, "browseModeNotEstablished");
  assert.equal(page.state.sends, 2);
  assert.deepEqual(await io.endKeyCancel!(), { count: 1, pressedAgain: 0, late: 1, gaveUp: false });
});

test("a key is not pressed when the listener cannot be armed", async () => {
  const page = world();
  page.keys.setKeyCancel = async () => { throw new Error("no page"); };
  const { result } = await swept(page);
  assert.equal(result.stop, "browseModeNotEstablished");
  assert.equal(page.state.sends, 0);
});

/** `collectByType`'s real path, with `walk` in place of the walk decision. */
async function collected(page: ReturnType<typeof world>, walk: CollectSeams["walk"], keys: typeof page.keys | null = page.keys) {
  const marks: Mark[] = [];
  const observed: Record<string, { complete?: boolean }> = {};
  const seams: CollectSeams = {
    pageState: async () => null,
    installLiveTextLog: async () => true,
    sweepIo: async (where, diag) => ({ ...(await guardedSweepIo(where, diag, { ...page.io, keys })), perform: page.perform, spokenPhraseLog: page.spokenPhraseLog }),
    walk,
  };
  const run = collectByType({ prev: {}, next: {} }, { ...ctx([]), diag: diagInto(marks), observed, observedAs: "headings" } as never, seams);
  return { run, marks, observed, mark: () => marks.find(([event]) => event === "sweep")![1] };
}

const realWalk: CollectSeams["walk"] = (trips, walks) =>
  walkSweep(trips, { ...walks, anchorEnd: async () => {}, anchorTop: async () => {}, escape: async () => {}, tailStep: async () => {} });

test("a cancelled key of the unrecorded tail step is pressed again", async () => {
  const page = world((send) => send === 1);
  let anchored = 0;
  const { run, mark } = await collected(page, (async (_trips: never, walks: { tailStep: () => Promise<void> }) => {
    Object.assign(walks, { anchorEnd: async () => { anchored += 1; } });
    await walks.tailStep();
    return {};
  }) as never);
  await run;
  assert.equal(page.state.sends, 2);
  assert.equal(page.state.reached, 0);
  assert.equal(anchored, 1, "A11-918: from the document's end again, not from the field");
  assert.deepEqual(mark().keysCancelled, { count: 1, pressedAgain: 1, late: 0, gaveUp: false });
});

test("the listener is off after a sweep that ended, and the mark has zeros", async () => {
  const page = world();
  const { run, mark, observed } = await collected(page, realWalk);
  await run;
  assert.equal(page.state.armed, false);
  assert.deepEqual(mark().keysCancelled, { count: 0, pressedAgain: 0, late: 0, gaveUp: false });
  assert.equal(observed.headings.complete, true);
});

test("the listener is off after a sweep whose walk threw", async () => {
  const page = world();
  const { run } = await collected(page, (async (_trips: never, walks: { prev: () => Promise<unknown> }) => {
    await walks.prev();
    assert.equal(page.state.armed, true);
    throw new Error("the walk broke");
  }) as never);
  await assert.rejects(run, /the walk broke/);
  assert.equal(page.state.armed, false);
});

test("a cancellation after the sweep's last step leaves it incomplete", async () => {
  const page = world();
  const { run, mark, observed } = await collected(page, async (trips, walks) => {
    const walked = await realWalk(trips, walks);
    page.cancelled.push({ key: "H", frame: "" });
    return walked;
  });
  await run;
  assert.equal(observed.headings.complete, false);
  assert.deepEqual(mark().keysCancelled, { count: 1, pressedAgain: 0, late: 1, gaveUp: false });
});

test("with no listener the sweep presses as before, and the mark says null", async () => {
  const page = world();
  const { run, mark } = await collected(page, realWalk, null);
  assert.deepEqual(await run, headings);
  assert.equal(mark().keysCancelled, null);
});

test("a typing window disarms the listener before its work, and does not start when it cannot", async () => {
  const order: string[] = [];
  const watch = {
    entries: () => [], setWindow: (label: string | null) => { order.push(`window ${label}`); },
    setKeyCancel: async (on: boolean) => { await new Promise((resolve) => setTimeout(resolve, 5)); order.push(`armed ${on}`); },
  };
  const type = async () => { order.push("typed"); };
  await typeInWindow("", { type, heard: async () => "" }, watch);
  assert.deepEqual(order, ["armed false", "window typing", "typed", "window null"]);
  order.length = 0;
  const broken = { ...watch, setKeyCancel: async () => { throw new Error("not disarmed"); } };
  await assert.rejects(typeInWindow("", { type, heard: async () => "" }, broken), /not disarmed/);
  assert.deepEqual(order, []);
});

test("the listener is not armed on a connection that has dropped, since no cancellation would be heard", async () => {
  let dropped = false;
  const watch = await startInputWatch({
    // The page still has the binding function after the connection that added it has gone.
    send: async (_method, params) => ({ result: { value: String(params.expression).startsWith("(window.__a11ignCancelKeys") ? true : { installed: true } } }),
    onEvent: () => undefined,
    dropped: () => dropped,
  });
  await watch.setKeyCancel(true);
  dropped = true;
  await assert.rejects(watch.setKeyCancel(true), /no connection/);
  await watch.setKeyCancel(false);
});
