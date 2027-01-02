// The real-Chromium harness of the dialog watch's tests (A11-737): finds Chromium, launches it with a debugging port,
// and serves the fixture page that confirms on load. Not a test, and not deployed.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import assert from "node:assert/strict";
import { newWalkState, nextWalkStep, type WalkSeams } from "./tab-walk.ts";
import type { DialogWait } from "./js-dialog-chromium-harness.types.ts";
import { claimPort as freePort } from "./test-port.ts";

export { claimPort as freePort } from "./test-port.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "js-dialog", "confirm-on-load.html");
export const MESSAGE = "Please allow ads on this site. Click OK to learn more.";

export async function chromiumPath(): Promise<string | null> {
  const named = process.env.A11Y_TEST_CHROMIUM;
  if (named) return existsSync(named) ? named : null;
  const cache = join(process.env.HOME ?? "", ".cache", "ms-playwright");
  const shells = existsSync(cache)
    ? readdirSync(cache).filter((dir) => dir.startsWith("chromium_headless_shell-"))
      .map((dir) => join(cache, dir, "chrome-headless-shell-linux64", "chrome-headless-shell"))
    : [];
  const shell = shells.find((path) => existsSync(path));
  return shell ?? fullChromiumPath();
}

const isShell = (path: string) => path.endsWith("chrome-headless-shell");

/**
 * Playwright's full Chromium (or a 'A11Y_TEST_CHROMIUM' that is not the shell), for a test of what the headless shell
 * does not do: there a new tab leaves its opener visible.
 */
export async function fullChromiumPath(): Promise<string | null> {
  const named = process.env.A11Y_TEST_CHROMIUM;
  if (named && !isShell(named)) return existsSync(named) ? named : null;
  try {
    const { chromium } = await import("playwright");
    const path = chromium.executablePath();
    return existsSync(path) ? path : null;
  } catch (error) {
    void error; // no playwright in this tree: the same "no browser" answer
    return null;
  }
}

export async function launch(startUrl = "about:blank", wantedPort?: number, flags: string[] = [], executable?: string): Promise<{ port: number; stop: () => Promise<void> }> {
  const chromium = executable ?? (await chromiumPath())!;
  const port = wantedPort ?? await freePort();
  const profile = mkdtempSync(join(tmpdir(), "js-dialog-cdp-"));
  const child: ChildProcess = spawn(chromium, [
    ...(isShell(chromium) ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", ...flags, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, startUrl,
  ], { stdio: "ignore" });
  let died: string | null = null;
  child.once("exit", (code) => { died = `exited with code ${code}`; });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (died) throw new Error(`Chromium ${died} before opening its debugging port`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch (error) { void error; }
    if (Date.now() > deadline) {
      child.kill("SIGKILL"); // nobody is handed a `stop` for it
      throw new Error("Chromium did not open its debugging port");
    }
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
export const SKIP = !CHROMIUM
  ? "no Chromium is installed here (run `npx playwright install chromium`); the real-Chromium tests were NOT exercised"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); the real-Chromium tests were NOT exercised` : undefined;

/** Serves the fixture, and records every path asked for so a navigation to the OK branch is visible. */
export async function dialogPage() {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push((req.url ?? "/").split("?")[0]);
    if (req.url === "/" || req.url === "/index.html") { res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(FIXTURE)); return; }
    res.writeHead(200, { "content-type": "text/html" }); res.end("<p>the OK branch</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, seen,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/**
 * A page-target socket that navigates, as `navigateExisting` does; never answers a dialog. `events` collects the method
 * names of the CDP events the socket receives, so a test can wait for one.
 */
export async function navigate(port: number, url: string): Promise<{ close: () => void; calls: string[]; events: string[] }> {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  const calls: string[] = [];
  const events: string[] = [];
  socket.addEventListener("message", (event) => {
    const { method } = JSON.parse(String(event.data));
    if (method) events.push(method);
  });
  const call = (method: string, params: object = {}) => { calls.push(method); socket.send(JSON.stringify({ id: calls.length, method, params })); };
  call("Page.enable");
  call("Page.navigate", { url });
  return { close: () => socket.close(), calls, events };
}

/** A11-743: serves one fixture of `src/fixtures/<folder>/<file>` at `/`, for the tests that need a page other than the confirm-on-load one. */
export async function fixturePage(folder: string, file: string) {
  const html = readFileSync(join(import.meta.dirname, "fixtures", folder, file));
  const server: Server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(html); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

// ---- A11-743: a CDP driver for the dialog tests: Tab presses and focus reads standing in for NVDA on Linux (no speech claim). ----

export type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP replies and page values are untyped JSON
export type Cdp = { evaluate: (expression: string) => Promise<Json>; send: (method: string, params?: object) => Promise<Json>; close: () => void };

export type Target = { type: string; url: string; webSocketDebuggerUrl: string };
export const targetsOf = async (port: number) => await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Target[];

/**
 * A socket on the first target `which` accepts: the page's, unless a test names a frame's (A11-867). `onEvent` gets what
 * the browser says of its own accord.
 */
export async function connect(port: number, which: (target: Target) => boolean = (t) => t.type === "page", onEvent: (message: Json) => void = () => {}): Promise<Cdp> {
  const socket = new WebSocket((await targetsOf(port)).find(which)!.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  let id = 0;
  const waiting = new Map<number, (message: Json) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id === undefined) onEvent(message); else waiting.get(message.id)?.(message);
  });
  const send = (method: string, params: object = {}) => new Promise<Json>((resolve, reject) => {
    const mine = ++id;
    waiting.set(mine, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)));
    socket.send(JSON.stringify({ id: mine, method, params }));
  });
  const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  return { evaluate, send, close: () => socket.close() };
}

export const until = async (what: string, ms: number, check: () => Promise<boolean>) => {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

/**
 * How long after the dialog is seen the fourth press waits (A11-1021): `hold` can return within milliseconds of the opening,
 * and the page's clock is matched to the worker's only to about one.
 */
const AFTER_HOLD_MS = 250;

/** Well inside the walk's own 30 s for a press, so that it is the call that is named. */
const CALL_LIMIT_MS = 20_000;

/** Tab through CDP, then read where focus is. The third press is followed by a wait for the dialog the page opens on its own timer. A call with no reply in `callLimitMs` rejects. */
export function cdpSeams(cdp: Cdp, hold: () => Promise<void>, callLimitMs = CALL_LIMIT_MS): WalkSeams {
  let presses = 0;
  const press = async (state: ReturnType<typeof newWalkState>) => {
    presses += 1;
    const read = await tabAndRead(cdp, presses, callLimitMs);
    const phrase = `${read.name}`;
    // Pacing: after the third press the walk waits for the page's own timer, and a margin, so "step 3" does not race the clock. The next press is stamped after both.
    if (presses === 3) await waitAtDialog(hold, callLimitMs);
    return { ...nextWalkStep(state, { phrase, inPage: read.inPage, identity: read.id, pageAnswered: true }), phrase };
  };
  return {
    press, now: Date.now,
    startAtDocument: async () => { await cdp.evaluate("document.activeElement && document.activeElement.blur()"); return { reset: null, heldBefore: null, heldAfter: null }; },
    restartAtDocumentStart: async () => undefined,
    firstStopRead: async () => null,
    confirmLeftPage: async () => ({ tabbableAfter: null, focus: null }),
    retryFromLastStop: press,
  };
}

/** One Tab through `cdp`, then the read of where focus is, each call within `callLimitMs` and named by which `press` it was. */
async function tabAndRead(cdp: Cdp, press: number, callLimitMs: number) {
  for (const type of ["keyDown", "keyUp"]) {
    await answered(`Tab press ${press}: the ${type}`, cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }), callLimitMs);
  }
  return answered(`Tab press ${press}: the read of the focus`, cdp.evaluate(FOCUSED), callLimitMs);
}

/** The wait of `hold` checks its own deadline only after a read is answered, so it is held to `callLimitMs` from outside too. */
async function waitAtDialog(hold: DialogWait, callLimitMs: number) {
  await answered("Tab press 3: the wait for the page's dialog", hold(), callLimitMs);
  await new Promise((resolve) => setTimeout(resolve, AFTER_HOLD_MS));
}

/** A DevTools call has no limit of its own: `call` rejects, naming `what` it was, when it gets no reply in `ms`. */
async function answered<T>(what: string, call: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what} got no reply in ${ms} ms`)), ms); });
  try { return await Promise.race([call, silent]); } finally { clearTimeout(timer); }
}

/** Page-side: the focused element's name, a stable id for it, and whether the document has focus. */
export const FOCUSED = `(() => {
  const el = document.activeElement;
  window.__ids ??= new WeakMap(); window.__next ??= 1;
  if (el && !window.__ids.has(el)) window.__ids.set(el, window.__next++);
  const name = el && (el.getAttribute("aria-label") || el.textContent || el.id || el.tagName).trim();
  return { name, id: el && el !== document.body ? "|" + window.__ids.get(el) : null, inPage: document.hasFocus() };
})()`;

/**
 * A11-867: serves `src/fixtures/dialog-in-frame` under two names that are two sites, `127.0.0.1` (`url`) and `localhost`
 * (`otherUrl`), so a frame on the other one is a frame in another process under `--site-per-process`.
 */
export async function frameSite() {
  const folder = join(import.meta.dirname, "fixtures", "dialog-in-frame");
  const server: Server = createServer((req, res) => {
    const name = basename(new URL(req.url ?? "/", "http://fixture").pathname);
    const file = join(folder, name);
    res.writeHead(name && existsSync(file) ? 200 : 404, { "content-type": "text/html" });
    res.end(name && existsSync(file) ? readFileSync(file) : "");
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/`,
    otherUrl: `http://localhost:${port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
