// AN INFINITE FEED THROUGH THE FROZEN GUARD AGAINST A REAL CHROMIUM (A11-782): the guard's preparation is a scroll pass, and a feed grows under it.
// The walk's reload must prepare the page the way the load did, or the walk starts from a shorter feed than the one the capture read.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does. The feed is made up.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard, resolverRuleSwitch } from "./frozen-page.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "frozen-page-feed");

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
  const profile = mkdtempSync(join(tmpdir(), "frozen-page-feed-"));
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
  ? "no Chromium is installed here (run `npx playwright install chromium`); frozen-page mode was NOT exercised"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); frozen-page mode was NOT exercised` : undefined;

/** The fixture directory, served over HTTP. */
async function frozenCopy() {
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const file = path === "/" ? "index.html" : path.slice(1);
    if (!/^[a-z.-]+$/.test(file) || !existsSync(join(FIXTURES, file))) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": file.endsWith(".json") ? "application/json" : file.endsWith(".js") ? "text/javascript" : "text/html" });
    res.end(readFileSync(join(FIXTURES, file)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/** A page target on a guarded Chromium, with the calls the test needs. */
async function session(url: string) {
  const host = new URL(url).hostname;
  const browser = await launch(host);
  const guard = await openFrozenGuard({ port: browser.port, host, clock: DEFAULT_FROZEN_CLOCK, diag: { mark: () => undefined } });
  const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  let id = 0;
  const waiters = new Map<number, (value: { result?: { result?: { value?: unknown } } }) => void>();
  let loaded: () => void = () => undefined;
  let loadFired = new Promise<void>((resolve) => { loaded = resolve; });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Page.loadEventFired") loaded();
    if (message.id !== undefined) waiters.get(message.id)?.({ result: message.result });
  });
  const call = (method: string, params: object = {}) => new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
    id += 1; waiters.set(id, resolve); socket.send(JSON.stringify({ id, method, params }));
  });
  await call("Page.enable");
  const load = async (to: string) => {
    loadFired = new Promise<void>((resolve) => { loaded = resolve; });
    await call("Page.navigate", { url: to });
    await loadFired;
  };
  const items = async () => (await call("Runtime.evaluate", { expression: "document.querySelectorAll('article a').length", returnByValue: true })).result?.result?.value as number;
  const scrollToBottom = async () => {
    await call("Runtime.evaluate", { expression: "window.scrollTo(0, document.documentElement.scrollHeight)" });
    await new Promise((resolve) => setTimeout(resolve, 300));
  };
  return {
    load, items, scrollToBottom, prepare: () => guard.prepare(),
    stop: async () => { socket.close(); await guard.close(); await browser.stop(); },
  };
}

test.skipIf(Boolean(SKIP))("a feed grows 10 -> 20 under the guard's preparation, again under a scroll, and a reload without preparing loses the 10", { timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  const page = await session(copy.url);
  try {
    await page.load(copy.url);
    assert.equal(await page.items(), 10, "10 results when the page loads");
    await page.prepare();
    const prepared = await page.items();
    assert.equal(prepared, 20, "20 results after the load's preparation");
    await page.scrollToBottom();
    assert.ok(await page.items() > prepared, "a scroll to the bottom grows the feed again");
    await page.load(copy.url);
    assert.equal(await page.items(), 10, "10 results after a bare reload: the walk would start here");
    await page.prepare();
    assert.equal(await page.items(), 20, "20 results after a reload and the same preparation: the walk starts where the load left the page");
  } finally {
    await page.stop();
    await copy.close();
  }
});
