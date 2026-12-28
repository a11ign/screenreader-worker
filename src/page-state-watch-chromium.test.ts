// IS THE PAGE STILL AS IT WAS LOADED, ASKED OF A REAL CHROMIUM (A11-1046): each signal is made to differ on its own, and the watch
// says which. SKIPS, WITH ITS REASON, where no Chromium is installed, through `js-dialog-chromium-harness.ts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { FOCUS_RESET_EXPRESSION, LIVE_TEXT_LOG_INSTALL } from "./browser-session.ts";
import { PAGE_WATCH_INSTALL_EXPRESSION, PAGE_WATCH_RESTORE_EXPRESSION, readPageSinceLoad } from "./page-state-watch.ts";
import { connect, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";

const PAGE = `<!doctype html><title>Watched</title><body style="height:4000px">
<a id="a" href="#x">Alpha</a><button id="b">Beta</button><input id="name"><p id="text">Some words to select</p>
<div id="box" style="height:50px;overflow:auto"><div style="height:500px">tall</div></div>
<div id="pop" popover>Panel</div><div id="host"></div>
<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<span>in the shadow</span>";</script>`;

type Page = { evaluate: (expression: string) => Promise<unknown>; tab: () => Promise<void> };

/** A fresh browser on `body`, watched once loaded; `run` changes the page. */
async function onWatchedPage<T>(run: (page: Page) => Promise<T>, body = PAGE): Promise<T> {
  const server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(body); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const browser = await launch(url);
  try {
    const cdp = await connect(browser.port);
    try {
      await until("the page has loaded", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete" && (await cdp.evaluate("location.href")) === url);
      await cdp.evaluate(PAGE_WATCH_INSTALL_EXPRESSION);
      const key = (type: string) => cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      return await run({ evaluate: cdp.evaluate, tab: async () => { await key("rawKeyDown"); await key("keyUp"); } });
    } finally { cdp.close(); }
  } finally {
    await browser.stop();
    server.closeAllConnections();
    server.close();
  }
}

const restore = async ({ evaluate }: Page) => readPageSinceLoad(await evaluate(PAGE_WATCH_RESTORE_EXPRESSION));
const AS_LOADED = { asLoaded: true, changed: [] };
const OPTIONS = { skip: SKIP, timeout: 120_000 };

test("a page nothing touched is as loaded", OPTIONS, async () => {
  assert.deepEqual(await onWatchedPage(restore), AS_LOADED);
});

test("focus and window scroll are put back, and the next Tab reaches the first control", OPTIONS, async () => {
  await onWatchedPage(async (page) => {
    await page.tab();
    await page.tab();
    await page.evaluate("window.scrollTo(0, 900)");
    assert.equal(await page.evaluate("document.activeElement.id"), "b", "positive control: focus was moved");
    assert.deepEqual(await restore(page), AS_LOADED);
    assert.equal(await page.evaluate("document.activeElement === document.body && window.scrollY === 0"), true);
    await page.tab();
    assert.equal(await page.evaluate("document.activeElement.id"), "a");
  });
});

// The Tab walk runs this before its first Tab, and both probes do: a watch that counted it would never spare a load.
test("the worker's own focus reset and live-text log are not the page changing", OPTIONS, async () => {
  await onWatchedPage(async (page) => {
    await page.tab();
    await page.evaluate(FOCUS_RESET_EXPRESSION);
    await page.evaluate(LIVE_TEXT_LOG_INSTALL);
    assert.deepEqual(await restore(page), AS_LOADED);
  });
});

const CHANGES: [why: string, change: string][] = [
  ["dom", "document.getElementById('b').setAttribute('aria-expanded', 'true')"],
  ["dom", "document.getElementById('text').textContent = '5 suggestions available'"],
  ["dom", "document.getElementById('host').shadowRoot.querySelector('span').textContent = 'changed'"],
  ["address", "history.pushState({}, '', '/elsewhere')"],
  ["inner-scroll", "document.getElementById('box').scrollTop = 100"],
  ["selection", "getSelection().selectAllChildren(document.getElementById('text'))"],
  ["form-value", "document.getElementById('name').value = '123456'"],
  ["input-event", "document.getElementById('name').dispatchEvent(new Event('input', { bubbles: true }))"],
  ["popover-or-modal", "document.getElementById('pop').showPopover(); 1"],
  ["toggle-event", "document.getElementById('pop').dispatchEvent(new Event('toggle')) && 1"],
  ["change-event", "document.getElementById('name').dispatchEvent(new Event('change', { bubbles: true }))"],
  ["shadow-root", "document.getElementById('pop').attachShadow({ mode: 'open' }) && 1"],
  ["dom", "document.body.appendChild(document.createElement('span')) && 1"],
  ["style-sheet", "const s = new CSSStyleSheet(); document.adoptedStyleSheets = [s]; 1"],
  ["form-value", "document.getElementById('name').indeterminate = true"],
  ["form-value", "document.getElementById('name').setCustomValidity('no') || 1"],
  // What the page does on losing focus happens while focus is being put back.
  ["dom", "const b = document.getElementById('b'); b.focus(); b.onblur = () => b.setAttribute('data-left', ''); 1"],
];

for (const [why, change] of CHANGES) {
  test(`${why}: ${change}`, OPTIONS, async () => {
    const answer = await onWatchedPage(async (page) => { await page.evaluate(change); return restore(page); });
    assert.equal(answer.asLoaded, false);
    assert.ok(answer.changed.includes(why), answer.changed.join());
  });
}

for (const [why, body] of [["frames", "<iframe></iframe>"], ["custom-element", "<my-widget></my-widget>"]] as const) {
  test(`a page holding ${why} cannot be read, so it is never as loaded`, OPTIONS, async () => {
    assert.deepEqual(await onWatchedPage(restore, `<!doctype html><title>t</title>${body}`), { asLoaded: false, changed: [why] });
  });
}

test("a page that focused something itself has that focus put back", OPTIONS, async () => {
  await onWatchedPage(async (page) => {
    await page.evaluate("document.getElementById('b').focus(); 1");
    await page.evaluate(PAGE_WATCH_INSTALL_EXPRESSION);
    await page.evaluate("document.getElementById('a').focus(); 1");
    assert.deepEqual(await restore(page), AS_LOADED);
    assert.equal(await page.evaluate("document.activeElement.id"), "b");
  });
});

test("a second install compares with the page as it is then", OPTIONS, async () => {
  const answer = await onWatchedPage(async (page) => {
    await page.evaluate("document.body.setAttribute('data-changed', ''); 1");
    await page.evaluate(PAGE_WATCH_INSTALL_EXPRESSION);
    return restore(page);
  });
  assert.deepEqual(answer, AS_LOADED);
});

test("no watch, and an answer that cannot be read, are never 'as loaded'", OPTIONS, async () => {
  const answer = await onWatchedPage(async (page) => { await page.evaluate("delete window.__a11yPageWatch"); return restore(page); });
  assert.deepEqual(answer, { asLoaded: false, changed: ["no-watch"] });
  for (const value of [null, undefined, {}, { asLoaded: true }, { changed: [] }]) {
    assert.deepEqual(readPageSinceLoad(value), { asLoaded: false, changed: ["unreadable"] });
  }
  assert.equal(readPageSinceLoad({ asLoaded: true, changed: ["dom"] }).asLoaded, false);
});
