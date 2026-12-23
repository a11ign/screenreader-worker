/**
 * A11-915 IN A REAL CHROMIUM: a page that focuses its search field AFTER the focus read before a quick-navigation key has
 * returned. The real `guardedSweepIo`, `sweepInDirection` and input watch drive it. NVDA is a model (`nvda-mode-model.ts`):
 * in browse mode it keeps the key and moves through the headings, in focus mode the key goes to the page as a trusted key.
 * The fake key waits until the page has taken focus, so the race is forced. No NVDA and no speech claim.
 * Skips, with its reason, where no Chromium starts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { guardedSweepIo, sweepInDirection, typeInWindow } from "./capture-probes.ts";
import { FOCUS_DESCRIPTOR_EXPRESSION, startInputWatch, type FocusDescriptor, type InputWatch } from "./browse-mode-guard.ts";
import { connect, fixturePage, launch, SKIP, targetsOf, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { createNvdaModeModel } from "./fixtures/nvda-mode-model.ts";
import { settledFocusExpression, type SettledRead } from "./settled-focus.ts";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP replies are untyped JSON

/** The input watch's own connection: it needs the events, which the harness's socket does not give. */
async function watchedSession(port: number) {
  const socket = new WebSocket((await targetsOf(port)).find((t) => t.type === "page")!.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  let id = 0;
  const waiting = new Map<number, (message: Json) => void>();
  const handlers: Array<(method: string, params: Json) => void> = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id === undefined) for (const handler of handlers) handler(message.method, message.params);
    else waiting.get(message.id)?.(message);
  });
  const send = (method: string, params: Record<string, unknown>) => new Promise<Json>((resolve) => {
    const mine = ++id;
    waiting.set(mine, (message) => resolve(message.result));
    socket.send(JSON.stringify({ id: mine, method, params }));
  });
  const watch = await startInputWatch({ send, onEvent: (handler) => { handlers.push(handler); } });
  return { watch, close: () => socket.close() };
}

type Page = { cdp: Cdp; watch: InputWatch; url: string };

async function onFixture(query: string, work: (page: Page) => Promise<void>): Promise<void> {
  const server = await fixturePage("focus-after-read", "index.html");
  const url = server.url + query;
  const browser = await launch(url, undefined, ["--window-size=800,600"]);
  const cdp = await connect(browser.port);
  let session: Awaited<ReturnType<typeof watchedSession>> | undefined;
  try {
    await until("the page to have loaded", 10_000, () => 
      // A read made while the first document is being replaced throws: not loaded yet.
      cdp.evaluate("location.protocol === 'http:' && document.readyState === 'complete' && !window.focusPending").catch(() => false));
    session = await watchedSession(browser.port);
    await work({ cdp, watch: session.watch, url });
  } finally {
    session?.close();
    cdp.close();
    await browser.stop();
    await server.close();
  }
}

const awaited = async (cdp: Cdp, expression: string) =>
  (await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;

async function key(cdp: Cdp, name: string, extra: Record<string, unknown> = {}) {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, text: name.length === 1 ? name : undefined, ...extra });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: name });
}

const fieldValue = (cdp: Cdp) => cdp.evaluate("document.getElementById('q').value") as Promise<string>;
const fieldFocused = (cdp: Cdp) => cdp.evaluate("document.activeElement?.id === 'q'") as Promise<boolean>;

const TWO_FRAMES = "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))";

/** NVDA's browse cursor over the page's headings, from the document's end: the "previous heading" walk. */
function fakeNvda(cdp: Cdp) {
  const model = createNvdaModeModel();
  const log: string[] = [];
  let at = Number.POSITIVE_INFINITY;
  let fieldHeard = false;
  const previousHeading = async () => {
    await until("the page to have taken focus", 10_000, async () => !(await cdp.evaluate("window.focusPending")));
    if (await fieldFocused(cdp) && !fieldHeard) {
      fieldHeard = true;
      model.focusEditable();
      log.push("Search Emojis or Stickers, edit text, focus mode");
    }
    if (model.quickNav() === "typed") {
      await key(cdp, "H");
      log.push("Search Emojis or Stickers, edit text, H");
      return;
    }
    const headings = await cdp.evaluate("[...document.querySelectorAll('h1,h2')].map((h) => h.textContent)") as string[];
    at = Math.min(at, headings.length) - 1;
    if (at < 0) { at = 0; log.push("no previous heading"); return; }
    await cdp.evaluate(`document.querySelectorAll('h1,h2')[${at}].scrollIntoView({ block: "center" })`);
    // NVDA speaks before the worker reads again, so the smooth scroll is under way by then.
    await awaited(cdp, TWO_FRAMES);
    log.push(`${headings[at]}, heading`);
  };
  return { model, log, previousHeading };
}

async function sweepBackward({ cdp, watch }: Page, keys: InputWatch | null = watch) {
  const nvda = fakeNvda(cdp);
  const marks: Array<[string, Json]> = [];
  const swept = await guardedSweepIo("sweep:heading", { mark: (name: string, fields: Json) => { marks.push([name, fields]); } } as never, {
    readFocus: async () => await cdp.evaluate(FOCUS_DESCRIPTOR_EXPRESSION) as FocusDescriptor,
    readSettled: async (previous, always) => await awaited(cdp, settledFocusExpression(previous, always)) as SettledRead,
    blur: async () => { await cdp.evaluate("document.activeElement?.blur()"); },
    escape: async () => { if (nvda.model.escape() === "reached-page") await key(cdp, "Escape"); },
    keys,
  });
  // Control+End, and wait for the smooth scroll away from the top to end.
  await cdp.evaluate("window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })");
  await awaited(cdp, TWO_FRAMES);
  const out: string[] = [];
  const result = await sweepInDirection({}, {
    label: "heading", out, seenKeys: new Set<string>(), trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 },
    deadline: Number.POSITIVE_INFINITY, diag: {} as never, onItem: null,
  }, { ...swept, perform: nvda.previousHeading, spokenPhraseLog: async () => [...nvda.log], liveTexts: async () => [] });
  return { out, result, marks, nvda };
}

const HEADINGS_BACKWARD = ["Weather, heading", "Food, heading", "Animals, heading", "Stickers, heading"];

test("the page without the focus call: the list the sweep reads", { skip: SKIP, timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async (page) => {
    const { out, result } = await sweepBackward(page);
    assert.deepEqual(out, HEADINGS_BACKWARD);
    assert.equal(result.stop, "exhausted");
  });
});

test("a field that takes focus after the guard's read gets no letter, and the list is the same", { skip: SKIP, timeout: 60_000 }, async () => {
  await onFixture("", async (page) => {
    const { out, result } = await sweepBackward(page);
    assert.equal(await fieldValue(page.cdp), "", "no letter in the field");
    assert.deepEqual(page.watch.entries(), []);
    assert.deepEqual(out, HEADINGS_BACKWARD);
    assert.equal(result.stop, "exhausted");
  });
});

test("control: with no key listener (worker 0.30.4) the letter is typed into the field", { skip: SKIP, timeout: 60_000 }, async () => {
  await onFixture("", async (page) => {
    await sweepBackward(page, null);
    assert.equal(await fieldValue(page.cdp), "H");
  });
});

/** What the page's `input` and `keydown` listeners saw, installed after the worker's, as a page's own would be. */
const SEEN = "window.seen = []; addEventListener('keydown', (e) => window.seen.push(e.key), true)";

test("armed: a printable key is cancelled; Escape, Tab, Ctrl+letter and an untrusted key are not", { skip: SKIP, timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async ({ cdp, watch }) => {
    await cdp.evaluate(`${SEEN}; document.getElementById('q').focus()`);
    await watch.setKeyCancel(true);
    await key(cdp, "H");
    await key(cdp, "H", { modifiers: 8 });
    await key(cdp, "k", { modifiers: 2, text: undefined });
    await key(cdp, "Escape", { text: undefined });
    await key(cdp, "Tab", { text: undefined });
    await cdp.evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true }))");
    await watch.flush();
    assert.deepEqual(await cdp.evaluate("window.seen"), ["k", "Escape", "Tab", "u"]);
    assert.equal(await fieldValue(cdp), "");
    assert.deepEqual(watch.cancelledKeys(), [{ key: "H", frame: "" }, { key: "H", frame: "" }]);
    await watch.setKeyCancel(false);
    await cdp.evaluate("document.getElementById('q').focus()");
    await key(cdp, "H");
    assert.equal(await fieldValue(cdp), "H");
  });
});

test("a key sent inside a typing window reaches the field although the listener was armed", { skip: SKIP, timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async ({ cdp, watch }) => {
    await cdp.evaluate("document.getElementById('q').focus()");
    await watch.setKeyCancel(true);
    await typeInWindow("7", { type: () => key(cdp, "7"), heard: async () => "" }, watch);
    assert.equal(await fieldValue(cdp), "7");
    assert.deepEqual(watch.cancelledKeys(), []);
  });
});

test("a key in a same-origin frame is cancelled", { skip: SKIP, timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async ({ cdp, watch }) => {
    await awaited(cdp, `new Promise((resolve) => { const frame = document.createElement("iframe");
      frame.onload = () => resolve(true); frame.srcdoc = "<input id=inner>"; document.body.append(frame); })`);
    await cdp.evaluate("document.querySelector('iframe').contentDocument.getElementById('inner').focus()");
    await watch.setKeyCancel(true);
    await key(cdp, "H");
    await watch.flush();
    assert.equal(await cdp.evaluate("document.querySelector('iframe').contentDocument.getElementById('inner').value"), "");
    assert.equal(watch.cancelledKeys().length, 1);
  });
});

test("a document loaded mid-sweep is covered from the next arming", { skip: SKIP, timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async ({ cdp, watch, url }) => {
    await watch.setKeyCancel(true);
    await cdp.send("Page.navigate", { url: `${url}&again` });
    await until("the new document", 10_000, () => cdp.evaluate("location.search.endsWith('again') && document.readyState === 'complete'").catch(() => false));
    await cdp.evaluate("document.getElementById('q').focus()");
    assert.equal(await cdp.evaluate("window.__a11ignCancelKeys === true"), false, "a new document starts disarmed");
    await watch.setKeyCancel(true);
    await key(cdp, "H");
    await watch.flush();
    assert.equal(await fieldValue(cdp), "");
    assert.equal(watch.cancelledKeys().length, 1);
  });
});

test("input typed into a document loaded after the watch was installed is reported", { skip: SKIP, timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async ({ cdp, watch, url }) => {
    await cdp.send("Page.navigate", { url: `${url}&again` });
    await until("the new document", 10_000, () => cdp.evaluate("location.search.endsWith('again') && document.readyState === 'complete'").catch(() => false));
    await cdp.evaluate("document.getElementById('q').focus()");
    await key(cdp, "H");
    await watch.flush();
    assert.deepEqual(watch.entries().map((entry) => entry.data), ["H"]);
  });
});
