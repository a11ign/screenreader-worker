// FROZEN-PAGE MODE AGAINST A REAL CHROMIUM (A11-697): two runs of one frozen page through the guard and the
// preparation give the same page, the same blocked list, and the lazy section loaded in both.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, exactly as `auth-flow-cdp.test.ts` does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard, resolverRuleSwitch } from "./frozen-page.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "frozen-page");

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
  const profile = mkdtempSync(join(tmpdir(), "frozen-page-cdp-"));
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

/** The fixture directory, served over HTTP; counts what the server saw so a leak to it is visible too. */
async function frozenCopy() {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    seen.push(path);
    const file = path === "/" ? "index.html" : path.slice(1);
    if (!/^[a-z.]+$/.test(file) || !existsSync(join(FIXTURES, file))) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": file.endsWith(".json") ? "application/json" : "text/html" });
    res.end(readFileSync(join(FIXTURES, file)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    seen,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/** One capture's worth of the guard: launch, guard, navigate, prepare, read the page, close. */
async function runOnce(url: string) {
  const host = new URL(url).hostname;
  const browser = await launch(host);
  const marks: { event: string; detail?: Record<string, unknown> }[] = [];
  try {
    const guard = await openFrozenGuard({ port: browser.port, host, clock: DEFAULT_FROZEN_CLOCK, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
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
    await call("Page.navigate", { url });
    await loadFired;
    await guard.prepare();
    const text = (await call("Runtime.evaluate", { expression: "document.body.innerText", returnByValue: true })).result?.result?.value as string;
    const later = (await call("Runtime.evaluate", { expression: "Date.now()", returnByValue: true })).result?.result?.value as number;
    socket.close();
    await guard.close();
    return { text, later, marks };
  } finally {
    await browser.stop();
  }
}

test("two captures of one frozen page agree: same page text, same blocked list, lazy content loaded", { skip: SKIP, timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  try {
    const first = await runOnce(copy.url);
    const second = await runOnce(copy.url);
    assert.equal(first.text, second.text, "clock, randomness and lazy content must read the same on both captures");
    assert.match(first.text, /lazy content loaded/, "the scroll pass must bring the lazy section in");
    assert.match(first.text, /now=1796083200000 iso=2026-12-01T00:00:00.000Z/, "Date reads the frozen instant while the page loads");
    const blockedOf = (run: typeof first) => (run.marks.find((m) => m.event === "frozenPageBlocked")!.detail as { count: number; requests: unknown[] });
    assert.deepEqual(blockedOf(first), blockedOf(second));
    const byPath = (list: { path: string }[]) => [...list].sort((a, b) => a.path.localeCompare(b.path));
    assert.deepEqual(byPath(blockedOf(first).requests as { path: string }[]), [
      { origin: "http://10.255.255.1:81", path: "/beacon", type: "XHR" },
      { origin: "http://outside.example.invalid", path: "/tracker.gif", type: "Image" },
    ], "both outside requests (a host name and an IP literal) are blocked and listed, without their query strings");
    assert.equal(blockedOf(first).count, 2);
    assert.ok(first.later > 1796083200000, "after load the clock runs on: timers and debounces still see time pass");
    } finally {
    await copy.close();
  }
});
