// Held timers, the half that needs no browser (A11-974, A11-985): the record the reports build, the moves of the page's
// clock, and the wrappers around the worker's own page scripts.
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";

import {
  AFTER_SCROLL_MS, HELD_BINDING, HELD_LIST_CAP, OPENING_MS, PER_INPUT_MS, createHeldRecord, createPageClock, createTimerHold,
  functionWithRealTimers, setHoldingTimers, withRealTimers,
} from "./held-timers.ts";
import { PAGE_KEY, pageClockSource } from "./page-clock.ts";

const report = (contextId: number, payload: unknown, sessionId?: string) =>
  ({ method: "Runtime.bindingCalled", sessionId, params: { name: HELD_BINDING, executionContextId: contextId, payload: JSON.stringify(payload) } });
const opened = (contextId: number, path = "/") => report(contextId, { kind: "document", origin: "http://p", path });
const change = (bucket: string, count: number) => ({ kind: "changed", bucket, count, first: Array(Math.min(count, HELD_LIST_CAP)).fill({ element: "p" }) });

test("each document keeps its inputs and changes, the lists capped and the counts whole, after it has gone", () => {
  const record = createHeldRecord();
  record.handle(opened(1, "/a"));
  record.handle(report(1, { kind: "input", activation: false }));
  record.handle(report(1, change("unprompted", 30)));
  record.handle(report(1, change("unprompted", 5)));
  record.handle(report(1, change("afterInput", 1)));
  record.handle({ method: "Runtime.executionContextDestroyed", params: { executionContextId: 1 } });
  const [document] = record.documents();
  assert.equal(document.path, "/a");
  assert.equal(document.wait, "notWaited");
  assert.equal(document.inputs, 1);
  assert.equal(document.changes.unprompted.count, 35);
  assert.equal(document.changes.unprompted.first.length, HELD_LIST_CAP);
  assert.equal(document.changes.afterInput.count, 1);
  assert.deepEqual(record.live(), []);
});

test("a report from another process, from no known document or that is not one is dropped", () => {
  const record = createHeldRecord();
  record.handle(opened(1));
  record.handle(opened(2, "/other-session"));
  record.handle({ method: "Runtime.executionContextsCleared" });
  record.handle(report(1, { kind: "input" }));
  record.handle(opened(3, "/child"));
  record.handle(report(3, { kind: "made-up" }));
  record.handle(report(3, { kind: "input" }, "another-process"));
  record.handle(report(3, null));
  record.handle({ method: "Runtime.bindingCalled", params: { name: HELD_BINDING, executionContextId: 3, payload: "not json" } });
  assert.equal(record.documents().length, 3);
  assert.ok(record.documents().every((d) => d.inputs === 0));
  assert.deepEqual(record.live().map(([id]) => id), [3]);
});

type Answer = { ceiling?: boolean; movedMs?: number; silent?: boolean; takesMs?: number; replaced?: boolean };

/** A clock over one document that answers each move as `answer` says. */
function clockOver(answer: (ms: number) => Answer = () => ({})) {
  const record = createHeldRecord({ input: (activation) => clock.input(activation), activated: () => clock.activated(), loaded: (id) => clock.loaded(id) });
  record.handle(opened(7));
  let t = 0;
  const moves: string[] = [];
  const watches: string[] = [];
  const clock = createPageClock({
    record, now: () => t, sleep: async () => {}, flush: async () => {},
    evaluate: async (expression, contextId) => {
      const asked = /advance\((\d+), (\d+), (\w+)\)/.exec(expression);
      if (!asked) {
        if (expression.includes("watch(")) watches.push(`${contextId} ${/watch\((\w+)\)/.exec(expression)![1]}`);
        return undefined;
      }
      const [ms, forInput] = [Number(asked[1]), asked[3] === "true"];
      const { ceiling = false, movedMs = ms, silent, takesMs = 10, replaced } = answer(ms);
      t += takesMs;
      moves.push(`${ms}${forInput ? " input" : ""}`);
      if (silent) return new Promise(() => {});
      record.handle(report(contextId, { kind: "moved", ms: movedMs, ran: forInput ? 1 : 0 }));
      // A document that goes before it answers: the context is destroyed, and the call for it fails.
      if (replaced) {
        record.handle({ method: "Runtime.executionContextDestroyed", params: { executionContextId: contextId } });
        return null;
      }
      return { ceiling, movedMs, spunMs: 0, waiting: { intervals: 1, chains: 0, frameLoops: 0, timeouts: 0, delays: [50] } };
    },
  });
  const open = async () => {
    await clock.openingMove(OPENING_MS, async () => {});
    await clock.openingMove(OPENING_MS + AFTER_SCROLL_MS, async () => {});
    await clock.startWatching();
  };
  const input = (activation = false) => record.handle(report(7, { kind: "input", activation }));
  return { clock, record, moves, watches, open, input, finish: () => clock.finish(record.documents()) };
}

test("what the clock moved and the inputs add up, and each input is worth the same", async () => {
  const held = clockOver();
  await held.open();
  assert.equal(held.moves.length, 30, "3 s in slices of 100 ms");
  held.input();
  held.input();
  assert.equal(held.moves.length, 30, "a focus move waits for the key call to return");
  await held.clock.pay();
  held.input(true);
  await held.clock.settle();
  assert.deepEqual(held.moves.slice(30), ["1000 input", "1000 input", "1000 input"], "an activation is paid at once");
  const verdict = await held.finish();
  assert.deepEqual(verdict, { clock: { perInputMs: PER_INPUT_MS, beforeReadingMs: 3_000, movedMs: 6_000, inputs: 3 }, void: false, voidReasons: [] });
  const [document] = held.record.documents();
  assert.deepEqual([document.wait, document.movedMs, document.inputs, document.ranAfterInput, document.parked.intervals], ["still", 6_000, 3, 3, 1]);
});

test("a reloaded document has the page time its first load had, whether or not it is prepared again", async () => {
  const held = clockOver();
  await held.open();
  held.record.handle(opened(8, "/reloaded"));
  held.record.handle({ method: "Runtime.executionContextDestroyed", params: { executionContextId: 7 } });
  held.record.handle(report(8, { kind: "loaded" }));
  await held.clock.settle();
  const reloaded = held.record.documents()[1];
  assert.deepEqual([reloaded.movedMs, reloaded.wait], [2_000, "notWaited"]);
  await held.open();
  assert.deepEqual([reloaded.movedMs, reloaded.wait], [3_000, "still"]);
  assert.equal((await held.finish()).clock.beforeReadingMs, 3_000, "the capture's clock counts the first preparation");
});

test("a move that reaches its ceiling voids the capture, in the opening or for an input", async () => {
  const opening = clockOver(() => ({ ceiling: true, movedMs: 40 }));
  await opening.open();
  assert.equal(opening.record.documents()[0].wait, "ceiling");
  assert.deepEqual((await opening.finish()).voidReasons, ["ceiling"]);

  const input = clockOver((ms) => ({ ceiling: ms === PER_INPUT_MS }));
  await input.open();
  input.input();
  const verdict = await input.finish();
  assert.deepEqual([verdict.void, verdict.voidReasons, input.record.documents()[0].wait], [true, ["ceiling"], "ceiling"]);
});

test("a page that does not answer a move is let go at the ceiling, never waited for", { timeout: 10_000 }, async () => {
  const held = clockOver((ms) => ({ silent: ms === PER_INPUT_MS }));
  await held.open();
  held.input();
  assert.deepEqual((await held.finish()).voidReasons, ["ceiling"]);
});

test("a ceiling says why: slow or silent, which input, how long, and whether the document was hidden", { timeout: 10_000 }, async () => {
  let answer: Answer = {};
  const held = clockOver((ms) => (ms === PER_INPUT_MS ? answer : {}));
  await held.open();
  assert.equal("ceilings" in (await held.finish()), false, "none, so no field");
  held.input();
  await held.clock.pay();
  held.input();
  held.input();
  answer = { ceiling: true, takesMs: 2_100 };
  await held.clock.pay();
  held.record.handle(report(7, { kind: "visibility", hidden: true }));
  assert.equal(held.record.documents()[0].hidden, true);
  answer = { silent: true };
  held.input();
  assert.deepEqual((await held.finish()).ceilings, [
    { path: "/", input: 2, why: "slow", realMs: 2_100, hidden: false },
    { path: "/", input: 3, why: "slow", realMs: 2_100, hidden: false },
    { path: "/", input: 4, why: "silent", realMs: 10, hidden: true },
  ]);
  held.record.handle(report(7, { kind: "visibility", hidden: false }));
  assert.equal(held.record.documents()[0].hidden, false);
});

test("an opening's ceilings have no input, and the list is capped", async () => {
  const held = clockOver(() => ({ ceiling: true, movedMs: 40 }));
  await held.open();
  const { ceilings } = await held.finish();
  assert.equal(ceilings?.length, HELD_LIST_CAP);
  assert.deepEqual(ceilings?.[0], { path: "/", input: null, why: "slow", realMs: 10, hidden: false });
});

test("an opening that runs out over its slices, with no move at its ceiling, is one entry", async () => {
  const held = clockOver(() => ({ takesMs: 400 }));
  held.record.handle(report(7, { kind: "visibility", hidden: true }));
  await held.open();
  const verdict = await held.finish();
  assert.deepEqual([verdict.voidReasons, verdict.ceilings], [["ceiling"], [{ path: null, input: null, why: "slow", realMs: 10_000, hidden: true }]]);
});

test("a document replaced before it answers its move keeps the page time and callbacks it had reported", async () => {
  let replaced = false;
  const held = clockOver(() => ({ replaced }));
  await held.open();
  replaced = true;
  held.input();
  await held.finish();
  const [document] = held.record.documents();
  assert.deepEqual([document.movedMs, document.ranAfterInput], [4_000, 1]);
});

test("a report of a move that is no positive number moves nothing", () => {
  const record = createHeldRecord();
  record.handle(opened(1));
  for (const ms of ["5", -1, null]) record.handle(report(1, { kind: "moved", ms, ran: ms }));
  assert.deepEqual([record.documents()[0].movedMs, record.documents()[0].ranAfterInput], [0, 0]);
});

/** The prelude in a page whose frames and real timers never come: only what needs neither can end a move. */
function frozenWindow(before = "", globals: object = {}) {
  const reports: { kind: string; ms?: number; ran?: number }[] = [];
  const listeners: Record<string, (() => void)[]> = {};
  const onBinding = (payload: string) => {
    const message = JSON.parse(payload);
    if (message.kind === "ask") page[PAGE_KEY].word(message.seq, "go");
    else reports.push(message);
  };
  const page = createContext({ hidden: false, [HELD_BINDING]: onBinding });
  runInContext(`
    globalThis.Document = class { get hidden() { return globalThis.hidden; } };
    globalThis.Event = class { get timeStamp() { return 0; } };
    globalThis.document = Object.assign(new Document(), { getAnimations: () => [] });
    globalThis.EventTarget = class {
      addEventListener(type, listener) { this.listener = listener; }
      dispatchEvent() { this.listener(); }
    };
    globalThis.MessageChannel = class {
      constructor() {
        const listeners = [];
        this.port1 = { addEventListener: (type, listener) => listeners.push(listener), start: () => {} };
        this.port2 = { postMessage: () => later(async () => {
          this.port1.onmessage?.();
          let stopped = false;
          for (const listener of listeners) {
            if (stopped) break;
            listener({ stopImmediatePropagation: () => { stopped = true; } });
            await null;
          }
        }) };
      }
    };
  `, page);
  Object.assign(page, {
    performance: { now: () => 0, timeOrigin: 0, getEntriesByType: () => [], getEntriesByName: () => [] },
    location: { origin: "http://p", pathname: "/" },
    setTimeout: () => 0, requestAnimationFrame: () => 0, later: setImmediate,
    addEventListener: (type: string, listener: () => void) => { (listeners[type] ??= []).push(listener); },
  });
  Object.assign(page, globals);
  runInContext(before, page);
  runInContext(pageClockSource("2026-01-01T00:00:00Z"), page);
  return {
    page,
    reports,
    advance: (ms: number, forInput = true) => page[PAGE_KEY].advance(ms, 2_000, forInput) as Promise<{ ceiling: boolean; movedMs: number }>,
    visibility(hidden: boolean) {
      page.hidden = hidden;
      for (const listener of listeners.visibilitychange) listener();
    },
  };
}

test("a document hidden while a move waits for its frame ends that wait; a visible one goes on waiting", { timeout: 10_000 }, async () => {
  const page = frozenWindow();
  const ended: { ceiling: boolean; movedMs: number }[] = [];
  void page.advance(1_000).then((result) => { ended.push(result); });
  // Each task of the stand-in's channel is a turn of the loop, and a move takes one for each slice.
  const turn = async () => { for (let i = 0; i < 100; i++) await new Promise((resolve) => setImmediate(resolve)); };
  page.visibility(false);
  await turn();
  assert.equal(ended.length, 0, "no frame, and visible: still waiting");
  page.visibility(true);
  await turn();
  assert.deepEqual(ended.map((one) => [one.ceiling, one.movedMs]), [[false, 1_000]]);
});

test("the page reports the time it has moved before any callback can show it (A11-1012)", async () => {
  const { page, reports, advance, visibility } = frozenWindow();
  visibility(true); // no frames here: a hidden page waits a real task instead
  const movedByThen = () => reports.filter((r) => r.kind === "moved").reduce((all, r) => [all[0] + r.ms!, all[1] + r.ran!], [0, 0]);
  const seen: number[][] = [];
  page.look = () => seen.push(movedByThen());
  runInContext("setTimeout(look, 250); setTimeout(look, 2_000); setTimeout(look, 2_000)", page);
  await advance(2_000);
  assert.deepEqual(seen.map(([ms]) => ms), [250, 2_000, 2_000]);
  assert.deepEqual(movedByThen(), [2_000, 3]);
  assert.ok(reports.filter((r) => r.kind === "moved").every((r) => r.ms! > 0 || r.ran! > 0), "nothing is sent for nothing");
});

test("a pile of frame callbacks is all counted, without a report for each (A11-1251)", async () => {
  const { page, reports, advance, visibility } = frozenWindow();
  visibility(true);
  runInContext("for (let i = 0; i < 5000; i++) requestAnimationFrame(() => {})", page);
  await advance(1000);
  const moved = reports.filter((r) => r.kind === "moved");
  assert.equal(moved.reduce((all, r) => all + Number(r.ran), 0), 5000);
  assert.ok(moved.length < 1100, `${moved.length} reports`);
});

test("an opening's callbacks are not reported as run after an input", async () => {
  const { page, reports, advance, visibility } = frozenWindow();
  visibility(true);
  runInContext("setTimeout(() => {}, 100)", page);
  await advance(1_000, false);
  assert.equal(reports.filter((r) => r.kind === "moved").reduce((all, r) => all + r.ran!, 0), 0);
});

test("time a callback spins past the end of its move is not reported as moved", async () => {
  const { page, reports, advance, visibility } = frozenWindow();
  visibility(true);
  runInContext("setTimeout(() => { for (let i = 0; i < 5_000; i++) performance.now(); }, 1_000)", page);
  await advance(1_000);
  assert.equal(reports.filter((r) => r.kind === "moved").reduce((all, r) => all + r.ms!, 0), 1_000);
});

test("over 1,000 unprompted changes is a page that kept changing; 204 is not, and changes after input are not counted", async () => {
  for (const [count, voided] of [[204, false], [1_000, false], [1_001, true]] as const) {
    const held = clockOver();
    await held.open();
    held.record.handle(report(7, change("unprompted", count)));
    held.record.handle(report(7, change("afterInput", 5_000)));
    const verdict = await held.finish();
    assert.deepEqual([verdict.void, verdict.voidReasons], [voided, voided ? ["keptChanging"] : []], `${count}`);
  }
});

test("while timers are held, the worker's page scripts name the real ones, a function declaration too", () => {
  const page = { setTimeout: () => "held", __a11yHeld: { real: { setTimeout: () => "real" } } };
  const run = (source: string) => new Function("globalThis", "setTimeout", `return (${source});`)(page, page.setTimeout);
  setHoldingTimers(true);
  try {
    assert.equal(run(withRealTimers("setTimeout()")), "real");
    assert.equal(run(functionWithRealTimers("function (a) { return setTimeout() + a; }"))("!"), "real!");
  } finally {
    setHoldingTimers(false);
  }
  assert.equal(run(withRealTimers("setTimeout()")), "held");
});

test("each report of the page's visibility is kept in order with the time it arrived, the document's first one first (A11-990)", () => {
  let now = 1_000;
  const record = createHeldRecord(undefined, () => now);
  record.handle(report(1, { kind: "document", origin: "http://p", path: "/", hidden: true }));
  now = 1_500;
  record.handle(report(1, { kind: "visibility", hidden: false }));
  now = 4_000;
  record.handle(report(1, { kind: "visibility", hidden: true }));
  const [document] = record.documents();
  assert.equal(document.hidden, true);
  assert.deepEqual(document.visibility, {
    count: 3,
    first: [{ hidden: true, atEpochMs: 1_000 }, { hidden: false, atEpochMs: 1_500 }, { hidden: true, atEpochMs: 4_000 }],
  });
});

test("the list of visibility reports is capped and their count is whole", () => {
  const record = createHeldRecord(undefined, () => 0);
  record.handle(opened(1));
  for (let i = 0; i < HELD_LIST_CAP + 5; i += 1) record.handle(report(1, { kind: "visibility", hidden: i % 2 === 0 }));
  const [{ visibility }] = record.documents();
  assert.equal(visibility.count, HELD_LIST_CAP + 6);
  assert.equal(visibility.first.length, HELD_LIST_CAP);
});

test("the timersHeld mark says when it was made, on the clock its visibility times are on", async () => {
  const marks: Record<string, unknown>[] = [];
  const hold = createTimerHold({ send: async () => ({}), now: () => 7_000, sleep: async () => {} });
  hold.handle(report(1, { kind: "document", origin: "http://p", path: "/", hidden: true }));
  await hold.writeMark({ targetsByType: () => ({}), mark: (_event, detail) => marks.push(detail) });
  assert.equal(marks[0].markedAtEpochMs, 7_000);
  assert.deepEqual((marks[0].documents as { visibility: unknown }[])[0].visibility, { count: 1, first: [{ hidden: true, atEpochMs: 7_000 }] });
});

test("each document is judged by its own unprompted changes, not by their sum (A11-1104)", async () => {
  for (const [second, voided] of [[600, false], [1_001, true]] as const) {
    const held = clockOver();
    await held.open();
    held.record.handle(report(7, change("unprompted", 600)));
    held.record.handle(opened(8, "/again"));
    held.record.handle(report(8, change("unprompted", second)));
    const verdict = await held.finish();
    assert.deepEqual([verdict.void, verdict.voidReasons], [voided, voided ? ["keptChanging"] : []], `${second}`);
  }
});

test("a watch that starts again clears what was unprompted and keeps what answered an input (A11-1104)", () => {
  const record = createHeldRecord();
  record.handle(opened(1));
  record.handle(report(1, change("unprompted", 30)));
  record.handle(report(1, change("afterInput", 2)));
  record.handle(report(1, { kind: "watching" }));
  const [{ changes }] = record.documents();
  assert.deepEqual(changes.unprompted, { count: 0, first: [] });
  assert.equal(changes.afterInput.count, 2);
});

test("a document whose scripts cannot run is set forward at once, and its CSS animations are still settled (A11-1104)", async () => {
  let finished = 0;
  const { advance } = frozenWindow(`
    EventTarget.prototype.dispatchEvent = () => {};
    const animation = { playState: "running", effect: { getComputedTiming: () => ({ endTime: 500 }) }, finish: () => { finish(); } };
    document.getAnimations = () => [animation];
  `, { finish: () => { finished += 1; } });
  assert.deepEqual(await advance(1_000).then((r) => [r.ceiling, r.movedMs]), [false, 1_000]);
  assert.equal(finished, 1);
});

test("a load starts a watch only where none runs; a preparation starts it again (A11-1104)", async () => {
  const held = clockOver();
  await held.open();
  assert.deepEqual(held.watches, ["7 true"]);
  held.record.handle(opened(8, "/reloaded"));
  held.record.handle({ method: "Runtime.executionContextDestroyed", params: { executionContextId: 7 } });
  held.record.handle(report(8, { kind: "loaded" }));
  await held.clock.settle();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(held.watches, ["7 true", "8 false"]);
});

/** A visible page whose frames come only when the test hands them out, its tasks run by hand, on a real clock that goes on. */
function unpaintedWindow() {
  let t = 0;
  const frames: (() => void)[] = [];
  const tasks: (() => void)[] = [];
  const held = frozenWindow("", {
    performance: { now: () => (t += 30), timeOrigin: 0, getEntriesByType: () => [], getEntriesByName: () => [] },
    requestAnimationFrame: (callback: () => void) => { frames.push(callback); return frames.length; },
    later: (task: () => void) => { tasks.push(task); },
  });
  /** Runs tasks, and what they queue, until none is left or `limit` have run. */
  const run = async (limit = 1_000) => {
    for (let i = 0; i < limit; i++) {
      for (let j = 0; j < 20; j++) await null; // what the last task resolved
      tasks.shift()?.();
    }
  };
  return { ...held, frames, run };
}

test("a document that got no frame asks for no other until that one comes (A11-1104)", { timeout: 10_000 }, async () => {
  const { advance, frames, run } = unpaintedWindow();
  for (let move = 0; move < 2; move++) {
    const moved = advance(1_000);
    await run();
    await moved;
  }
  assert.equal(frames.length, 1);
  frames[0]();
  void advance(1_000);
  await run();
  assert.equal(frames.length, 2, "it waits for frames again");
});

test("a frame that came is not taken for a missing one while its wait ends (A11-1104)", { timeout: 10_000 }, async () => {
  const { advance, frames, run, visibility } = unpaintedWindow();
  let ended = false;
  void advance(100).then(() => { ended = true; });
  await run(1);
  assert.equal(frames.length, 1);
  frames[0](); // the task that ends the wait is this window's 'setTimeout', which never runs it
  await run();
  assert.equal(ended, false);
  visibility(true); // ends the wait, so that the move does not stay open
  await run();
  assert.equal(ended, true);
});

test("a ceiling of a document whose frame callbacks piled up is its own void reason, and another's stays `ceiling` (A11-1104)", async () => {
  for (const [piled, reasons] of [[[true], ["framesPiledUp"]], [[true, false], ["framesPiledUp", "ceiling"]], [[false], ["ceiling"]]] as const) {
    const held = clockOver((ms) => ({ ceiling: ms === PER_INPUT_MS }));
    await held.open();
    for (const now of piled) {
      held.record.handle(report(7, { kind: "frames", piled: now }));
      held.input();
      await held.clock.pay();
    }
    const verdict = await held.finish();
    assert.deepEqual([[...verdict.voidReasons].sort(), verdict.void], [[...reasons].sort(), true], `${piled}`);
    assert.equal(verdict.ceilings?.[0].framesPiled, piled[0] || undefined);
  }
});

test("an opening that runs out with frame callbacks piled up says so, not `ceiling` (A11-1104)", async () => {
  const held = clockOver(() => ({ takesMs: 400 }));
  held.record.handle(report(7, { kind: "frames", piled: true }));
  await held.open();
  const verdict = await held.finish();
  assert.deepEqual([verdict.voidReasons, held.record.documents()[0].wait], [["framesPiledUp"], "ceiling"]);
});

test("piled frame callbacks whose moves all end do not void a capture (A11-1104)", async () => {
  const held = clockOver();
  await held.open();
  held.record.handle(report(7, { kind: "frames", piled: true }));
  held.input();
  assert.deepEqual((await held.finish()).voidReasons, []);
});

test("a pile that rises and falls within one move, or within an opening that runs out, is still the reason (A11-1104)", { timeout: 10_000 }, async () => {
  const comesAndGoes = (held: ReturnType<typeof clockOver>) => {
    held.record.handle(report(7, { kind: "frames", piled: true }));
    held.record.handle(report(7, { kind: "frames", piled: false }));
  };
  const input: ReturnType<typeof clockOver> = clockOver((ms) => {
    if (ms !== PER_INPUT_MS) return {};
    comesAndGoes(input);
    return { ceiling: true };
  });
  await input.open();
  input.input();
  assert.deepEqual((await input.finish()).voidReasons, ["framesPiledUp"]);

  const opening: ReturnType<typeof clockOver> = clockOver(() => { comesAndGoes(opening); return { takesMs: 400 }; });
  await opening.open();
  assert.deepEqual((await opening.finish()).voidReasons, ["framesPiledUp"]);
});

test("each preparation that runs out gives its own reason, whatever ceiling came before (A11-1104)", { timeout: 10_000 }, async () => {
  let takesMs = 0;
  const held = clockOver((ms) => (ms === PER_INPUT_MS ? { ceiling: true } : { takesMs }));
  await held.open();
  held.record.handle(report(7, { kind: "frames", piled: true }));
  held.input();
  await held.clock.pay();
  held.record.handle(report(7, { kind: "frames", piled: false }));
  takesMs = 400;
  held.record.handle(opened(8, "/again"));
  await held.open();
  assert.deepEqual([...(await held.finish()).voidReasons].sort(), ["ceiling", "framesPiledUp"]);
});

test("a preparation's ceiling does not stand for a later one's run-out (A11-1104)", { timeout: 10_000 }, async () => {
  let answer: Answer = { ceiling: true };
  const held = clockOver(() => answer);
  held.record.handle(report(7, { kind: "frames", piled: true }));
  await held.open();
  held.record.handle(report(7, { kind: "frames", piled: false }));
  answer = { takesMs: 400 };
  held.record.handle(opened(8, "/again"));
  await held.open();
  assert.deepEqual([...(await held.finish()).voidReasons].sort(), ["ceiling", "framesPiledUp"]);
});
