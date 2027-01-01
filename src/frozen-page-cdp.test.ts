// FROZEN-PAGE MODE AGAINST A REAL CHROMIUM (A11-697): two runs of one frozen page through the guard and the
// preparation give the same page, the same blocked list, and the lazy section loaded in both.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, exactly as `auth-flow-cdp.test.ts` does.
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A11-1086: the 10 s idle bound is waited out on the stand-in clock, at its real value.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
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
    if (!/^[a-z.-]+$/.test(file) || !existsSync(join(FIXTURES, file))) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": file.endsWith(".json") ? "application/json" : file.endsWith(".js") ? "text/javascript" : "text/html" });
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
async function runOnce(url: string, afterPrepare?: (browserPort: number) => Promise<void>) {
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
    const pageUrl = (await call("Runtime.evaluate", { expression: "location.href", returnByValue: true })).result?.result?.value as string;
    await afterPrepare?.(browser.port);
    socket.close();
    await guard.close();
    return { text, later, marks, pageUrl };
  } finally {
    await browser.stop();
  }
}

test.skipIf(Boolean(SKIP))("two captures of one frozen page agree: same page text, same blocked list, lazy content loaded", { timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  try {
    const first = await runOnce(copy.url);
    const second = await runOnce(copy.url);
    assert.equal(first.text, second.text, "clock, randomness and lazy content must read the same on both captures");
    assert.match(first.text, /lazy content loaded/, "the scroll pass must bring the lazy section in");
    assert.match(first.text, /now=1796083200000 iso=2026-12-01T00:00:00.000Z/, "Date reads the frozen instant while the page loads");
    const blockedOf = (run: typeof first) => (run.marks.find((m) => m.event === "frozenPageBlocked")!.detail as { count: number; requests: unknown[] });
    // The navigation list carries its own times and loader ids (A11-943): where each went is what agrees.
    const agreeing = (run: typeof first) => {
      const { navigations, ...rest } = blockedOf(run) as ReturnType<typeof blockedOf> & { navigations: { origin: string; path: string }[] };
      return { ...rest, navigations: navigations.map(({ origin, path }) => ({ origin, path })) };
    };
    assert.deepEqual(agreeing(first), agreeing(second));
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

const blockedMark = (run: { marks: { event: string; detail?: Record<string, unknown> }[] }) => run.marks.find((m) => m.event === "frozenPageBlocked")!.detail as {
  count: number; requests: { origin: string; path: string; type: string }[];
  navigationsBlocked: { origin: string; path: string; frame: string }[]; targets: { attached: number; byType: Record<string, number> };
};

test.skipIf(Boolean(SKIP))("a frame and a worker reaching another host are blocked and counted, and no error page is left in the frame", { timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  try {
    const frameDocuments: string[] = [];
    const run = await runOnce(`${copy.url}cross-origin-frame.html`, async (port) => {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; url: string }[];
      // /json/list names the URL a frame was asked for; the document it holds is read from the frame itself.
      for (const t of targets.filter((x) => x.type === "iframe") as unknown as { webSocketDebuggerUrl: string }[]) {
        const frame = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((resolve) => frame.addEventListener("open", resolve, { once: true }));
        frameDocuments.push(await new Promise<string>((resolve) => {
          frame.addEventListener("message", (event) => resolve(String(JSON.parse(String(event.data)).result?.result?.value)), { once: true });
          frame.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "location.href", returnByValue: true } }));
        }));
        frame.close();
      }
    });
    const mark = blockedMark(run);
    const byPath = (path: string) => mark.requests.filter((r) => r.path === path);
    assert.equal(byPath("/frame.html").length, 1, "the foreign frame's document is blocked and counted");
    assert.equal(byPath("/from-worker.json").length, 1, "the worker's own fetch is blocked and counted, from the worker's session");
    assert.equal(byPath("/added.html").length, 1, "a frame a script adds is blocked and counted too");
    assert.equal(mark.count, 3);
    assert.ok(mark.targets.attached >= 1 && (mark.targets.byType.worker ?? 0) >= 1, `the worker target was attached: ${JSON.stringify(mark.targets)}`);
    assert.deepEqual(frameDocuments.filter((u) => u.startsWith("chrome-error:")), [], "no frame holds Chromium's error page");
  } finally {
    await copy.close();
  }
});

test.skipIf(Boolean(SKIP))("a page that sets top.location to another host stays on the frozen page, and the attempt is recorded", { timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  try {
    const run = await runOnce(`${copy.url}leaves-on-load.html`);
    const mark = blockedMark(run);
    assert.equal(run.pageUrl, `${copy.url}leaves-on-load.html`, "the top window never left the frozen page");
    assert.deepEqual(mark.navigationsBlocked, [{ origin: "http://other-b.test", path: "/away.html", frame: "top" }]);
    assert.equal(mark.count, 1);
    const idle = (run.marks.find((m) => m.event === "frozenPage")!.detail as { idle: { timedOut: boolean } }).idle;
    assert.equal(idle.timedOut, false, "a blocked navigation is not left in flight, so the network goes idle");
  } finally {
    await copy.close();
  }
});

/** `/slow.js` is answered the first time and never again, so a reload has a request open until something ends it. */
async function halfLoading() {
  let served = 0;
  let asked: () => void = () => undefined;
  const stuck = new Promise<void>((resolve) => { asked = resolve; });
  const server: Server = createServer((req, res) => {
    if (req.url === "/slow.js") {
      served += 1;
      if (served > 1) { asked(); return; }
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }); res.end(""); return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(req.url === "/" ? '<p>one</p><script src="/slow.js"></script>' : "<p>two</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    stuck,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

test.skipIf(Boolean(SKIP))("a reload interrupted by a navigation leaves nothing in flight: the next preparation goes idle (A11-943)", { timeout: 120_000 }, async () => {
  const web = await halfLoading();
  const browser = await launch("127.0.0.1");
  const marks: { event: string; detail?: Record<string, unknown> }[] = [];
  try {
    const guard = await openFrozenGuard({ port: browser.port, host: "127.0.0.1", clock: DEFAULT_FROZEN_CLOCK, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let id = 0;
    const send = (method: string, params: object = {}) => { id += 1; socket.send(JSON.stringify({ id, method, params })); };
    send("Page.navigate", { url: web.url });
    await guard.prepare();
    send("Page.reload");
    await web.stuck;
    send("Page.navigate", { url: `${web.url}two` });
    marks.length = 0;
    await guard.prepare();
    socket.close();
    await guard.close();
    const idle = marks.find((m) => m.event === "frozenPage")!.detail!.idle as { timedOut: boolean };
    assert.equal(idle.timedOut, false);
    const { navigations } = marks.find((m) => m.event === "frozenPageBlocked")!.detail as { navigations: { path: string }[] };
    assert.deepEqual(navigations.map((n) => n.path), ["/", "/", "/two"], "each document the main frame took: the load, the reload, the navigation");
  } finally {
    await browser.stop();
    await web.close();
  }
});

/** A page whose script starts a dedicated worker, and with `?events` also opens a stream the server never ends. */
async function workerPage() {
  let polled!: () => void;
  /** The request that is never answered has arrived. */
  const polling = new Promise<void>((resolve) => { polled = resolve; });
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/worker.js") { res.writeHead(200, { "content-type": "text/javascript" }); res.end("postMessage(1);"); return; }
    if (path === "/never") { polled(); return; }
    if (path === "/events") { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("data: 1\n\n"); return; }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><title>w</title><p>w</p><script>new Worker("/worker.js");${(req.url ?? "").includes("events") ? 'new EventSource("/events");' : ""}${(req.url ?? "").includes("poll") ? 'fetch("/never");' : ""}</script>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    polling,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

async function idleOf(url: string) {
  const { marks } = await runOnce(url);
  return marks.find((m) => m.event === "frozenPage")!.detail!.idle as { waitedMs: number; timedOut: boolean };
}

test.skipIf(Boolean(SKIP))("a page that runs a worker goes idle: the worker's own script does not stay in flight (A11-1046)", { timeout: 120_000 }, async () => {
  const web = await workerPage();
  try {
    assert.equal((await idleOf(web.url)).timedOut, false);
  } finally {
    await web.close();
  }
});

test.skipIf(Boolean(SKIP))("a stream that never ends does not hold the idle wait (A11-1046)", { timeout: 120_000 }, async () => {
  const web = await workerPage();
  try {
    assert.equal((await idleOf(`${web.url}?events`)).timedOut, false);
  } finally {
    await web.close();
  }
});

test.skipIf(Boolean(SKIP))("a request that outlasted a whole idle wait is not waited for again in the same capture (A11-1046)", { timeout: 120_000 }, async () => {
  const web = await workerPage();
  const browser = await launch("127.0.0.1");
  const marks: { event: string; detail?: Record<string, unknown> }[] = [];
  try {
    // Before the guard is opened: it takes `Date.now` then, and times how long each request has been in flight by it.
    standInTimers.useStandInClock("real-pace");
    const guard = await openFrozenGuard({ port: browser.port, host: "127.0.0.1", clock: DEFAULT_FROZEN_CLOCK, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let id = 0;
    const send = (method: string, params: object = {}) => { id += 1; socket.send(JSON.stringify({ id, method, params })); };
    send("Page.navigate", { url: `${web.url}?poll` });
    let idled = false;
    const preparing = guard.prepare().finally(() => { idled = true; });
    await web.polling;
    await standInTimers.realPause(500); // the load, so that the idle wait is what is under way
    await rs.advanceTimersByTimeAsync(9_000);
    await standInTimers.realPause(100);
    assert.equal(idled, false, "the request in flight is still waited for at 9 s");
    await standInTimers.advanceUntil(preparing, 50); // small steps: what is left of the preparation is real
    // The clock stays stood in: the guard has read it, and the real one is now behind what it read.
    send("Page.reload");
    await guard.prepare();
    socket.close();
    await guard.close();
    const idle = marks.filter((m) => m.event === "frozenPage").map((m) => m.detail!.idle as { waitedMs: number; timedOut: boolean });
    assert.deepEqual(idle.map((i) => i.timedOut), [true, false]);
    assert.ok(idle[0]!.waitedMs >= 10_000 && idle[0]!.waitedMs < 12_000, `the first wait lasted the whole 10 s, not ${idle[0]!.waitedMs} ms`);
  } finally {
    standInTimers.useRealClock();
    await browser.stop();
    await web.close();
  }
});
