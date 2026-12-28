// 18149's SHAPE AGAINST A REAL CHROMIUM (A11-726): a page whose script starts a navigation while it is still parsing, answered with a 204 by
// the frozen-page guard's kind of Fetch handler, never gets its load event. SKIPS, WITH ITS REASON, where no Chromium is installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rs } from "@rstest/core";
// A11-1086: the 8 s bound is waited out on the stand-in clock.
import * as standInTimers from "./stand-in-clock.ts";
import { waitForNavigationLoaded } from "./navigation-load.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "navigation-load", "leaves-before-load.html");

async function chromiumPath(): Promise<string | null> {
  const named = process.env.A11Y_TEST_CHROMIUM;
  if (named) return existsSync(named) ? named : null;
  const cache = join(process.env.HOME ?? "", ".cache", "ms-playwright");
  const shell = existsSync(cache)
    ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-"))
      .map((d) => join(cache, d, "chrome-headless-shell-linux64", "chrome-headless-shell")).find((p) => existsSync(p))
    : undefined;
  if (shell) return shell;
  try {
    const { chromium } = await import("playwright");
    const path = chromium.executablePath();
    return existsSync(path) ? path : null;
  } catch (error) { void error; return null; }
}

async function freePort(): Promise<number> {
  const probe = createTcpServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function launch() {
  const chromium = (await chromiumPath())!;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "navigation-load-"));
  const child: ChildProcess = spawn(chromium, [
    ...(chromium.endsWith("chrome-headless-shell") ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank",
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
const PROBLEM = CHROMIUM ? await launch().then(async (b) => { await b.stop(); return null; }, (e: Error) => e.message) : null;
const SKIP = !CHROMIUM
  ? "no Chromium is installed here (run `npx playwright install chromium`); the load wait was NOT exercised against a browser"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); the load wait was NOT exercised against a browser` : undefined;

/** Navigate to the fixture with off-host documents answered 204 (as the guard does), waiting with `wait`. */
async function navigate(wait: (args: Parameters<typeof waitForNavigationLoaded>[0]) => Promise<unknown>) {
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/pixel.png")) { setTimeout(() => { res.writeHead(200, { "content-type": "image/png" }); res.end(Buffer.alloc(8)); }, 300); return; }
    res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(FIXTURE));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const requested = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const browser = await launch();
  try {
    const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let id = 10;
    const pending = new Map<number, (result: { result?: { value?: unknown }; frameId?: string }) => void>();
    const listeners: ((m: { method?: string; params?: { frameId?: string; requestId?: string; request?: { url?: string } } }) => void)[] = [];
    const call = (method: string, params: object = {}) => new Promise<{ result?: { value?: unknown }; frameId?: string }>((resolve) => {
      id += 1; pending.set(id, resolve); socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== undefined) pending.get(message.id)?.(message.result);
      if (message.method === "Fetch.requestPaused") {
        const offHost = !String(message.params.request.url).startsWith(requested);
        void call(offHost ? "Fetch.fulfillRequest" : "Fetch.continueRequest", offHost
          ? { requestId: message.params.requestId, responseCode: 204 } : { requestId: message.params.requestId });
      }
      listeners.forEach((l) => l(message));
    });
    await call("Page.enable");
    await call("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
    const navigated = call("Page.navigate", { url: requested });
    return await wait({
      socket: { onMessage: (l) => { listeners.push(l); } },
      navigatedFrameId: navigated.then((r) => r.frameId ?? null),
      readDocument: async () => {
        const reply = await call("Runtime.evaluate", { expression: "({ readyState: document.readyState, href: location.href })", returnByValue: true });
        const value = reply.result?.value as { readyState?: string; href?: string } | undefined;
        return { readyState: value?.readyState ?? null, href: value?.href ?? null };
      },
      requested, timeoutMs: 8_000,
    });
  } finally {
    await browser.stop();
    server.closeAllConnections(); server.close();
  }
}

test("a page that leaves before its own load, answered 204, opens as `stopped-complete`", { skip: SKIP, timeout: 30_000 }, async () => {
  assert.deepEqual(await navigate(waitForNavigationLoaded), { loadedBy: "stopped-complete" });
});

test("the same page times out when only `Page.loadEventFired` is waited for (the wait before A11-726)", { skip: SKIP, timeout: 30_000 }, async () => {
  const loadEventOnly: typeof waitForNavigationLoaded = async (args) => {
    standInTimers.useStandInClock("real-pace");
    let settled = false;
    const waited = new Promise<{ loadedBy: "load-event" }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP: no Page.loadEventFired within ${args.timeoutMs}ms`)), args.timeoutMs);
      args.socket.onMessage((m) => { if (m.method === "Page.loadEventFired") { clearTimeout(timer); resolve({ loadedBy: "load-event" }); } });
    });
    waited.catch(() => undefined).finally(() => { settled = true; });
    await standInTimers.realPause(2_000); // real time for the page, so a load event it had would have come
    await rs.advanceTimersByTimeAsync(5_500);
    assert.equal(settled, false, "still waited for after 7.5 s");
    return standInTimers.advanceUntil(waited);
  };
  try {
    await assert.rejects(navigate(loadEventOnly), { message: /no Page\.loadEventFired within 8000ms/ });
  } finally {
    standInTimers.useRealClock();
  }
});
