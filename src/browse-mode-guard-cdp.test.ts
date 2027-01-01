// THE GUARD AGAINST A REAL CHROMIUM (A11-702): the focus read sees the page's focused search field, the blur
// takes focus out of it, a trusted key typed outside a typing window is logged, and inside one it is not.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
// `A11Y_LIVE_PAGE=<url>` adds a case that loads that page (18150's copy), runs the focus read and blur, and checks
// its search field is still empty.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FOCUS_DESCRIPTOR_EXPRESSION, focusTypesIntoPage, startInputWatch, unexpectedInput } from "./browse-mode-guard.ts";
import { FOCUS_RESTORE_EXPRESSION } from "./browser-session.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "browse-mode-guard", "focused-search.html");

async function chromiumPath(): Promise<string | null> {
  const named = process.env.A11Y_TEST_CHROMIUM;
  if (named) return existsSync(named) ? named : null;
  const cache = join(process.env.HOME ?? "", ".cache", "ms-playwright");
  const shells = existsSync(cache)
    ? readdirSync(cache).filter((dir) => dir.startsWith("chromium_headless_shell-"))
      .map((dir) => join(cache, dir, "chrome-headless-shell-linux64", "chrome-headless-shell"))
    : [];
  const shell = shells.find((path) => existsSync(path));
  if (shell) return shell;
  try {
    const { chromium } = await import("playwright");
    const path = chromium.executablePath();
    return existsSync(path) ? path : null;
  } catch (error) {
    void error;
    return null;
  }
}

async function freePort(): Promise<number> {
  const probe = createTcpServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

const PAGE_LOAD_MS = 20_000;
const INPUT_REPORT_MS = 10_000;

/** Poll until `check` holds. The deadline error names the wait, so a red run on a loaded host says what was late. */
async function until(what: string, ms: number, check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`gave up after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A report arrives after the key was sent, and is stamped with the typing window open when it ARRIVES. */
const logged = (watch: Awaited<ReturnType<typeof startInputWatch>>, data: string) =>
  until(`the input report for ${JSON.stringify(data)}`, INPUT_REPORT_MS, () => watch.entries().some((e) => e.data === data));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- CDP replies are untyped JSON
type Any = any;
type Page = { evaluate: (expression: string) => Promise<Any>; watch: () => ReturnType<typeof startInputWatch>; navigate: (url: string) => Promise<void>; insertText: (text: string) => Promise<void>; pressKey: (key: string) => Promise<void>; stop: () => Promise<void> };

/**
 * Wait for the document's load event to END (at `href`, after a navigation). A target is listed, and a navigation
 * answered, before the document is parsed. A read that fails while one document replaces another means "not yet";
 * the last failure is reported if the wait gives up.
 */
async function loaded(evaluate: Page["evaluate"], href?: string): Promise<void> {
  const hasLoaded = `location.protocol.startsWith("http") && performance.getEntriesByType("navigation")[0]?.loadEventEnd > 0`;
  const expression = href ? `location.href === ${JSON.stringify(href)} && ${hasLoaded}` : hasLoaded;
  let failure = "";
  try {
    await until(`${href ?? "the page"} to load`, PAGE_LOAD_MS, () => evaluate(expression).catch((error: Error) => { failure = ` (last failed read: ${error.message})`; return false; }));
  } catch (error) {
    throw new Error(`${(error as Error).message}${failure}`, { cause: error });
  }
}

/** `onAttached` runs once the page target is connected, before the wait for its load. */
async function open(url: string, onAttached = () => {}): Promise<Page> {
  const chromium = (await chromiumPath())!;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "browse-mode-guard-cdp-"));
  const child: ChildProcess = spawn(chromium, [
    ...(chromium.endsWith("chrome-headless-shell") ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url,
  ], { stdio: "ignore" });
  const deadline = Date.now() + 20_000;
  let target: { webSocketDebuggerUrl: string } | undefined;
  while (!target && Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
      target = list.find((t) => t.type === "page" && t.url.startsWith("http"));
    } catch (error) { void error; }
    if (!target) await new Promise((r) => setTimeout(r, 200));
  }
  if (!target) { child.kill(); throw new Error("Chromium did not open a page target"); }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { socket.addEventListener("open", () => resolve()); socket.addEventListener("error", () => reject(new Error("socket"))); });
  let id = 0;
  const send = (method: string, params: object) => new Promise<Any>((resolve, reject) => {
    const mine = ++id;
    const on = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== mine) return;
      socket.removeEventListener("message", on);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    };
    socket.addEventListener("message", on);
    socket.send(JSON.stringify({ id: mine, method, params }));
  });
  await send("Page.enable", {});
  const handlers: Array<(method: string, params: Any) => void> = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id === undefined && message.method) for (const handler of handlers) handler(message.method, message.params);
  });
  const evaluate = async (expression: string): Promise<Any> => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true });
    const thrown = reply.exceptionDetails;
    if (thrown) throw new Error(`the page threw: ${thrown.exception?.description ?? thrown.text}`);
    return reply.result.value;
  };
  const stop = async () => { try { socket.close(); } catch (error) { void error; } child.kill(); await new Promise((r) => setTimeout(r, 300)); rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); };
  onAttached();
  try { await loaded(evaluate); } catch (error) { await stop(); throw error; }
  return {
    watch: () => startInputWatch({ send, onEvent: (handler) => { handlers.push(handler); } }),
    navigate: async (to) => {
      await send("Page.navigate", { url: to });
      await loaded(evaluate, to);
    },
    evaluate,
    insertText: async (text) => { await send("Input.insertText", { text }); },
    // A real key press: it goes to the FOCUSED element only (insertText inserts at the last editing selection even after a blur).
    pressKey: async (key) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, ...(key.length === 1 ? { text: key } : {}) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key });
    },
    stop,
  };
}

const chromium = await chromiumPath();
const skip = chromium ? false : "no Chromium installed (set A11Y_TEST_CHROMIUM or install Playwright's)";

/** `held` sends the page only up to its search field, and the rest once that promise settles: a load still under way. */
async function served<T>(work: (url: string) => Promise<T>, held?: Promise<void>): Promise<T> {
  const server = createServer((_req, res) => {
    const html = readFileSync(FIXTURE, "utf8");
    res.setHeader("content-type", "text/html");
    if (!held) { res.end(html); return; }
    const cut = html.indexOf('<input id="q"');
    res.write(html.slice(0, cut));
    void held.then(() => res.end(html.slice(cut)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { return await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`); }
  finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}

test.skipIf(Boolean(skip))("a page is open only once it has loaded: a slow one already has its autofocused field", { timeout: 60_000 }, async () => {
  // The rest of the page is released only AFTER the connection, so a slow browser start cannot let it load first.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await served(async (url) => {
    const page = await open(url, () => setTimeout(release, 1500));
    try {
      assert.equal(focusTypesIntoPage(await page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION)), "types");
    } finally { await page.stop(); }
  }, held);
});

test.skipIf(Boolean(skip))("a script that throws in the page fails the read instead of passing as done", { timeout: 60_000 }, async () => {
  await served(async (url) => {
    const page = await open(url);
    try {
      await assert.rejects(page.evaluate("document.getElementById('missing').focus()"), /the page threw: TypeError/);
    } finally { await page.stop(); }
  });
});

test.skipIf(Boolean(skip))("the focus read sees the focused search field as typing, and after the blur it does not", { timeout: 60_000 }, async () => {
  await served(async (url) => {
    const page = await open(url);
    try {
      await page.evaluate("document.getElementById('q').focus()");
      assert.equal(focusTypesIntoPage(await page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION)), "types");
      await page.evaluate(FOCUS_RESTORE_EXPRESSION);
      assert.equal(focusTypesIntoPage(await page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION)), "clear");
    } finally { await page.stop(); }
  });
});

test.skipIf(Boolean(skip))("a trusted key outside a typing window is logged and fails the capture; inside one it is not", { timeout: 60_000 }, async () => {
  await served(async (url) => {
    const page = await open(url);
    try {
      const watch = await page.watch();
      await page.evaluate("document.getElementById('q').focus()");
      watch.setWindow("formFill");
      await page.insertText("x");
      await logged(watch, "x");
      watch.setWindow(null);
      await page.evaluate("document.getElementById('q').dispatchEvent(new Event('input', { bubbles: true }))");
      await page.pressKey("Escape"); // clears a search field with a trusted deleteContent input
      await until("Escape to clear the field", INPUT_REPORT_MS, async () => (await page.evaluate("document.getElementById('q').value")) === "");
      assert.deepEqual(unexpectedInput(watch.entries()), [], "typed on purpose, the page's own untrusted events, and Escape are not the capture typing");
      await page.insertText("H");
      await logged(watch, "H");
      const entries = unexpectedInput(watch.entries());
      assert.equal(entries.length, 1);
      assert.equal(entries[0].data, "H");
      assert.match(entries[0].field, /input\[search\] Search/);
    } finally { await page.stop(); }
  });
});

test.skipIf(Boolean(skip))("the watch survives a navigation: typing after it is still caught, and a typing window still allows", { timeout: 60_000 }, async () => {
  await served(async (url) => {
    const page = await open(url);
    try {
      const watch = await page.watch();
      await page.insertText("A"); // before the navigation: must not be forgotten by it
      await logged(watch, "A"); // reported before the document it was typed into is replaced
      await page.navigate(`${url}?second`);
      await page.evaluate("document.getElementById('q').focus()");
      watch.setWindow("formFill");
      await page.insertText("B");
      await logged(watch, "B");
      watch.setWindow(null);
      await page.insertText("C");
      await logged(watch, "C");
      assert.deepEqual(unexpectedInput(watch.entries()).map((e) => e.data), ["A", "C"], "A (before) and C (after) are caught; B was on purpose");
    } finally { await page.stop(); }
  });
});

test.skipIf(Boolean(skip))("a key pressed while the field is focused is typed into it (the base behaviour); after the blur the same key is not", { timeout: 60_000 }, async () => {
  await served(async (url) => {
    const page = await open(url);
    try {
      await page.evaluate("document.getElementById('q').focus()");
      await page.pressKey("H");
      assert.equal(await page.evaluate("document.getElementById('q').value"), "H", "base: the key is typed and the page filters");
      assert.equal(await page.evaluate("document.querySelectorAll('#list li:not([hidden])').length"), 2);
      await page.evaluate("document.getElementById('q').value = ''; document.getElementById('q').dispatchEvent(new Event('input'))");
      await page.evaluate(FOCUS_RESTORE_EXPRESSION);
      await page.pressKey("H"); // goes nowhere: focus is not in the field
      assert.equal(await page.evaluate("document.getElementById('q').value"), "");
      assert.equal(await page.evaluate("document.querySelectorAll('#list li:not([hidden])').length"), 3);
    } finally { await page.stop(); }
  });
});

test.skipIf(Boolean(skip || (process.env.A11Y_LIVE_PAGE ? false : "A11Y_LIVE_PAGE not set")))("LIVE: the real page's search field stays empty through the focus read and the blur", { timeout: 60_000 }, async () => {
  const page = await open(process.env.A11Y_LIVE_PAGE!);
  try {
    await new Promise((r) => setTimeout(r, 3000));
    const before = await page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION);
    // The check must be able to fail: the page focuses its search field on load, so focus types into the page BEFORE the blur.
    assert.equal(focusTypesIntoPage(before), "types", `expected focus in the search field on load, read ${JSON.stringify(before)}`);
    const watch = await page.watch();
    await page.evaluate(FOCUS_RESTORE_EXPRESSION);
    const after = await page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION);
    assert.equal(focusTypesIntoPage(after), "clear");
    await page.pressKey("H"); // what the sweep's key would have done on the base
    assert.equal(await page.evaluate("document.querySelector('input[type=search], input[type=text], input:not([type])')?.value ?? ''"), "");
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(unexpectedInput(watch.entries()), []);
  } finally { await page.stop(); }
});

test.skipIf(Boolean(skip))("the focus read names the element: the same one again, another, a reload, a shadow root and a frame (A11-981)", { timeout: 60_000 }, async () => {
  await served(async (url) => {
    const page = await open(url);
    const identity = async (focus: string) => {
      await page.evaluate(focus);
      return (await page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION)).identity as string | null;
    };
    const q = "document.getElementById('q').focus()";
    try {
      assert.equal(await identity("document.activeElement?.blur()"), null, "only the body has the focus");
      const first = await identity(q);
      assert.equal(typeof first, "string");
      assert.equal(await identity(q), first, "the same field, read twice");
      assert.equal(await identity(`document.activeElement.blur(); ${q}`), first, "the same field, focused again");
      const other = await identity("document.body.append(Object.assign(document.createElement('input'), { id: 'other' })); document.getElementById('other').focus()");
      assert.equal(typeof other, "string");
      assert.notEqual(other, first);
      const shadowed = await identity(`const host = document.createElement('div'); document.body.append(host);
        host.attachShadow({ mode: 'open' }).innerHTML = '<input><input>'; host.shadowRoot.querySelector('input').focus()`);
      assert.equal(typeof shadowed, "string");
      assert.notEqual(shadowed, await identity("document.querySelector('div:last-of-type').shadowRoot.querySelectorAll('input')[1].focus()"), "two fields in one shadow root");
      await page.evaluate(`const frame = document.createElement('iframe'); document.body.append(frame);
        frame.contentDocument.body.innerHTML = '<input>';`);
      const framed = await identity("document.querySelector('iframe').contentDocument.querySelector('input').focus()");
      assert.equal(typeof framed, "string");
      assert.ok(![first, other, shadowed].includes(framed));
      const moved = await identity(`document.body.append(document.getElementById('q')); ${q}`);
      assert.notEqual(moved, first, "the same element, moved to another place in the document");
      await page.navigate(`${url}?again`);
      const reloaded = await identity(q);
      assert.equal(typeof reloaded, "string");
      assert.notEqual(reloaded, first, "a new document's field, though its counter starts again");
    } finally { await page.stop(); }
  });
});

test.skipIf(Boolean(skip))("the focus read counts focus events and names the element wherever it moves (A11-1080)", { timeout: 60_000 }, async () => {
  await served(async (url) => {
    const page = await open(url);
    const read = async (act: string) => {
      await page.evaluate(act);
      return page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION);
    };
    try {
      await page.evaluate("document.body.append(Object.assign(document.createElement('button'), { id: 'b' }))");
      const start = await read("document.activeElement?.blur()");
      assert.deepEqual([start.element, start.focusEvents, start.focusedAt], [null, 0, null]);
      const before = Date.now();
      const focused = await read("document.getElementById('b').focus()");
      assert.equal(focused.focusEvents, 1);
      assert.equal(typeof focused.element, "string");
      // The page's clock and ours are one machine's; a millisecond of rounding either way.
      assert.ok(focused.focusedAt >= before - 2 && focused.focusedAt <= Date.now() + 2, `${focused.focusedAt} against ${before}`);
      const inserted = await read("document.body.prepend(document.createElement('p'))");
      assert.equal(inserted.element, focused.element);
      assert.notEqual(inserted.identity, focused.identity, "the place changed, the element did not");
      assert.equal(inserted.focusEvents, 1);
      const left = await read("document.getElementById('b').blur(); document.getElementById('b').focus(); document.getElementById('b').blur()");
      assert.deepEqual([left.element, left.focusEvents], [null, 2], "focused and left again between two reads");
      await page.evaluate(`const frame = document.createElement('iframe'); document.body.append(frame);
        frame.contentDocument.body.innerHTML = '<button></button>';`);
      const framed = await read("document.querySelector('iframe').contentDocument.querySelector('button').focus()");
      assert.equal(typeof framed.element, "string");
      assert.notEqual(framed.element, focused.element);
    } finally { await page.stop(); }
  });
});
