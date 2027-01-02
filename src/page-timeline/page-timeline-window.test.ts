/**
 * The page timeline's window (A11-1245) on a DevTools stand-in: the trace is on from `from` to `to`, once, and what the
 * browser says outside it is not in the record. The Chromium case is in `page-timeline-chromium.test.ts`.
 */
import assert from "node:assert/strict";

import { rs, test } from "@rstest/core";

import { createPageTimeline } from "./recorder.ts";

const FORM = { from: "pageState=sweep:formField", to: "sweep=formField" };
/** Worker time at trace time 0: every look at the browser's clock gives this offset. */
const EPOCH = 10_000_000;

test("a window starts the trace at its first from and not before, ends it at the first to, and opens once", async () => {
  const rig = windowed(FORM);
  await rig.recorder.beforeNavigation();
  await rig.capture(1, "sweep", { sweep: "formField" });
  await rig.capture(2, "pageState", { beforeProbe: "sweep:link" });
  await rig.capture(3, "sweep:formField");
  assert.deepEqual(rig.traces(), [], "the session and the script are there, the trace is not");
  await rig.capture(4, "pageState", { beforeProbe: "sweep:formField", tookMs: 3 });
  assert.deepEqual(rig.traces(), ["Tracing.start"]);
  await rig.capture(5, "sweep", { sweep: "formField" });
  assert.deepEqual(rig.asked.slice(-2), ["flush", "Tracing.end"], "the keys are flushed while the trace is still on");
  assert.equal(rig.listings(), 0, "nothing is listed at from or to");
  await rig.capture(6, "pageState", { beforeProbe: "sweep:formField" });
  await rig.recorder.finish();
  assert.deepEqual(rig.traces(), ["Tracing.start", "Tracing.end"], "a second from starts nothing");
  assert.deepEqual(rig.records[0]?.window, { ...FORM, openedAtEpochMs: EPOCH + 4000, closedAtEpochMs: EPOCH + 5000 });
  assert.equal((rig.records[0]?.dropped as Record<string, unknown>).elementsNotWatched, null);
  assert.equal(rig.records[0]?.error, null);
});

test.each([{ from: "done" }, { from: "done", to: "never" }])("the window %o ends its trace with the capture", async (window) => {
  const rig = windowed(window);
  await rig.recorder.beforeNavigation();
  await rig.capture(1, "done");
  await rig.recorder.finish();
  assert.deepEqual(rig.traces(), ["Tracing.start", "Tracing.end"]);
  assert.deepEqual(rig.records[0]?.window, { to: null, ...window, openedAtEpochMs: EPOCH + 1000, closedAtEpochMs: null });
  assert.equal(rig.records[0]?.error, null);
});

test("a media event outside the window is left out, and the bounds count only what is inside", async () => {
  const rig = windowed({ from: "from", to: "to" });
  await rig.recorder.beforeNavigation();
  rig.play(1);
  await rig.capture(2, "from");
  rig.play(3);
  rig.inView(3.5);
  await rig.capture(4, "to");
  rig.play(5);
  rig.clock.now = EPOCH + 6000;
  await rig.recorder.finish();
  const { entries, dropped } = rig.records[0] as Record<string, never>;
  assert.deepEqual(Object.values<Record<string, unknown>>(entries).map((entry) => [entry.kind, entry.atEpochMs]), [["media", EPOCH + 3000], ["inView", EPOCH + 3500]]);
  assert.deepEqual((dropped as Record<string, unknown>).entries, {});
});

test("a from that never came gives no entry, ends no trace and says so", async () => {
  const rig = windowed({ from: "pageState=sweep:table" });
  await rig.recorder.beforeNavigation();
  rig.play(1);
  await rig.capture(2, "done");
  await rig.recorder.finish();
  assert.deepEqual(rig.traces(), []);
  assert.deepEqual(rig.records[0]?.entries, []);
  assert.equal(rig.records[0]?.error, 'page timeline: no mark "pageState=sweep:table" came while the recorder ran');
  assert.deepEqual(rig.records[0]?.window, { from: "pageState=sweep:table", to: null, openedAtEpochMs: null, closedAtEpochMs: null });
});

test("a mark before the recorder's session is open does not use the window up", async () => {
  const rig = windowed({ from: "done" });
  await rig.capture(0, "done");
  await rig.recorder.beforeNavigation();
  await rig.capture(1, "done");
  await rig.recorder.finish();
  assert.equal((rig.records[0]?.window as Record<string, unknown>).openedAtEpochMs, EPOCH + 1000);
});

test("a trace that cannot start is the error said, and nothing is ended", async () => {
  const rig = windowed({ from: "from", to: "to" }, { fails: "Tracing.start" });
  await rig.recorder.beforeNavigation();
  await rig.capture(1, "from");
  await rig.capture(2, "to");
  await rig.recorder.finish();
  assert.deepEqual(rig.traces(), ["Tracing.start"]);
  assert.equal(rig.records[0]?.error, "no Tracing.start");
});

test("a trace that ends late after the window closed holds only finish()", async () => {
  const rig = windowed({ from: "from", to: "to" }, { isEndLate: true });
  await rig.recorder.beforeNavigation();
  await rig.capture(1, "from");
  await rig.capture(2, "to");
  await rig.capture(3, "pageSettled");
  assert.equal(rig.listings(), 2, "the queue went on: the window and the document are listed");
  const state = { isFinished: false };
  const finishing = (async () => {
    await rig.recorder.finish();
    state.isFinished = true;
  })();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.equal(state.isFinished, false);
  rig.completes();
  await finishing;
  assert.equal(rig.records[0]?.error, null);
  assert.equal((rig.records[0]?.dropped as Record<string, unknown>).lostFromEpochMs, null);
});

test("a start still queued when the capture ends is waited for, so the window is kept and its trace ended", async () => {
  const rig = windowed({ from: "from" }, { isListingHeld: true });
  await rig.recorder.beforeNavigation();
  await rig.capture(1, "pageSettled");
  await rig.capture(2, "from");
  await finishWithLateListing(rig);
  assert.deepEqual(rig.traces(), ["Tracing.start", "Tracing.end"]);
  assert.equal((rig.records[0]?.window as Record<string, unknown>).openedAtEpochMs, EPOCH + 2000);
  assert.equal(rig.records[0]?.error, "page timeline: the page did not answer");
});

/** Finishes `rig`'s capture with its held listing answered only after the last look has given up on it. */
async function finishWithLateListing(rig: ReturnType<typeof windowed>) {
  try {
    await releaseAfterLastLook(rig);
  } finally {
    rs.useRealTimers();
  }
}

/**
 * A recorder with `window` on a browser that notes what it is asked. `fails` names a call that throws, and with
 * `isEndLate` the trace's end is answered only when `completes` is called. With `isListingHeld` a listing is answered only
 * after `release`.
 */
function windowed(window: Parameters<typeof createPageTimeline>[0]["window"], { isEndLate = false, isListingHeld = false, fails = "" } = {}) {
  const asked: string[] = [];
  const records: Record<string, unknown>[] = [];
  const held = new EventTarget();
  const released = new Promise((resolve) => { held.addEventListener("release", resolve); });
  const clock = { now: EPOCH };
  const browser = { token: "", say: (..._said: unknown[]): void => undefined };
  const answers = {
    "Performance.getMetrics": () => ({ metrics: [{ name: "Timestamp", value: (clock.now - EPOCH) / 1000 }] }),
    "Page.getFrameTree": () => ({ frameTree: { frame: { id: "f" } } }),
    "Page.createIsolatedWorld": () => ({ executionContextId: 1 }),
    "Runtime.evaluate": () => ({ result: { objectId: "o" } }),
    "DOM.getDocument": () => ({ root: { nodeType: 9, nodeName: "#document", backendNodeId: 1 } }),
    "DOMDebugger.getEventListeners": () => ({ listeners: [] }),
    "Tracing.end": () => {
      if (!isEndLate) completes();
      return {};
    },
  };
  const completes = () => browser.say("Tracing.tracingComplete", { dataLossOccurred: false });
  const recorder = createPageTimeline({
    port: 1, window, now: () => clock.now,
    mark: (_event, info) => { records.push({ ...info }); },
    open: async (_port, onEvent) => {
      browser.say = onEvent as typeof browser.say;
      return {
        close: () => undefined,
        send: async (method, parameters = {}) => {
          const said = JSON.stringify(parameters);
          asked.push(method === "Runtime.evaluate" && said.includes("flush()") ? "flush" : method);
          browser.token ||= /a11y-page-timeline:[^":]*:/.exec(said)?.[0] ?? "";
          if (method === fails) throw new Error(`no ${method}`);
          if (isListingHeld && method === "DOM.getDocument") await released;
          return answers[method as keyof typeof answers]?.() ?? {};
        },
      };
    },
  });
  const capture = async (seconds: number, event: string, info?: object) => {
    clock.now = EPOCH + seconds * 1000;
    recorder.phase(event, info);
    await new Promise((resolve) => { setImmediate(resolve); });
  };
  const play = (seconds: number) => browser.say("Media.playerEventsAdded", { events: [{ timestamp: seconds, value: '{"event":"kPlay"}' }] });
  const inView = (seconds: number) => browser.say("Tracing.dataCollected", {
    value: [{ name: "TimeStamp", ph: "X", ts: seconds * 1e6, pid: 1, tid: 1, args: { data: { message: `${browser.token}{"report":"inView","node":null}` } } }],
  });
  const traces = () => asked.filter((method) => method.startsWith("Tracing."));
  const listings = () => asked.filter((method) => method === "DOMDebugger.getEventListeners").length;
  return { recorder, asked, records, capture, play, inView, completes, traces, listings, clock, release: () => { held.dispatchEvent(new Event("release")); } };
}

async function releaseAfterLastLook({ recorder, release }: ReturnType<typeof windowed>) {
  rs.useFakeTimers();
  const finishing = recorder.finish();
  await rs.advanceTimersByTimeAsync(6000);
  release();
  await rs.advanceTimersByTimeAsync(6000);
  await finishing;
}
