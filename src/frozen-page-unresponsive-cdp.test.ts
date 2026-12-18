// A JAVASCRIPT DIALOG NEVER HOLDS A FROZEN CAPTURE, AND AN UNRESPONSIVE PAGE FAILS WITH A NAMED CAUSE (A11-704),
// against a real Chromium. SKIPS, WITH ITS REASON, where none is installed, as `frozen-page-cdp.test.ts` does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard, resolverRuleSwitch } from "./frozen-page.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "frozen-page-unresponsive");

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
    void error;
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

async function launch(frozenHost: string): Promise<{ port: number; stop: () => Promise<void> }> {
  const chromium = (await chromiumPath())!;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "frozen-page-unresponsive-"));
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
  ? "no Chromium is installed here (run `npx playwright install chromium`); dialog answers were NOT exercised"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); dialog answers were NOT exercised` : undefined;

async function copy() {
  const commits: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const file = path.slice(1);
    if (!/^[a-z-]+\.html$/.test(file) || !existsSync(join(FIXTURES, file))) { res.writeHead(404); res.end(); return; }
    commits.push(file);
    res.writeHead(200, { "content-type": "text/html" });
    res.end(readFileSync(join(FIXTURES, file)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: (file: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${file}`,
    commits,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

type Mark = { event: string; detail?: Record<string, unknown> };

/** Launch, guard, navigate, prepare; the page's URL afterwards, every mark, and what prepare threw. */
async function runOnce(url: string, { callTimeoutMs, leaveBy, hangAfterPrepare }: { callTimeoutMs?: number; leaveBy?: string; hangAfterPrepare?: boolean } = {}) {
  const host = new URL(url).hostname;
  const browser = await launch(host);
  const marks: Mark[] = [];
  try {
    const guard = await openFrozenGuard({ port: browser.port, host, clock: DEFAULT_FROZEN_CLOCK, callTimeoutMs, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let id = 0;
    const waiters = new Map<number, (value: unknown) => void>();
    let loaded: () => void = () => undefined;
    const loadFired = new Promise<void>((resolve) => { loaded = resolve; });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === "Page.loadEventFired") loaded();
      if (message.id !== undefined) waiters.get(message.id)?.(message.result?.result?.value);
    });
    const call = (method: string, params: object = {}) => new Promise<unknown>((resolve) => { id += 1; waiters.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
    await call("Page.enable");
    await call("Page.navigate", { url });
    await loadFired;
    // `beforeunload` opens only for a page the user has acted on: the script navigation is made inside a user gesture.
    if (leaveBy) await call("Runtime.evaluate", { expression: leaveBy, userGesture: true });
    let thrown: (Error & { code?: string }) | null = null;
    try { await guard.prepare(); } catch (error) { thrown = error as Error; }
    const pageUrl = thrown ? null : await call("Runtime.evaluate", { expression: "location.href", returnByValue: true }) as string;
    // A page that stops answering while NVDA walks it: a timer set now loops as soon as virtual time is granted.
    let grantThrown: (Error & { code?: string }) | null = null;
    let grantAgain: (Error & { code?: string }) | null = null;
    if (hangAfterPrepare) {
      await call("Runtime.evaluate", { expression: "setTimeout(function spinInWalk() { for (;;) {} }, 10); 1" });
      try { await guard.grant(100); } catch (error) { grantThrown = error as Error; }
      try { await guard.grant(100); } catch (error) { grantAgain = error as Error; }
    }
    socket.close();
    await guard.close();
    return { marks, thrown, pageUrl, grantThrown, grantAgain };
  } finally {
    await browser.stop();
  }
}

const marksOf = (run: { marks: Mark[] }, event: string) => run.marks.filter((m) => m.event === event).map((m) => m.detail!);

test("a confirm that reloads on dismiss is accepted once, and the page stays on its frozen document", { skip: SKIP, timeout: 120_000 }, async () => {
  const site = await copy();
  try {
    const run = await runOnce(site.url("confirm-reloads.html"));
    assert.equal(run.thrown, null, `prepare resolves: ${run.thrown?.message}`);
    const dialogs = marksOf(run, "pageJavaScriptDialog");
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0].type, "confirm");
    assert.equal(dialogs[0].answer, "accept");
    assert.equal(dialogs[0].frame, "top");
    assert.equal(dialogs[0].messageLength, "Please allow ads on this site. Click OK to learn more.".length);
    assert.equal(run.pageUrl, site.url("confirm-reloads.html"), "the page is still on its frozen document");
    assert.deepEqual(site.commits, ["confirm-reloads.html"], "the page was committed once: no reload");
    const left = marksOf(run, "frozenPageBlocked")[0].navigationsBlocked as { frame: string }[];
    assert.deepEqual(left.map((n) => n.frame), ["top"]);
    assert.equal((marksOf(run, "frozenPage")[0].javaScriptDialogs as { count: number }).count, 1);
  } finally { await site.close(); }
});

test("an alert in a scroll listener is answered and the scroll pass reaches the bottom", { skip: SKIP, timeout: 120_000 }, async () => {
  const site = await copy();
  try {
    const run = await runOnce(site.url("alert-on-scroll.html"));
    assert.equal(run.thrown, null, `prepare resolves: ${run.thrown?.message}`);
    assert.equal(marksOf(run, "pageJavaScriptDialog")[0].type, "alert");
    assert.equal(marksOf(run, "pageJavaScriptDialog")[0].phase, "scroll");
    assert.equal((marksOf(run, "frozenPage")[0].scroll as { reachedBottom: boolean }).reachedBottom, true);
  } finally { await site.close(); }
});

test("a beforeunload dialog is dismissed and the page stays", { skip: SKIP, timeout: 120_000 }, async () => {
  const site = await copy();
  try {
    const run = await runOnce(site.url("beforeunload.html"), { leaveBy: `location.href = "/other.html"` });
    assert.equal(run.thrown, null, `prepare resolves: ${run.thrown?.message}`);
    const dialogs = marksOf(run, "pageJavaScriptDialog");
    assert.equal(dialogs[0].type, "beforeunload");
    assert.equal(dialogs[0].answer, "dismiss");
    assert.equal(run.pageUrl, site.url("beforeunload.html"));
  } finally { await site.close(); }
});

test("a script that never returns fails prepare as page-unresponsive, naming the function and where it is", { skip: SKIP, timeout: 120_000 }, async () => {
  const site = await copy();
  try {
    const run = await runOnce(site.url("busy-on-scroll.html"), { callTimeoutMs: 3_000 });
    assert.equal(run.thrown?.code, "page-unresponsive", `got ${run.thrown?.message}`);
    const mark = marksOf(run, "pageUnresponsive")[0];
    assert.equal(mark.cause, "script");
    assert.equal(mark.phase, "scroll");
    assert.ok(Number(mark.step) >= 1, "a step of the scroll pass");
    assert.match(String(mark.method), /^(Runtime\.evaluate|Page\.captureScreenshot)$/, "the first guard call the busy page left unanswered");
    assert.match(String(run.thrown?.message), /busy in spinForever at http:\/\/127\.0\.0\.1:\d+\/busy-on-scroll\.html:\d+:\d+/);
    assert.ok(String(run.thrown?.message).includes(`during the frozen scroll (step ${mark.step})`), String(run.thrown?.message));
  } finally { await site.close(); }
});

test("a page that stops answering while NVDA walks it fails the grant as page-unresponsive, and every later grant too", { skip: SKIP, timeout: 120_000 }, async () => {
  const site = await copy();
  try {
    const run = await runOnce(site.url("other.html"), { callTimeoutMs: 3_000, hangAfterPrepare: true });
    assert.equal(run.thrown, null, `prepare resolves: ${run.thrown?.message}`);
    assert.equal(run.grantThrown?.code, "page-unresponsive", `got ${run.grantThrown?.message}`);
    assert.match(String(run.grantThrown?.message), /during the frozen capture: busy in spinInWalk/);
    assert.equal(marksOf(run, "pageUnresponsive")[0].phase, "capture");
    assert.equal(run.grantAgain, run.grantThrown, "the same fault again: a probe that swallowed it once cannot carry on");
  } finally { await site.close(); }
});
