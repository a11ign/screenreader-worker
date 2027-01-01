// THE WALK'S START AGAINST A REAL CHROMIUM (A11-724): a banner that takes focus by itself on a timer, after an earlier reset and before the
// first Tab, is undone by the reset the walk runs immediately before that Tab. Where that reset sits is pinned in tab-probe-start-position.test.ts.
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

const FIXTURES = join(import.meta.dirname, "fixtures", "walk-start");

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
  const profile = mkdtempSync(join(tmpdir(), "walk-start-document-"));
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

/** The fixture directory over HTTP. */
async function fixtureServer() {
  const server: Server = createServer((req, res) => {
    const file = (req.url ?? "/").split("?")[0].slice(1);
    if (!/^[a-z-]+\.html$/.test(file) || !existsSync(join(FIXTURES, file))) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(readFileSync(join(FIXTURES, file)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/** Load the page, let the banner's first timer fire, reset (the early one), let its second timer fire, then the walk's own reset and one Tab. */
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
    await new Promise((resolve) => setTimeout(resolve, 600));
    await evaluate(FOCUS_RESET_EXPRESSION); // the probes' reset, before the banner's second timer
    // The second timer fires later: wait until focus is in the banner again.
    for (let waited = 0; waited < 8000 && (await evaluate("document.activeElement && document.activeElement.id")) !== "accept"; waited += 200) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const heldByBanner = await evaluate("document.activeElement && document.activeElement.id");
    const final = await evaluate(FOCUS_RESET_EXPRESSION) as { heldBefore: string | null; heldAfter: string | null; scope: string };
    const tab = (type: string) => call("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await tab("rawKeyDown"); await tab("keyUp");
    const firstTab = await evaluate("document.activeElement && document.activeElement.id");
    socket.close();
    await guard.close();
    return { heldByBanner, final, firstTab };
  } finally {
    await browser.stop();
  }
}

for (const [name, file] of [["a banner with dialog markup", "self-focusing-banner.html"], ["a banner with no dialog markup (18121 read open: false)", "self-focusing-div.html"]] as const) {
  test.skipIf(Boolean(SKIP))(`${name}: it takes focus after an earlier reset, and the walk's own reset puts the first Tab on the document's first stop (A11-724)`, { timeout: 120_000 }, async () => {
    const site = await fixtureServer();
    try {
      const start = await walkStart(`${site.base}${file}`);
      assert.equal(start.heldByBanner, "accept", "the fixture does what 18121's banner did: it holds focus before the first Tab");
      assert.match(String(start.final.heldBefore), /^button #accept/, "the final reset saw the banner's control");
      assert.equal(start.final.heldAfter, null, "and left the document holding focus");
      assert.equal(start.final.scope, "document");
      assert.equal(start.firstTab, "skip", "the first Tab lands on the document's first tab stop, not inside the banner");
    } finally { await site.close(); }
  });
}
