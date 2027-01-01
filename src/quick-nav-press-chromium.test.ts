/**
 * A11-915 IN A REAL CHROMIUM: a page that focuses its search field AFTER the focus read before a quick-navigation key has
 * returned. The real `guardedSweepIo`, `sweepInDirection` and input watch drive it. NVDA is a model (`nvda-mode-model.ts`):
 * in browse mode it keeps the key and moves through the headings, in focus mode the key goes to the page as a trusted key.
 * The fake key waits until the page has taken focus, so the race is forced.
 * A11-918's page has headings between the field and the cursor, and its NVDA moves its cursor to the field. No NVDA and no speech claim.
 * Skips, with its reason, where no Chromium starts.
 */
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";

import { collectByType, guardedSweepIo, sweepInDirection, typeInWindow, walkSweep, type CollectSeams } from "./capture-probes.ts";
import { FOCUS_DESCRIPTOR_EXPRESSION, startInputWatch, type FocusDescriptor, type InputWatch } from "./browse-mode-guard.ts";
import { connect, fixturePage, launch, SKIP, targetsOf, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { createNvdaModeModel } from "./fixtures/nvda-mode-model.ts";
import { settledFocusExpression, type SettledRead } from "./settled-focus.ts";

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

async function onFixture(query: string, work: (page: Page) => Promise<void>, fixture = "focus-after-read"): Promise<void> {
  const server = await fixturePage(fixture, "index.html");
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

/**
 * NVDA's browse cursor over the page's headings, from the document's end. With `followsFocus` a field the page focused takes
 * the cursor to it, as NVDA did on `:19027` (A11-918); without, the cursor stays.
 */
function fakeNvda(cdp: Cdp, { followsFocus = false } = {}) {
  const model = createNvdaModeModel();
  const log: string[] = [];
  let at = Number.POSITIVE_INFINITY;
  let fieldHeard = false;
  let stolenHeard = 0;
  const headingsOf = () => cdp.evaluate("[...document.querySelectorAll('h1,h2')].map((h) => h.textContent)") as Promise<string[]>;
  const quickNavHeading = async (by: -1 | 1) => {
    await until("the page to have taken focus", 10_000, async () => !(await cdp.evaluate("window.focusPending")));
    // A11-1080: a button that took the focus takes the cursor too, and is spoken.
    const stolen = followsFocus ? await cdp.evaluate("window.stolen || 0") as number : 0;
    if (stolen > stolenHeard) {
      stolenHeard = stolen;
      at = await cdp.evaluate("[...document.querySelectorAll('h1,h2')].filter((h) => h.compareDocumentPosition(document.getElementById('b')) & Node.DOCUMENT_POSITION_FOLLOWING).length - 0.5") as number;
      log.push("Stolen, button");
    }
    if (await fieldFocused(cdp)) {
      // Between the last heading before the field and the first after it.
      if (followsFocus) at = await cdp.evaluate("[...document.querySelectorAll('h1,h2')].filter((h) => h.compareDocumentPosition(document.getElementById('q')) & Node.DOCUMENT_POSITION_FOLLOWING).length - 0.5") as number;
      if (!fieldHeard || followsFocus) {
        fieldHeard = true;
        model.focusEditable();
        log.push("Search Emojis or Stickers, edit text, focus mode");
      }
    }
    if (model.quickNav() === "typed") {
      await key(cdp, "H");
      log.push("Search Emojis or Stickers, edit text, H");
      return;
    }
    const headings = await headingsOf();
    const from = Math.min(at, headings.length);
    const found = by < 0 ? Math.ceil(from) - 1 : Math.floor(from) + 1;
    if (found < 0 || found >= headings.length) { log.push(`no ${by < 0 ? "previous" : "next"} heading`); return; }
    at = found;
    await cdp.evaluate(`document.querySelectorAll('h1,h2')[${at}].scrollIntoView({ block: "center" })`);
    // NVDA speaks before the worker reads again, so the smooth scroll is under way by then.
    await awaited(cdp, TWO_FRAMES);
    log.push(`${headings[at]}, heading`);
  };
  return { model, log, quickNavHeading, previousHeading: () => quickNavHeading(-1), toEnd: () => { at = Number.POSITIVE_INFINITY; } };
}

function guardedOn({ cdp }: Page, { nvda, keys, marks }: { nvda: ReturnType<typeof fakeNvda>, keys: InputWatch | null, marks: Array<[string, Json]> }) {
  const where = "sweep:heading";
  return guardedSweepIo(where, { mark: (name: string, fields: Json) => { marks.push([name, fields]); } } as never, {
    readFocus: async () => await cdp.evaluate(FOCUS_DESCRIPTOR_EXPRESSION) as FocusDescriptor,
    readSettled: async (previous, always) => await awaited(cdp, settledFocusExpression(previous, always)) as SettledRead,
    blur: async () => { await cdp.evaluate("document.activeElement?.blur()"); },
    escape: async () => { if (nvda.model.escape() === "reached-page") await key(cdp, "Escape"); },
    keys,
  });
}

/** Control+End, and wait for the smooth scroll away from the top to end. */
async function scrollToEnd(cdp: Cdp) {
  await cdp.evaluate("window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })");
  await awaited(cdp, TWO_FRAMES);
}

async function sweepBackward(page: Page, keys: InputWatch | null = page.watch) {
  const { cdp } = page;
  const nvda = fakeNvda(cdp);
  const marks: Array<[string, Json]> = [];
  const swept = await guardedOn(page, { nvda, keys, marks });
  await scrollToEnd(cdp);
  const out: string[] = [];
  const result = await sweepInDirection({}, {
    label: "heading", out, seenKeys: new Set<string>(), trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 },
    deadline: Number.POSITIVE_INFINITY, diag: {} as never, onItem: null,
  }, { ...swept, perform: nvda.previousHeading, spokenPhraseLog: async () => [...nvda.log], liveTexts: async () => [] });
  return { out, result, marks, nvda };
}

/** The whole heading sweep, `collectByType` and the walk decision, over a cursor that follows the focus. */
async function collectHeadings(page: Page) {
  const { cdp } = page;
  const nvda = fakeNvda(cdp, { followsFocus: true });
  const marks: Array<[string, Json]> = [];
  const observed: Record<string, { asked: boolean, complete?: boolean }> = {};
  const anchorEnd = async () => { await scrollToEnd(cdp); nvda.toEnd(); };
  await anchorEnd();
  const seams: CollectSeams = {
    pageState: async () => null,
    installLiveTextLog: async () => true,
    sweepIo: async () => ({
      ...(await guardedOn(page, { nvda, keys: page.watch, marks })),
      perform: (command) => nvda.quickNavHeading((command as { by: -1 | 1 }).by),
      spokenPhraseLog: async () => [...nvda.log], liveTexts: async () => [],
    }),
    walk: (trips, walks) => walkSweep(trips, Object.assign(walks, { anchorEnd, escape: async () => undefined })),
  };
  const list = await collectByType({ prev: { by: -1 }, next: { by: 1 } }, {
    label: "heading", deadline: Number.POSITIVE_INFINITY, observed,
    diag: { entries: [], mark: (name: string, fields: Json) => { marks.push([name, fields]); } } as never,
    trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 },
  }, seams);
  return { list, observed: observed.heading, mark: marks.find(([name]) => name === "sweep")![1] };
}

const HEADINGS_BACKWARD = ["Weather, heading", "Food, heading", "Animals, heading", "Stickers, heading"];

test.skipIf(Boolean(SKIP))("the page without the focus call: the list the sweep reads", { timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async (page) => {
    const { out, result } = await sweepBackward(page);
    assert.deepEqual(out, HEADINGS_BACKWARD);
    assert.equal(result.stop, "exhausted");
  });
});

test.skipIf(Boolean(SKIP))("a field that takes focus after the guard's read gets no letter, and the list is the same", { timeout: 60_000 }, async () => {
  await onFixture("", async (page) => {
    const { out, result } = await sweepBackward(page);
    assert.equal(await fieldValue(page.cdp), "", "no letter in the field");
    assert.deepEqual(page.watch.entries(), []);
    assert.deepEqual(out, HEADINGS_BACKWARD);
    assert.equal(result.stop, "exhausted");
  });
});

test.skipIf(Boolean(SKIP))("control: with no key listener (worker 0.30.4) the letter is typed into the field", { timeout: 60_000 }, async () => {
  await onFixture("", async (page) => {
    await sweepBackward(page, null);
    assert.equal(await fieldValue(page.cdp), "H");
  });
});

test.skipIf(Boolean(SKIP))("a focus in mid-sweep that takes the cursor to the field loses no heading (A11-918)", { timeout: 90_000 }, async () => {
  let untouched: string[] = [];
  await onFixture("?nofocus", async (page) => { untouched = (await collectHeadings(page)).list; }, "focus-mid-sweep");
  await onFixture("", async (page) => {
    const { list, observed, mark } = await collectHeadings(page);
    assert.equal(untouched.length, 8);
    assert.deepEqual(list, untouched);
    assert.equal(observed.complete, true);
    assert.ok(mark.keysCancelled.count > 0, "the page did take the focus");
    assert.equal(mark.place.lost, false);
    assert.equal(await fieldValue(page.cdp), "");
  }, "focus-mid-sweep");
});

test.skipIf(Boolean(SKIP))("a field that takes focus each time the scroll arrives at the top loses no heading (A11-981)", { timeout: 150_000 }, async () => {
  let untouched: string[] = [];
  await onFixture("?nofocus", async (page) => { untouched = (await collectHeadings(page)).list; }, "focus-at-each-top");
  await onFixture("", async (page) => {
    const { list, observed, mark } = await collectHeadings(page);
    assert.equal(untouched.length, 13);
    assert.deepEqual(list, untouched);
    assert.equal(observed.complete, true);
    assert.ok(mark.keysCancelled.count >= 2, "the page took the focus again on the way back");
    assert.equal(mark.keysCancelled.gaveUp, false);
    assert.equal(mark.place.lost, false);
    assert.equal(await fieldValue(page.cdp), "");
  }, "focus-at-each-top");
});

/** Puts a button before the first section and focuses it, once, when the scroll brings "Food" into the upper half. */
const FOCUS_A_BUTTON = `(() => {
  document.documentElement.style.scrollBehavior = "auto";
  const button = Object.assign(document.createElement("button"), { id: "b", textContent: "Stolen" });
  button.style.cssText = "position: fixed; top: 0; right: 0";
  document.querySelector("main").prepend(button);
  const food = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Food");
  addEventListener("scroll", () => {
    const { top } = food.getBoundingClientRect();
    if (window.stolen || top < 0 || top > innerHeight / 2 + 50) return;
    window.stolen = 1;
    button.focus({ preventScroll: true });
  });
})()`;

test.skipIf(Boolean(SKIP))("a button the page focuses after a scroll loses no heading (A11-1080)", { timeout: 90_000 }, async () => {
  // One page load: the untouched page's list is the four headings the first test of this file reads.
  await onFixture("?nofocus", async (page) => {
    await page.cdp.evaluate(FOCUS_A_BUTTON);
    const { list, observed, mark } = await collectHeadings(page);
    assert.equal(await page.cdp.evaluate("window.stolen"), 1, "the page did take the focus");
    assert.deepEqual(list, HEADINGS_BACKWARD);
    assert.equal(observed.complete, true);
    assert.equal(mark.keysCancelled.count, 0, "a button cancels no key");
    assert.ok(mark.place.regained >= 1);
    assert.equal(mark.place.lost, false);
  });
});

/** What the page's `input` and `keydown` listeners saw, installed after the worker's, as a page's own would be. */
const SEEN = "window.seen = []; addEventListener('keydown', (e) => window.seen.push(e.key), true)";

test.skipIf(Boolean(SKIP))("armed: a printable key is cancelled; Escape, Tab, Ctrl+letter and an untrusted key are not", { timeout: 60_000 }, async () => {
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

test.skipIf(Boolean(SKIP))("a key sent inside a typing window reaches the field although the listener was armed", { timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async ({ cdp, watch }) => {
    await cdp.evaluate("document.getElementById('q').focus()");
    await watch.setKeyCancel(true);
    await typeInWindow("7", { type: () => key(cdp, "7"), heard: async () => "" }, watch);
    assert.equal(await fieldValue(cdp), "7");
    assert.deepEqual(watch.cancelledKeys(), []);
  });
});

test.skipIf(Boolean(SKIP))("a key in a same-origin frame is cancelled", { timeout: 60_000 }, async () => {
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

test.skipIf(Boolean(SKIP))("a document loaded mid-sweep is covered from the next arming", { timeout: 60_000 }, async () => {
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

test.skipIf(Boolean(SKIP))("input typed into a document loaded after the watch was installed is reported", { timeout: 60_000 }, async () => {
  await onFixture("?nofocus", async ({ cdp, watch, url }) => {
    await cdp.send("Page.navigate", { url: `${url}&again` });
    await until("the new document", 10_000, () => cdp.evaluate("location.search.endsWith('again') && document.readyState === 'complete'").catch(() => false));
    await cdp.evaluate("document.getElementById('q').focus()");
    await key(cdp, "H");
    await watch.flush();
    assert.deepEqual(watch.entries().map((entry) => entry.data), ["H"]);
  });
});
