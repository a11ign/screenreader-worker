// THE WALK'S START AGAINST A REAL CHROMIUM (A11-698): a page that opens a modal sign-up dialog holding Tab is walked from
// inside it, twice from an empty profile; a page with no modal dialog is walked from the document start as before.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, exactly as `auth-flow-cdp.test.ts` does.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard, resolverRuleSwitch } from "./frozen-page.ts";
import { FOCUS_RESET_EXPRESSION } from "./browser-session.ts";
import { DIALOG_AT_START_EXPRESSION, WALK_BEGAN_INSIDE_EXPRESSION } from "./dialog-at-start.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "dialog-at-start");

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
    void error; // no playwright in this tree: the same "no browser" answer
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

/** Launch Chromium on about:blank with the resolver rule, as the worker does, and wait for its debugging port. */
async function launch(frozenHost: string): Promise<{ port: number; stop: () => Promise<void> }> {
  const chromium = (await chromiumPath())!;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "dialog-at-start-cdp-"));
  const child: ChildProcess = spawn(chromium, [
    ...(chromium.endsWith("chrome-headless-shell") ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    resolverRuleSwitch(frozenHost), "about:blank",
  ], { stdio: "ignore" });
  let died: string | null = null;
  child.once("exit", (code) => { died = `exited with code ${code}`; });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (died) throw new Error(`Chromium ${died} before opening its debugging port`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch (error) { void error; }
    if (Date.now() > deadline) throw new Error("Chromium did not open its debugging port");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    port,
    stop: async () => {
      const exited = new Promise<void>((resolve) => { if (child.exitCode !== null) resolve(); else child.once("exit", () => resolve()); });
      child.kill("SIGKILL");
      await exited;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

const CHROMIUM = await chromiumPath();
const PROBLEM = CHROMIUM ? await launch("127.0.0.1").then(async (b) => { await b.stop(); return null; }, (e: Error) => e.message) : null;
const SKIP = !CHROMIUM
  ? "no Chromium is installed here (run `npx playwright install chromium`); the walk's start was NOT exercised"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); the walk's start was NOT exercised` : undefined;

/** The fixture directory over HTTP, and the cookie a page sets is NOT sent back: each run starts from an empty profile. */
async function fixtureServer() {
  const server: Server = createServer((req, res) => {
    const file = (req.url ?? "/").split("?")[0].slice(1);
    if (!/^[a-z]+\.html$/.test(file) || !existsSync(join(FIXTURES, file))) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(readFileSync(join(FIXTURES, file)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/** One capture's start: fresh browser, frozen preparation, the reset the walk runs, one Tab, and what each read says. */
async function walkStart(url: string) {
  const host = new URL(url).hostname;
  const browser = await launch(host);
  try {
    const guard = await openFrozenGuard({ port: browser.port, host, clock: DEFAULT_FROZEN_CLOCK, diag: { mark: () => undefined } });
    const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let id = 0;
    const waiters = new Map<number, (value: { result?: { result?: { value?: unknown } } }) => void>();
    let loaded: () => void = () => undefined;
    const loadFired = new Promise<void>((resolve) => { loaded = resolve; });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === "Page.loadEventFired") loaded();
      if (message.id !== undefined) waiters.get(message.id)?.({ result: message.result });
    });
    const call = (method: string, params: object = {}) => new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
      id += 1; waiters.set(id, resolve); socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression: string) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;
    await call("Page.enable");
    await call("Page.navigate", { url });
    await loadFired;
    await guard.prepare();
    await new Promise((resolve) => setTimeout(resolve, 600)); // past the page's own timer
    const dialogAtStart = await evaluate(DIALOG_AT_START_EXPRESSION);
    const reset = await evaluate(FOCUS_RESET_EXPRESSION) as { scope: string };
    const tab = (type: string) => call("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await tab("rawKeyDown"); await tab("keyUp");
    const firstTab = await evaluate("document.activeElement && document.activeElement.id");
    const walkBeganInside = await evaluate(WALK_BEGAN_INSIDE_EXPRESSION);
    socket.close();
    await guard.close();
    return { dialogAtStart, scope: reset.scope, firstTab, walkBeganInside };
  } finally {
    await browser.stop();
  }
}

test.skipIf(Boolean(SKIP))("an aria-modal sign-up dialog with a script trap: open, and the walk still starts at the document (the skip link), on both runs (A11-724)", { timeout: 120_000 }, async () => {
  const site = await fixtureServer();
  try {
    for (const run of [1, 2]) {
      const start = await walkStart(`${site.base}shop.html`);
      assert.deepEqual(start.dialogAtStart, { open: true, name: "Sign up" }, `run ${run}`);
      assert.equal(start.scope, "document", `run ${run}`);
      assert.equal(start.firstTab, "skip", `run ${run}: the walk begins at the document's first control, not the dialog's`);
      assert.equal(start.walkBeganInside, false, `run ${run}`);
    }
  } finally { await site.close(); }
});

test.skipIf(Boolean(SKIP))("a native showModal() dialog: open, the reset is at the document and the browser itself keeps Tab inside (the page is inert)", { timeout: 120_000 }, async () => {
  const site = await fixtureServer();
  try {
    const start = await walkStart(`${site.base}native.html`);
    assert.deepEqual(start.dialogAtStart, { open: true, name: "Sign up" });
    assert.equal(start.scope, "document");
    assert.ok(["email", "close"].includes(String(start.firstTab)), `the page behind a native modal is inert, so Tab can only land in the dialog (landed on ${start.firstTab})`);
    assert.equal(start.walkBeganInside, true);
  } finally { await site.close(); }
});

test.skipIf(Boolean(SKIP))("a page with no modal dialog: the reset stays on the document and the first Tab is the skip link", { timeout: 120_000 }, async () => {
  const site = await fixtureServer();
  try {
    const start = await walkStart(`${site.base}none.html`);
    assert.deepEqual(start.dialogAtStart, { open: false, name: null });
    assert.equal(start.scope, "document");
    assert.equal(start.firstTab, "skip");
    assert.equal(start.walkBeganInside, null);
  } finally { await site.close(); }
});
