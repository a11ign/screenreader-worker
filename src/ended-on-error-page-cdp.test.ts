// THE SHAPE THE END CHECK KEYS ON, FROM A REAL CHROMIUM (A11-750): a served page whose script then sends the window to an
// address whose server drops the connection ends on `chrome-error://`, and `NAVIGATION_OUTCOME_EXPRESSION` reports it so.
// This is the space.com sequence apart from the native dialog. The control run answers the retry with 200 and is not refused.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, exactly as `frozen-page-cdp.test.ts` does.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NAVIGATION_OUTCOME_EXPRESSION, type NavigationOutcome } from "./browser-session.ts";
import { endedOnErrorPageRefusal } from "./ended-on-error-page.ts";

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

async function launch(): Promise<{ port: number; stop: () => Promise<void> }> {
  const chromium = (await chromiumPath())!;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "ended-on-error-page-cdp-"));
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
  ? "no Chromium is installed here (run `npx playwright install chromium`); the end check's real-browser shape was NOT exercised"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); the end check's real-browser shape was NOT exercised` : undefined;

/** `/` answers 200 with a page that, after load, sends the window to `/?_as_bfa_retry=1`; the retry is dropped or served. */
async function leavingPage(retry: "drop" | "serve") {
  const server: Server = createServer((req, res) => {
    if ((req.url ?? "").includes("_as_bfa_retry=1") && retry === "drop") { req.socket.destroy(); return; }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(req.url === "/"
      ? "<!doctype html><title>leaving</title><p>hello</p><script>addEventListener('load',()=>setTimeout(()=>{location.href='/?_as_bfa_retry=1'},50))</script>"
      : "<!doctype html><title>retry</title><p>served again</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/** Open the page, wait for the second navigation to settle, and read what the end check reads. */
async function endOutcome(url: string): Promise<NavigationOutcome> {
  const browser = await launch();
  try {
    const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let id = 0;
    const waiters = new Map<number, (value: unknown) => void>();
    const loads: string[] = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === "Page.frameNavigated" && !message.params.frame.parentId) loads.push(message.params.frame.url);
      if (message.id !== undefined) waiters.get(message.id)?.(message.result);
    });
    const call = (method: string, params: object = {}) => new Promise<{ result?: { value?: unknown } }>((resolve) => {
      id += 1; waiters.set(id, resolve as (value: unknown) => void); socket.send(JSON.stringify({ id, method, params }));
    });
    await call("Page.enable");
    await call("Page.navigate", { url });
    // The page's own script makes the second navigation: wait until the window has committed a second document.
    const deadline = Date.now() + 15_000;
    while (loads.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(loads.length >= 2, `the page never left for its second address (committed: ${JSON.stringify(loads)})`);
    let outcome: NavigationOutcome | null = null;
    while (Date.now() < deadline) {
      outcome = (await call("Runtime.evaluate", { expression: NAVIGATION_OUTCOME_EXPRESSION, returnByValue: true })).result?.value as NavigationOutcome | null;
      if (outcome && outcome.responseEnd && outcome.responseEnd > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    socket.close();
    return outcome!;
  } finally {
    await browser.stop();
  }
}

test.skipIf(Boolean(SKIP))("a served page that leaves for an address that drops the connection ends on chrome-error://, and is refused", { timeout: 60_000 }, async () => {
  const page = await leavingPage("drop");
  try {
    const outcome = await endOutcome(page.url);
    assert.ok(outcome.url?.startsWith("chrome-error://"), `the end document is ${JSON.stringify(outcome)}`);
    assert.notEqual(endedOnErrorPageRefusal(page.url, outcome), null);
  } finally {
    await page.close();
  }
});

test.skipIf(Boolean(SKIP))("control: the same page whose retry is served 200 is not refused", { timeout: 60_000 }, async () => {
  const page = await leavingPage("serve");
  try {
    const outcome = await endOutcome(page.url);
    assert.match(outcome.url ?? "", /_as_bfa_retry=1/);
    assert.equal(outcome.status, 200);
    assert.equal(endedOnErrorPageRefusal(page.url, outcome), null);
  } finally {
    await page.close();
  }
});
