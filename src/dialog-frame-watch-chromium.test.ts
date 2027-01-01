// A11-867: THE DIALOG WATCH OVER THE FRAMES OF A REAL CHROMIUM, through `installDialogWatch` and `collectDialogWatch` as a capture calls
// them. `--site-per-process` with `localhost` against `127.0.0.1` puts the cross-site frame in another process, which is asserted.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as the A11-737 tests do.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { isDialogEvent, type DialogEvent } from "./capture-events.ts";
import { dialogEventsFromWatch, joinDialogLogs, type DialogWatchEntry, type WalkClock } from "./dialog-watch.ts";
import { openFrozenGuard } from "./frozen-page.ts";
import { connect, frameSite, freePort, launch, SKIP, targetsOf, until, type Cdp } from "./js-dialog-chromium-harness.ts";

const port = await freePort();
process.env.A11Y_CDP_PORT = String(port); // browser-session reads it when first imported
const { installDialogWatch, collectDialogWatch, openPageSession } = await import("./browser-session.ts");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- CDP events are untyped JSON
type Untyped = any;
type Site = Awaited<ReturnType<typeof frameSite>>;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const OPTIONS = { timeout: 60_000 };
const browserTest = test.skipIf(Boolean(SKIP));

async function goTo(cdp: Cdp, url: string) {
  await cdp.send("Page.navigate", { url });
  await until("the page to load", 10_000, async () => (await cdp.evaluate("location.href + ' ' + document.readyState")) === `${url} complete`);
}

/** A Chromium on the shop page, with the two-site fixtures served. */
async function onTheShop(run: (cdp: Cdp, site: Site) => Promise<void>) {
  const site = await frameSite();
  const browser = await launch("about:blank", port, ["--site-per-process"]);
  const cdp = await connect(port);
  try {
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await goTo(cdp, `${site.url}shop.html`);
    await run(cdp, site);
  } finally {
    cdp.close();
    await browser.stop();
    await site.close();
  }
}

const addFrame = (cdp: Cdp, src: string, attributes: object = {}) => cdp.evaluate(`addFrame(${JSON.stringify(src)}, ${JSON.stringify(attributes)})`);
const frameTargets = async () => (await targetsOf(port)).filter((t) => t.type === "iframe");

/** Runs `expression` in the cross-site frame, as the page inside it would. */
async function inOtherFrame(expression: string) {
  const frame = await connect(port, (t) => t.type === "iframe" && t.url.startsWith("http://localhost"));
  try { await frame.evaluate(expression); } finally { frame.close(); }
}

async function collected(startedAtMs: number, walk: WalkClock | null = null) {
  const result = await collectDialogWatch();
  const events = dialogEventsFromWatch(result.entries, walk, startedAtMs).events!;
  assert.ok(events.every(isDialogEvent), "every event has the DialogEvent shape");
  return { ...result, events };
}
const named = (events: DialogEvent[]) => events.map((event) => `${event.event} ${event.name}`);

async function install() {
  const startedAtMs = Date.now();
  assert.equal((await installDialogWatch()).installed, true);
  return startedAtMs;
}

browserTest("a dialog that opens 2 s after load in a same-site, a cross-site and a nested frame is recorded once each", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    const startedAtMs = await install();
    await addFrame(cdp, `${site.url}dialog.html?name=Same+site&after=2000`);
    await addFrame(cdp, `${site.otherUrl}dialog.html?name=Cross+site&after=2000`);
    await addFrame(cdp, `${site.otherUrl}nest.html?src=${encodeURIComponent(`${site.url}dialog.html?name=Nested&after=2000`)}`);
    await pause(3500);
    assert.ok((await frameTargets()).some((t) => t.url.startsWith(site.otherUrl)), "the cross-site frame is a target of its own");
    const { events, frames } = await collected(startedAtMs);
    assert.deepEqual(named(events).sort(), ["dialogOpened Cross site", "dialogOpened Nested", "dialogOpened Same site"]);
    for (const event of events) {
      assert.deepEqual([event.modal, event.role, event.trigger, event.focusMovedIn], [true, "dialog", "unknown", false]);
      assert.ok(event.atMs >= 2000 && event.atMs < 10_000, `opened at ${event.atMs} ms`);
    }
    assert.equal(frames?.failed, 0, frames?.error ?? "");
    assert.ok(frames!.watched >= 4, `watched ${frames!.watched} frame documents`);
  });
});

browserTest("a dialog already open in a frame when the capture installs its watch has the trigger load", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    await addFrame(cdp, `${site.otherUrl}dialog.html?name=Early&after=0`);
    await pause(1000);
    const startedAtMs = await install();
    const { events } = await collected(startedAtMs);
    assert.deepEqual(events.map((e) => [e.event, e.name, e.trigger]), [["dialogOpened", "Early", "load"]]);
  });
});

browserTest("a dialog in a frame nested in a cross-site frame that was already loaded is recorded", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    await addFrame(cdp, `${site.otherUrl}nest.html?src=${encodeURIComponent(`${site.otherUrl}dialog.html?name=Deep&after=0`)}`);
    await pause(1000);
    const startedAtMs = await install();
    await pause(300);
    const { events, frames } = await collected(startedAtMs);
    assert.deepEqual(events.map((e) => [e.event, e.name, e.trigger]), [["dialogOpened", "Deep", "load"]], frames?.error ?? "");
  });
});

browserTest("a performance clock that is not the machine's still places the events of the page and of a frame", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    const anHourSlow = "{ const real = performance.now.bind(performance); performance.now = () => real() - 3600000; }";
    await cdp.evaluate(anHourSlow);
    await addFrame(cdp, `${site.otherUrl}dialog.html?name=Framed`);
    await pause(800);
    await inOtherFrame(anHourSlow);
    const startedAtMs = await install();
    await cdp.evaluate("document.body.insertAdjacentHTML('beforeend', \"<div role='dialog' aria-label='Top'>x</div>\")");
    await inOtherFrame("openDialog()");
    await pause(500);
    const { events } = await collected(startedAtMs);
    assert.deepEqual(named(events).sort(), ["dialogOpened Framed", "dialogOpened Top"]);
    assert.ok(events.every((e) => e.atMs > 0 && e.atMs < 10_000), events.map((e) => e.atMs).join(", "));
  });
});

browserTest("a report a frame's own script makes up is not an event unless it is well formed, and its name is cut", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    await addFrame(cdp, `${site.otherUrl}dialog.html`);
    await pause(800);
    const startedAtMs = await install();
    await inOtherFrame(`__a11yFrameDialog(JSON.stringify({ kind: "opened", id: 7 }));
      __a11yFrameDialog(JSON.stringify({ kind: "opened", id: 8, role: "dialog", name: "x".repeat(5000), modal: true, atEpochMs: 1, sentAtMs: 1, trigger: "key" }))`);
    await pause(300);
    const { events } = await collected(startedAtMs);
    assert.deepEqual(events.map((e) => e.name), ["x".repeat(80)]);
  });
});

browserTest("a frame session that drops is said so, and the collect opens no further socket", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    let session: ReturnType<typeof openPageSession>;
    let sendsAfterDrop: number | null = null;
    await installDialogWatch(() => {
      session = openPageSession();
      const { send } = session;
      return { ...session, send: (...args) => { if (sendsAfterDrop !== null) sendsAfterDrop += 1; return send(...args); } };
    });
    await addFrame(cdp, `${site.otherUrl}dialog.html?after=0`);
    await pause(800);
    session!.close();
    sendsAfterDrop = 0;
    const { frames } = await collectDialogWatch();
    assert.match(frames?.error ?? "", /dropped/);
    assert.equal(sendsAfterDrop, 0);
  });
});

browserTest("a frame preloaded while hidden records nothing, then opened when shown, then closed when hidden", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    const startedAtMs = await install();
    await addFrame(cdp, `${site.otherUrl}dialog.html?name=Preloaded&after=0`, { id: "offer", style: "display:none" });
    await pause(1000);
    const shownAtMs = Date.now() - startedAtMs;
    await cdp.evaluate("document.getElementById('offer').style.display = ''");
    await pause(500);
    await cdp.evaluate("document.getElementById('offer').style.visibility = 'hidden'");
    await pause(500);
    const { events } = await collected(startedAtMs);
    assert.deepEqual(named(events), ["dialogOpened Preloaded", "dialogClosed Preloaded"]);
    assert.ok(events[0].atMs >= shownAtMs, `opened at ${events[0].atMs} ms, shown at ${shownAtMs} ms`);
    assert.equal(events[0].trigger, "unknown");
  });
});

browserTest("a frame removed or navigated while its dialog is open gives dialogClosed", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    const startedAtMs = await install();
    await addFrame(cdp, `${site.otherUrl}dialog.html?name=Removed&after=0`, { id: "removed" });
    await addFrame(cdp, `${site.url}dialog.html?name=Navigated&after=0`, { id: "navigated" });
    await pause(1000);
    await cdp.evaluate("document.getElementById('removed').remove()");
    await pause(300);
    await cdp.evaluate(`document.getElementById('navigated').src = ${JSON.stringify(`${site.url}shop.html`)}`);
    await pause(1000);
    const { events } = await collected(startedAtMs);
    assert.deepEqual(named(events).slice(0, 2).sort(), ["dialogOpened Navigated", "dialogOpened Removed"]);
    assert.deepEqual(named(events).slice(2), ["dialogClosed Removed", "dialogClosed Navigated"]);
  });
});

browserTest("the capture's own reload (collect, navigate, install) keeps the events of both loads and closes nothing", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    const startedAtMs = await install();
    await addFrame(cdp, `${site.otherUrl}dialog.html?name=First+load&after=0`);
    await pause(1000);
    const carried = (await collectDialogWatch()).entries as DialogWatchEntry[];
    await goTo(cdp, `${site.url}shop.html?again`);
    await install();
    await addFrame(cdp, `${site.otherUrl}dialog.html?name=Second+load&after=0`);
    await pause(1000);
    const joined = joinDialogLogs([carried], (await collectDialogWatch()).entries);
    assert.deepEqual(named(dialogEventsFromWatch(joined, null, startedAtMs).events!), ["dialogOpened First load", "dialogOpened Second load"]);
  });
});

browserTest("a Tab that enters the dialog of a cross-site frame sets focusMovedIn, at its step", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    const startedAtMs = await install();
    await addFrame(cdp, `${site.otherUrl}dialog.html?name=Offer`);
    await pause(800);
    const pressTimes: number[] = [];
    const tab = async () => {
      pressTimes.push(Date.now());
      for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await pause(150);
    };
    for (let press = 0; press < 3; press += 1) await tab(); // the three links
    await inOtherFrame("openDialog()");
    await pause(300);
    await tab(); // into the frame, onto the dialog's field
    await pause(300);
    const { events } = await collected(startedAtMs, { pressTimes, walkEndedAtMs: Date.now() });
    assert.deepEqual(events.map((e) => [e.event, e.step, e.focusMovedIn]), [["dialogOpened", 3, true]]);
  });
});

browserTest("with the frozen-page guard on, a frame in its own process is watched, not left paused, and times are the capture's", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    const guard = await openFrozenGuard({ port, host: "127.0.0.1", clock: "2020-01-01T00:00:00.000Z", diag: { mark: () => undefined } });
    try {
      await goTo(cdp, `${site.url}shop.html?frozen`);
      const startedAtMs = await install();
      await addFrame(cdp, `${site.url}dialog.html?name=Sandboxed&after=500`, { sandbox: "allow-scripts" });
      await cdp.evaluate("document.body.insertAdjacentHTML('beforeend', \"<div role='dialog' aria-label='Top'>x</div>\")");
      await pause(2000);
      assert.equal((await frameTargets()).length, 1, "the sandboxed frame is a target of its own, which the guard holds paused until it is guarded");
      const { events, frames } = await collected(startedAtMs);
      assert.deepEqual(named(events), ["dialogOpened Top", "dialogOpened Sandboxed"]);
      assert.ok(events.every((e) => e.atMs > 0 && e.atMs < 10_000), `times of a clock fixed in 2020: ${events.map((e) => e.atMs).join(", ")}`);
      assert.equal(frames?.failed, 0, frames?.error ?? "");
    } finally { await guard.close(); }
  });
});

browserTest("a frame session that fails leaves the top document's events and says why", OPTIONS, async () => {
  await onTheShop(async (cdp, site) => {
    const broken = () => ({ ...openPageSession(), send: async () => { throw new Error("no session for frames"); } });
    const startedAtMs = Date.now();
    assert.equal((await installDialogWatch(broken)).installed, true);
    await addFrame(cdp, `${site.otherUrl}dialog.html?after=0`);
    await cdp.evaluate("document.body.insertAdjacentHTML('beforeend', \"<div role='dialog' aria-label='Top'>x</div>\")");
    await pause(500);
    const { events, frames } = await collected(startedAtMs);
    assert.deepEqual(named(events), ["dialogOpened Top"]);
    assert.deepEqual(frames, { watched: 0, failed: 0, error: "no session for frames" });
  });
});

browserTest("a page without frames records what it did before", OPTIONS, async () => {
  await onTheShop(async (cdp) => {
    const startedAtMs = await install();
    await cdp.evaluate("document.body.insertAdjacentHTML('beforeend', \"<div role='dialog' aria-label='Top'>x</div>\")");
    await pause(300);
    const { events, frames } = await collected(startedAtMs);
    assert.deepEqual(events.map((e) => [e.event, e.name, e.trigger, e.step, e.focusMovedIn]), [["dialogOpened", "Top", "timer", null, false]]);
    assert.deepEqual(frames, { watched: 0, failed: 0, error: null });
  });
});

// A11-1016: a frame moving to another process is reported by both processes, in no fixed order. A busy top page makes the old one's
// "swap" come last; here it is held back until the new process's document has been handled, so the order does not depend on speed.
function lateSwap() {
  let held: Untyped[] | null = null;
  const forced = new Set<string>();
  const open = () => {
    const session = openPageSession();
    const onEvent: typeof session.onEvent = (handler) => session.onEvent((method, params, sessionId) => {
      if (method === "Page.frameDetached" && !sessionId && params.reason === "swap" && !held && !forced.size) {
        held = [method, params];
        return;
      }
      handler(method, params, sessionId);
      const frameId = sessionId && method === "Runtime.executionContextCreated" ? params.context.auxData?.frameId : undefined;
      if (!held || held[1].frameId !== frameId) return;
      handler(held[0], held[1]);
      forced.add(frameId);
      held = null;
    });
    return { ...session, onEvent };
  };
  return { open, forced };
}

const LATE_SWAPS = [
  ["a cross-site frame", (site: Site) => `${site.otherUrl}dialog.html?name=Late&after=500`],
  ["a frame nested in a cross-site frame", (site: Site) => `${site.otherUrl}nest.html?src=${encodeURIComponent(`${site.url}dialog.html?name=Late&after=500`)}`],
  ["a frame nested in a cross-site frame of the same site", (site: Site) => `${site.otherUrl}nest.html?src=${encodeURIComponent(`${site.otherUrl}dialog.html?name=Late&after=500`)}`],
] as const;

for (const [what, src] of LATE_SWAPS) {
  browserTest(`a swap that arrives after the new document does not lose the dialog of ${what}`, OPTIONS, async () => {
    await onTheShop(async (cdp, site) => {
      const swap = lateSwap();
      const startedAtMs = Date.now();
      assert.equal((await installDialogWatch(swap.open)).installed, true);
      await addFrame(cdp, src(site));
      await pause(2000);
      const { events, frames } = await collected(startedAtMs);
      assert.equal(swap.forced.size, 1, "the late order was forced");
      assert.deepEqual(named(events), ["dialogOpened Late"], frames?.error ?? "");
      assert.equal(frames?.failed, 0, frames?.error ?? "");
    });
  });
}

// A11-1140: a report that is slow to arrive must not move the dialog's time. Only the reports are held back: the rest passes at once.
const HELD_MS = 400;
function lateReports() {
  const session = openPageSession();
  const onEvent: typeof session.onEvent = (handler) => session.onEvent((method, params, sessionId) => {
    if (method === "Runtime.bindingCalled") setTimeout(() => handler(method, params, sessionId), HELD_MS);
    else handler(method, params, sessionId);
  });
  return { ...session, onEvent };
}

/** The page's own time of opening the cross-site frame's dialog. */
async function openInOtherFrame(): Promise<number> {
  const frame = await connect(port, (t) => t.type === "iframe" && t.url.startsWith("http://localhost"));
  try { return await frame.evaluate("(openDialog(), Date.now())"); } finally { frame.close(); }
}

const LATE_REPORTS = [
  { what: "a cross-site frame", src: (site: Site) => `${site.otherUrl}dialog.html?name=Framed`, frame: {}, offByMs: 100,
    open: () => openInOtherFrame(), ownProcess: true },
  { what: "a same-site frame", src: (site: Site) => `${site.url}dialog.html?name=Framed`, frame: {}, offByMs: 100,
    open: (cdp: Cdp) => cdp.evaluate("(document.querySelector('iframe').contentWindow.openDialog(), Date.now())"), ownProcess: false },
  // The parent looks at its frame elements every 100 ms, so the opening is noticed that much later at most.
  { what: "a hidden frame that is shown", src: (site: Site) => `${site.otherUrl}dialog.html?name=Framed&after=0`, frame: { style: "display:none" }, offByMs: 200,
    open: (cdp: Cdp) => cdp.evaluate("(document.querySelector('iframe').style.display = '', Date.now())"), ownProcess: true },
];

for (const { what, src, frame, offByMs, open, ownProcess } of LATE_REPORTS) {
  browserTest(`a report that arrives late does not move the time or the step of the dialog of ${what}`, OPTIONS, async () => {
    await onTheShop(async (cdp, site) => {
      await addFrame(cdp, src(site), frame);
      await pause(500);
      const startedAtMs = Date.now();
      assert.equal((await installDialogWatch(lateReports)).installed, true);
      await pause(800);
      if (ownProcess) assert.equal((await frameTargets()).length, 1, "the frame is a target of its own");
      const pressTimes: number[] = [];
      const tab = async () => {
        pressTimes.push(Date.now());
        for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      };
      await tab();
      await pause(50);
      const openedAtMs: number = await open(cdp);
      await pause(150);
      await cdp.evaluate("document.body.insertAdjacentHTML('beforeend', \"<div role='dialog' aria-label='Top'>x</div>\")");
      await pause(150);
      await tab();
      await pause(HELD_MS + 300); // the held reports arrive before the collect
      const { events, frames } = await collected(startedAtMs, { pressTimes, walkEndedAtMs: Date.now() });
      const framed = events.find((event) => event.name === "Framed")!;
      const offBy = framed.atMs - (openedAtMs - startedAtMs);
      assert.deepEqual({ order: named(events), step: framed.step, onTime: Math.abs(offBy) <= offByMs },
        { order: ["dialogOpened Framed", "dialogOpened Top"], step: 1, onTime: true },
        `the frame's dialog is dated ${offBy} ms after it opened; ${frames?.error ?? ""}`);
    });
  });
}
