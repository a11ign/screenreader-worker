// THE WALK'S FOCUS RESET FROM A MID-PAGE START, AGAINST A REAL CHROMIUM (A11-746): focus is reached by Tab presses, as an
// earlier probe leaves it, then FOCUS_RESET_EXPRESSION runs and ONE Tab is pressed. It must land on the first control.
// A blur-only control expression pins the Chromium behaviour the anchor step exists for (blur leaves the sequential focus
// navigation starting point where it was, so the next Tab goes to the control AFTER the blurred one).
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, exactly as `dialog-at-start-cdp.test.ts` does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolverRuleSwitch } from "./frozen-page.ts";
import { FOCUS_RESET_EXPRESSION } from "./browser-session.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "focus-reset-mid-page");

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
  const profile = mkdtempSync(join(tmpdir(), "focus-reset-mid-page-cdp-"));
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
  ? "no Chromium is installed here (run `npx playwright install chromium`); the reset from a mid-page start was NOT exercised"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); the reset from a mid-page start was NOT exercised` : undefined;

/** The fixture directory over HTTP, and the cookie a page sets is NOT sent back: each run starts from an empty profile. */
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

/** A fresh browser on the five-controls page; `run` gets a CDP evaluate and a Tab press. */
async function onFiveControls<T>(run: (page: { evaluate: (expression: string) => Promise<unknown>; tab: () => Promise<void> }) => Promise<T>): Promise<T> {
  const site = await fixtureServer();
  const browser = await launch("127.0.0.1");
  try {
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
    await call("Page.enable");
    await call("Page.navigate", { url: `${site.base}five-controls.html` });
    await loadFired;
    const key = (type: string) => call("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    try {
      return await run({
        evaluate: async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value,
        tab: async () => { await key("rawKeyDown"); await key("keyUp"); },
      });
    } finally { socket.close(); }
  } finally {
    await browser.stop();
    await site.close();
  }
}

const ACTIVE_ID = "document.activeElement && document.activeElement.id";
const BLUR_ONLY_EXPRESSION = "document.activeElement.blur()";

/** Tab from the untouched page until `target` holds focus, run `reset`, press Tab once, and say what holds focus. */
function firstTabAfterReset(target: string, reset: string) {
  return onFiveControls(async ({ evaluate, tab }) => {
    for (let presses = 0; presses < 6 && await evaluate(ACTIVE_ID) !== target; presses++) await tab();
    assert.equal(await evaluate(ACTIVE_ID), target, "the walk's earlier probe left focus here");
    await evaluate(reset);
    assert.equal(await evaluate("document.activeElement === document.body"), true, "the reset leaves nothing focused");
    await tab();
    return evaluate(ACTIVE_ID);
  });
}

for (const target of ["b", "c", "e"]) {
  test(`focus on control ${target}, reset, one Tab: the first control (Alpha) is reached, not the one after ${target} (A11-746)`, { skip: SKIP, timeout: 120_000 }, async () => {
    assert.equal(await firstTabAfterReset(target, FOCUS_RESET_EXPRESSION), "a");
  });
}

test("a blur-only reset from c: Chromium's next Tab goes to d, which is why FOCUS_RESET_EXPRESSION moves the starting point (A11-746)", { skip: SKIP, timeout: 120_000 }, async () => {
  assert.equal(await firstTabAfterReset("c", BLUR_ONLY_EXPRESSION), "d");
});
