// THE WATCH AGAINST A REAL CHROMIUM (A11-737): a page that calls confirm() on load fails the capture within 30 s,
// naming the dialog, and the dialog is not accepted.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { faultCode } from "./capture-faults.ts";
import { createJsDialogWatch } from "./js-dialog-watch.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "js-dialog", "confirm-on-load.html");
const MESSAGE = "Please allow ads on this site. Click OK to learn more.";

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

async function launch(startUrl = "about:blank"): Promise<{ port: number; stop: () => Promise<void> }> {
  const chromium = (await chromiumPath())!;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "js-dialog-cdp-"));
  const child: ChildProcess = spawn(chromium, [
    ...(chromium.endsWith("chrome-headless-shell") ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, startUrl,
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
  ? "no Chromium is installed here (run `npx playwright install chromium`); the JavaScript dialog watch was NOT exercised"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); the JavaScript dialog watch was NOT exercised` : undefined;

/** Serves the fixture, and records every path asked for so a navigation to the OK branch is visible. */
async function dialogPage() {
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

/** A page-target socket that navigates, as `navigateExisting` does; never answers a dialog. */
async function navigate(port: number, url: string): Promise<{ close: () => void; calls: string[] }> {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  const calls: string[] = [];
  const call = (method: string, params: object = {}) => { calls.push(method); socket.send(JSON.stringify({ id: calls.length, method, params })); };
  call("Page.enable");
  call("Page.navigate", { url });
  return { close: () => socket.close(), calls };
}

async function raceAgainstDialog(watch: ReturnType<typeof createJsDialogWatch>) {
  const startedAt = Date.now();
  const never = new Promise<never>(() => undefined); // the capture behind the race: blocked on CDP calls, never resolves
  const error = await Promise.race([never, watch.failure]).then(() => null, (e: Error) => e);
  return { error, elapsedMs: Date.now() - startedAt };
}

test("a page that confirms on load fails the capture within 30 s, naming the dialog, and is not accepted", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await dialogPage();
  const browser = await launch();
  const marks: { event: string; info?: Record<string, unknown> }[] = [];
  const watch = createJsDialogWatch({ mark: (event, info) => marks.push({ event, info }) });
  try {
    await watch.attach(browser.port);
    const socket = await navigate(browser.port, page.url);
    const { error, elapsedMs } = await raceAgainstDialog(watch);
    assert.ok(error, "the race must reject");
    assert.ok(elapsedMs < 30_000, `the capture failed in ${elapsedMs} ms`);
    assert.equal(faultCode(error), "page-js-dialog");
    assert.equal(error.message, `page opened a JavaScript confirm dialog: ${MESSAGE}`);
    const dialog = marks.find((m) => m.event === "jsDialog");
    assert.equal(dialog?.info?.type, "confirm");
    assert.equal(dialog?.info?.message, MESSAGE);
    assert.equal(dialog?.info?.url, page.url);
    assert.equal(socket.calls.includes("Page.handleJavaScriptDialog"), false, "nothing answered the dialog");
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(page.seen.includes("/ok-branch.html"), false, "the page did not navigate to the OK branch");
    socket.close();
  } finally {
    watch.end();
    await browser.stop();
    await page.close();
  }
});

// PINNED OBSERVATION (A11-737's plan, "Key decisions"): Chromium does NOT re-report a dialog that was already open when
// `Page.enable` runs. Read with a raw probe: `Target.attachToTarget` and `Page.enable` both reply, and no
// `Page.javascriptDialogOpening` follows. So a cold launch with the URL on the command line, where the dialog opens
// before the watch can attach, is not caught by this watch; the frozen path (the incidents', attached before the page's
// first script runs) and a reused window (attached before it navigates) are. A follow-up ticket owns the cold-launch path.
// If a later Chromium starts reporting it, this test fails and the guarantee can be widened.
test("a dialog already open when the watch attaches is NOT re-reported by Chromium (cold launch is a known gap)", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await dialogPage();
  const browser = await launch(page.url);
  const marks: { event: string; info?: Record<string, unknown> }[] = [];
  const watch = createJsDialogWatch({ mark: (event, info) => marks.push({ event, info }) });
  try {
    await new Promise((resolve) => setTimeout(resolve, 1_500)); // the dialog is open before anything attaches
    await watch.attach(browser.port);
    const quiet = await Promise.race([
      watch.failure.then(() => "rejected", () => "rejected"),
      new Promise<string>((resolve) => setTimeout(() => resolve("quiet"), 3_000)),
    ]);
    assert.equal(quiet, "quiet", "Chromium reported a dialog that was open before Page.enable: widen the watch's guarantee");
    assert.deepEqual(marks.filter((m) => m.event === "jsDialog"), []);
  } finally {
    watch.end();
    await browser.stop();
    await page.close();
  }
});
