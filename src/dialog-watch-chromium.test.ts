// A11-743: THE WATCH AGAINST A REAL CHROMIUM. A fixture page opens an aria-modal dialog 2 s after load and holds Tab inside it; the real
// watch expressions and the real `runTabWalk` run over it. The seams press Tab and read the focused element's name through CDP, which is the
// stand-in for NVDA on Linux: this test makes no speech claim, it asserts the page's DOM events and the walk's stops.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as the A11-737 tests do.
import { test } from "node:test";
import assert from "node:assert/strict";

import { isDialogEvent } from "./capture-events.ts";
import { COLLECT_DIALOG_WATCH_EXPRESSION, INSTALL_DIALOG_WATCH_EXPRESSION, dialogEventsFromWatch } from "./dialog-watch.ts";
import { fixturePage, launch, SKIP } from "./js-dialog-chromium-harness.ts";
import { newWalkState, nextWalkStep, runTabWalk, type WalkSeams } from "./tab-walk.ts";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP replies and page values are untyped JSON
type Cdp = { evaluate: (expression: string) => Promise<Json>; send: (method: string, params?: object) => Promise<Json>; close: () => void };

async function connect(port: number): Promise<Cdp> {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  let id = 0;
  const waiting = new Map<number, (message: Json) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    waiting.get(message.id)?.(message);
  });
  const send = (method: string, params: object = {}) => new Promise<Json>((resolve, reject) => {
    const mine = ++id;
    waiting.set(mine, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)));
    socket.send(JSON.stringify({ id: mine, method, params }));
  });
  const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  return { evaluate, send, close: () => socket.close() };
}

const until = async (what: string, ms: number, check: () => Promise<boolean>) => {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

/** Opens `url`, waits for load, and returns the connection and the instant the capture "started" (just before the navigation). */
async function open(port: number, url: string) {
  const cdp = await connect(port);
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const startedAtMs = Date.now();
  await cdp.send("Page.navigate", { url });
  await until("the page to load", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete");
  return { cdp, startedAtMs };
}

const FOCUSED = `(() => {
  const el = document.activeElement;
  window.__ids ??= new WeakMap(); window.__next ??= 1;
  if (el && !window.__ids.has(el)) window.__ids.set(el, window.__next++);
  const name = el && (el.getAttribute("aria-label") || el.textContent || el.id || el.tagName).trim();
  return { name, id: el && el !== document.body ? "|" + window.__ids.get(el) : null, inPage: document.hasFocus() };
})()`;

/** Tab through CDP, then read where focus is. The third press is followed by a wait for the dialog the page opens on its own timer. */
function cdpSeams(cdp: Cdp, hold: () => Promise<void>): WalkSeams {
  let presses = 0;
  const press = async (state: ReturnType<typeof newWalkState>) => {
    presses += 1;
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    const read = await cdp.evaluate(FOCUSED);
    const phrase = `${read.name}`;
    // Pacing: after the third press the walk waits for the page's own timer, so "step 3" does not race the clock. The next press is stamped after it.
    if (presses === 3) await hold();
    return { ...nextWalkStep(state, { phrase, inPage: read.inPage, identity: read.id, pageAnswered: true }), phrase };
  };
  return {
    press, now: Date.now,
    startAtDocument: async () => { await cdp.evaluate("document.activeElement && document.activeElement.blur()"); return { reset: null, heldBefore: null, heldAfter: null }; },
    restartAtDocumentStart: async () => undefined,
    firstStopRead: async () => null,
    confirmLeftPage: async () => ({ tabbableAfter: null, focus: null }),
    retryFromLastStop: press,
  };
}

test("a dialog the page opens 2 s after load is recorded at the step it was seen, and the walk's stops are inside it", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await fixturePage("dialog-mid-walk", "opens-after-2s.html");
  const browser = await launch();
  try {
    const { cdp, startedAtMs } = await open(browser.port, page.url);
    assert.deepEqual(await cdp.evaluate(INSTALL_DIALOG_WATCH_EXPRESSION), { installed: true });
    const hold = () => until("the dialog to be in the DOM", 5_000, async () => (await cdp.evaluate("!!document.querySelector('[role=dialog]')")) === true);
    const walk = await runTabWalk(cdpSeams(cdp, hold), Date.now() + 60_000, 8);
    await cdp.evaluate("document.getElementById('close').click()");
    await until("the dialog to be gone", 5_000, async () => (await cdp.evaluate("!document.querySelector('[role=dialog]')")) === true);
    const { entries } = await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION);
    const { events } = dialogEventsFromWatch(entries, walk, startedAtMs);

    const opened = events!.filter((e) => e.event === "dialogOpened");
    assert.equal(opened.length, 1);
    assert.deepEqual({ ...opened[0], atMs: undefined }, {
      event: "dialogOpened", step: 3, atMs: undefined, role: "dialog", name: "Join our list", modal: true, focusMovedIn: true, trigger: "timer",
    });
    assert.ok(opened[0].atMs >= 2000, `opened at ${opened[0].atMs} ms`);

    assert.deepEqual(walk.stops.slice(0, 3), ["Link one", "Link two", "Link three"]);
    const inside = walk.stops.slice(3);
    assert.ok(inside.length >= 3, `the walk kept going inside the dialog: ${inside.join(" | ")}`);
    assert.ok(inside.every((stop) => ["Email address", "Sign up", "Close"].includes(stop)), `a stop outside the dialog: ${inside.join(" | ")}`);

    const closed = events!.filter((e) => e.event === "dialogClosed");
    assert.equal(closed.length, 1);
    assert.equal(events!.indexOf(closed[0]) > events!.indexOf(opened[0]), true);
    assert.equal(closed[0].name, "Join our list");
    assert.equal(closed[0].modal, true);
    assert.equal(closed[0].focusMovedIn, true);
    assert.ok(closed[0].atMs > opened[0].atMs);
    assert.ok(events!.every(isDialogEvent));
    cdp.close();
  } finally {
    await browser.stop();
    await page.close();
  }
});

test("a page with no dialog records no events, and a role=dialog that stays hidden records nothing until it is shown", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await fixturePage("dialog-mid-walk", "no-dialog.html");
  const browser = await launch();
  try {
    const { cdp, startedAtMs } = await open(browser.port, page.url);
    await cdp.evaluate(INSTALL_DIALOG_WATCH_EXPRESSION);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await cdp.evaluate("document.getElementById('late').removeAttribute('hidden')");
    await until("the shown dialog", 3_000, async () => (await cdp.evaluate("document.getElementById('late').checkVisibility()")) === true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { entries } = await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION);
    assert.deepEqual(entries.map((e: { kind: string; name: string }) => [e.kind, e.name]), [["opened", "Held back"]], "nothing before `hidden` was removed");
    assert.ok(dialogEventsFromWatch(entries, null, startedAtMs).events!.every(isDialogEvent));

    await cdp.evaluate(INSTALL_DIALOG_WATCH_EXPRESSION);
    await cdp.evaluate("document.getElementById('late').setAttribute('hidden', '')");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION);
    assert.deepEqual(second.entries.map((e: { kind: string }) => e.kind), ["opened", "closed"], "a dialog present at install is recorded as load, and closed when hidden");
    assert.equal(second.entries[0].trigger, "load");
    assert.equal((await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION)).entries, null, "a second read finds nothing installed: null, never []");
    cdp.close();
  } finally {
    await browser.stop();
    await page.close();
  }
});
