// FROZEN TIME AGAINST A REAL CHROMIUM (A11-701): after the preparation the page's clock stands still and moves only by
// a grant; input still works while it is paused, and the accessibility tree the RENDERER answers (`Accessibility.getFullAXTree`) too. That is not the browser-side tree NVDA reads, which is only updated at a frame: see `frozen-frames.ts` (A11-707); two whole runs read the same.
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
import { holdTimeBetweenActions, withTimeRunning } from "./frozen-time.ts";
import { startFramePump } from "./frozen-frames.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "frozen-time");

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
  const profile = mkdtempSync(join(tmpdir(), "frozen-time-cdp-"));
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


type Page = { call: (method: string, params?: object) => Promise<any>; value: (expression: string) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Launch, guard, navigate, prepare: hands `body` a page whose time is paused. */
async function withPausedPage<T>(url: string, body: (page: Page, guard: Awaited<ReturnType<typeof openFrozenGuard>>, marks: { event: string; detail?: Record<string, unknown> }[]) => Promise<T>): Promise<T> {
  const host = new URL(url).hostname;
  const browser = await launch(host);
  const marks: { event: string; detail?: Record<string, unknown> }[] = [];
  try {
    const guard = await openFrozenGuard({ port: browser.port, host, clock: DEFAULT_FROZEN_CLOCK, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let id = 0;
    const waiters = new Map<number, (value: any) => void>(); // eslint-disable-line @typescript-eslint/no-explicit-any
    let loaded: () => void = () => undefined;
    const loadFired = new Promise<void>((resolve) => { loaded = resolve; });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === "Page.loadEventFired") loaded();
      if (message.id !== undefined) waiters.get(message.id)?.(message);
    });
    const call = (method: string, params: object = {}) => new Promise<any>((resolve) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      id += 1; waiters.set(id, resolve); socket.send(JSON.stringify({ id, method, params }));
    });
    const value = async (expression: string) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;
    await call("Page.enable");
    await call("Page.navigate", { url });
    await loadFired;
    await guard.prepare();
    try { return await body({ call, value }, guard, marks); } finally { socket.close(); await guard.close(); }
  } finally {
    await browser.stop();
  }
}

const SNAPSHOT = `JSON.stringify({ carousel: document.getElementById("carousel").textContent, raf: document.getElementById("raf").textContent, products: [...document.querySelectorAll("#products li")].map((li) => li.textContent), now: performance.now() })`;
const snapshot = async (page: Page) => JSON.parse(await page.value(SNAPSHOT)) as { carousel: string; raf: string; products: string[]; now: number };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("after the preparation time is paused and randomness is seeded, and the mark says so", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await frozenCopy();
  try {
    await withPausedPage(copy.url, async (_page, guard, marks) => {
      const mark = marks.find((m) => m.event === "frozenPage")!.detail!;
      assert.equal(mark.timePaused, true);
      assert.equal(mark.timePauseError, null);
      assert.equal(mark.randomSeeded, true);
      assert.equal(mark.animationRate, 0);
      assert.equal(mark.timePausedEarly, true, "time was held from the page's commit");
      const settle = mark.settle as { grantedMs: number; quietMs: number; settled: boolean };
      assert.ok(settle.grantedMs >= 500 && settle.grantedMs <= 10_000, "the settle used a bounded, recorded amount of virtual time");
      assert.equal(mark.loadBudgetExpired, true, "the load budget was used up, so the pause point is a fixed virtual time");
    });
  } finally { await copy.close(); }
});

test("a paused page does not move: carousel, rAF counter and performance.now read the same after 2 s of wall time", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await frozenCopy();
  try {
    await withPausedPage(copy.url, async (page) => {
      const before = await snapshot(page);
      await sleep(2_000);
      assert.deepEqual(await snapshot(page), before);
    });
  } finally { await copy.close(); }
});

test("input and the accessibility tree still work while paused; a grant runs what the handler deferred", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await frozenCopy();
  try {
    await withPausedPage(copy.url, async (page, guard) => {
      const box = await page.value(`(() => { const r = document.getElementById("reveal").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await page.call("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
      assert.equal(await page.value(`document.getElementById("revealed").textContent`), "clicked", "the synchronous handler ran under pause");
      await page.call("Accessibility.enable");
      const tree = await page.call("Accessibility.getFullAXTree");
      assert.ok(JSON.stringify(tree.result.nodes).includes('"clicked"'), "the accessibility tree shows the change under pause");
      assert.equal(await guard.grant(250), true);
      assert.equal(await page.value(`document.getElementById("revealed").textContent`), "clicked and settled", "setTimeout(0) ran in the grant");
    });
  } finally { await copy.close(); }
});

test("1,000 virtual ms in four grants advance a 300 ms carousel by exactly 3 slides", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await frozenCopy();
  try {
    await withPausedPage(copy.url, async (page, guard) => {
      const slideOf = (text: string) => Number(/Slide (\d+) of 7/.exec(text)![1]);
      const start = slideOf((await snapshot(page)).carousel);
      const before = { ...guard.timeStats() };
      for (let i = 0; i < 4; i++) assert.equal(await guard.grant(250), true);
      const end = slideOf((await snapshot(page)).carousel);
      assert.equal((end - start + 7) % 7, 3);
      const after = guard.timeStats();
      assert.deepEqual({ grants: after.grants - before.grants, grantedMs: after.grantedMs - before.grantedMs, timeouts: after.grantTimeouts }, { grants: 4, grantedMs: 1000, timeouts: 0 });
    });
  } finally { await copy.close(); }
});

test("an awaited evaluate that waits on setTimeout(50) resolves through withTimeRunning, not by timeout", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await frozenCopy();
  try {
    await withPausedPage(copy.url, async (page, guard) => {
      const release = holdTimeBetweenActions({}, guard.grant, guard.timeStats());
      try {
        const answer = await withTimeRunning(() => page.call("Runtime.evaluate", { expression: "window.waitFor50()", awaitPromise: true, returnByValue: true }));
        assert.equal(answer.result.result.value, "done");
        assert.equal(guard.timeStats().awaitedEvaluates, 1);
        assert.equal(guard.timeStats().grantTimeouts, 0);
      } finally { release(); }
    });
  } finally { await copy.close(); }
});

test("a navigation after the preparation still loads, and the new document's clock is held again", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await frozenCopy();
  try {
    await withPausedPage(copy.url, async (page, guard) => {
      await page.call("Page.navigate", { url: `${copy.url}?second` });
      const deadline = Date.now() + 15_000;
      let state = "";
      while (Date.now() < deadline && state !== "complete") { await sleep(100); state = String(await page.value("document.readyState")); }
      assert.equal(state, "complete", "the second document loaded under the held clock");
      await sleep(1_500);
      const first = await snapshot(page);
      await sleep(1_000);
      assert.deepEqual(await snapshot(page), first, "the second document's clock is held too");
      await guard.close();
      assert.equal(guard.timeStats().grantTimeouts, 0);
    });
  } finally { await copy.close(); }
});

test("two whole runs of the same sequence give identical snapshots", { skip: SKIP, timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  try {
    const run = () => withPausedPage(copy.url, async (page, guard) => {
      await sleep(Math.random() * 500); // the wall time between actions differs; the page's clock must not
      for (let i = 0; i < 6; i++) await guard.grant(250);
      return snapshot(page);
    });
    const first = await run();
    const second = await run();
    const { now: firstNow, ...firstRest } = first;
    const { now: secondNow, ...secondRest } = second;
    assert.deepEqual(firstRest, secondRest, "carousel slide, rAF count and product list are the same on both runs");
    assert.ok(Math.abs(firstNow - secondNow) < 100, `performance.now agrees to within the scheduler's jitter (${firstNow} vs ${secondNow})`);
  } finally { await copy.close(); }
});

test("the frame pump renders frames and moves no page time (A11-707)", { skip: SKIP }, async () => {
  const copy = await frozenCopy();
  try {
    await withPausedPage(copy.url, async (page) => {
      const before = await snapshot(page);
      const nowBefore = await page.value("Date.now()");
      const pump = startFramePump({ send: async (method, params) => (await page.call(method, params)).result });
      await sleep(1_000);
      const stats = await pump.stop();
      assert.ok(stats.frames >= 3, `frames rendered: ${stats.frames}, errors: ${stats.frameErrors}`);
      assert.deepEqual(await snapshot(page), before);
      assert.equal(await page.value("Date.now()"), nowBefore);
    });
  } finally {
    await copy.close();
  }
});
