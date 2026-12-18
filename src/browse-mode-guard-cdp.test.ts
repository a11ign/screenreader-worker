// THE GUARD AGAINST A REAL CHROMIUM (A11-702): the focus read sees the page's focused search field, the blur
// takes focus out of it, a trusted key typed outside a typing window is logged, and inside one it is not.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
// `A11Y_LIVE_PAGE=<url>` adds a case that loads that page (18150's copy), runs the focus read and blur, and checks
// its search field is still empty.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CLOSE_TYPING_WINDOW_EXPRESSION, FOCUS_DESCRIPTOR_EXPRESSION, INSTALL_INPUT_WATCH_EXPRESSION,
  OPEN_TYPING_WINDOW_EXPRESSION, READ_INPUT_WATCH_EXPRESSION, focusTypesIntoPage, unexpectedInput,
} from "./browse-mode-guard.ts";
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- CDP replies are untyped JSON
type Any = any;
type Page = { evaluate: (expression: string) => Promise<Any>; insertText: (text: string) => Promise<void>; pressKey: (key: string) => Promise<void>; stop: () => Promise<void> };

async function open(url: string): Promise<Page> {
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
  return {
    evaluate: async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value,
    insertText: async (text) => { await send("Input.insertText", { text }); },
    // A real key press: it goes to the FOCUSED element only (insertText inserts at the last editing selection even after a blur).
    pressKey: async (key) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, ...(key.length === 1 ? { text: key } : {}) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key });
    },
    stop: async () => { try { socket.close(); } catch (error) { void error; } child.kill(); rmSync(profile, { recursive: true, force: true }); },
  };
}

const chromium = await chromiumPath();
const skip = chromium ? false : "no Chromium installed (set A11Y_TEST_CHROMIUM or install Playwright's)";

async function served<T>(work: (url: string) => Promise<T>): Promise<T> {
  const server = createServer((_req, res) => { res.setHeader("content-type", "text/html"); res.end(readFileSync(FIXTURE)); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { return await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`); }
  finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}

test("the focus read sees the focused search field as typing, and after the blur it does not", { skip, timeout: 60_000 }, async () => {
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

test("a trusted key outside a typing window is logged and fails the capture; inside one it is not", { skip, timeout: 60_000 }, async () => {
  await served(async (url) => {
    const page = await open(url);
    try {
      const installed = await page.evaluate(INSTALL_INPUT_WATCH_EXPRESSION);
      assert.equal(installed.installed, true);
      await page.evaluate("document.getElementById('q').focus()");
      await page.evaluate(OPEN_TYPING_WINDOW_EXPRESSION("formFill"));
      await page.insertText("x");
      await page.evaluate(CLOSE_TYPING_WINDOW_EXPRESSION);
      assert.deepEqual(unexpectedInput(await page.evaluate(READ_INPUT_WATCH_EXPRESSION)), [], "typed on purpose, inside a window");
      await page.evaluate("document.dispatchEvent(new Event('input')); document.getElementById('q').dispatchEvent(new Event('input', { bubbles: true }))");
      assert.deepEqual(unexpectedInput(await page.evaluate(READ_INPUT_WATCH_EXPRESSION)), [], "the page's own untrusted events are not the capture typing");
      await page.evaluate("document.getElementById('q').value = ''");
      await page.evaluate("document.getElementById('q').focus()");
      await page.pressKey("Escape");
      assert.deepEqual(unexpectedInput(await page.evaluate(READ_INPUT_WATCH_EXPRESSION)), [], "Escape clearing a search field is not typing");
      await page.insertText("H");
      const entries = unexpectedInput(await page.evaluate(READ_INPUT_WATCH_EXPRESSION))!;
      assert.equal(entries.length, 1);
      assert.equal(entries[0].data, "H");
      assert.match(entries[0].field, /input\[search\] Search/);
      assert.equal(await page.evaluate("document.getElementById('q').value"), "H");
    } finally { await page.stop(); }
  });
});

test("a key pressed while the field is focused is typed into it (the base behaviour); after the blur the same key is not", { skip, timeout: 60_000 }, async () => {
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

test("LIVE: the real page's search field stays empty through the focus read and the blur", { skip: skip || (process.env.A11Y_LIVE_PAGE ? false : "A11Y_LIVE_PAGE not set"), timeout: 60_000 }, async () => {
  const page = await open(process.env.A11Y_LIVE_PAGE!);
  try {
    await new Promise((r) => setTimeout(r, 3000));
    const before = await page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION);
    // The check must be able to fail: the page focuses its search field on load, so focus types into the page BEFORE the blur.
    assert.equal(focusTypesIntoPage(before), "types", `expected focus in the search field on load, read ${JSON.stringify(before)}`);
    await page.evaluate(INSTALL_INPUT_WATCH_EXPRESSION);
    await page.evaluate(FOCUS_RESTORE_EXPRESSION);
    const after = await page.evaluate(FOCUS_DESCRIPTOR_EXPRESSION);
    assert.equal(focusTypesIntoPage(after), "clear");
    await page.pressKey("H"); // what the sweep's key would have done on the base
    assert.equal(await page.evaluate("document.querySelector('input[type=search], input[type=text], input:not([type])')?.value ?? ''"), "");
    assert.deepEqual(unexpectedInput(await page.evaluate(READ_INPUT_WATCH_EXPRESSION)), []);
  } finally { await page.stop(); }
});
