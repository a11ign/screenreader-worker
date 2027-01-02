/**
 * THE REAL `openPage` AND `openFrozenPage` AGAINST A REAL CHROMIUM, FROM A COLD LAUNCH (A11-879, A11-953).
 *
 * Nothing on the DevTools side is stubbed: the clean start, the blank launch, the watch and `navigateExisting` are the
 * worker's own. No screen reader runs here, so this says nothing about what NVDA reads.
 * SKIPS, WITH ITS REASON, where no Chromium can start.
 */
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
// A11-1086: the load bound is waited out on the stand-in clock, at its real value.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));

// Read by `browser-session.ts` as it is imported, so it is set before any import of it.
rs.hoisted(() => { process.env.A11Y_CDP_PORT = String(20_000 + (process.pid % 20_000)); });

import { openFrozenPage, openPage } from "./capture-setup.ts";
import { BROWSERS } from "./browsers.ts";
import { faultCode } from "./capture-faults.ts";
import { createJsDialogWatch } from "./js-dialog-watch.ts";
import { chromiumPath, connect, dialogPage, MESSAGE, SKIP } from "./js-dialog-chromium-harness.ts";

const opts = { timeout: 120_000 };
/**
 * How long a loaded host takes from the page's request to the request for its picture (A11-1258). The load bound runs
 * from before the first of the two, so a test that counts its 29 s from the second finds the page handed on early.
 */
const SLOW_HOST_MS = 1500;
const browserTest = test.skipIf(Boolean(SKIP || process.platform === "win32"));
type Mark = { event: string; info?: Record<string, unknown> };

/** Chromium writes its profile until it has gone, so the folder is removed only after its exit. */
async function killAndWait(child: ChildProcess | null) {
  if (!child) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

async function withChromium(run: (app: typeof BROWSERS.edge) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "a11-879-cold-"));
  const exe = join(root, "browser.sh");
  const chromium = (await chromiumPath())!;
  const headless = chromium.endsWith("chrome-headless-shell") ? "" : "--headless=new";
  // Headless Chromium opens no window for `--app=<url>`, so the URL is handed over as the start page, which is what a headed Edge does with it.
  writeFileSync(exe, [
    "#!/bin/sh",
    'for a in "$@"; do shift; case "$a" in --app=*) a="${a#--app=}";; esac; set -- "$@" "$a"; done',
    `exec "${chromium}" ${headless} --no-sandbox --disable-gpu "$@"`,
  ].join("\n"));
  chmodSync(exe, 0o755);
  const saved = process.env.A11Y_EDGE_PROFILE;
  process.env.A11Y_EDGE_PROFILE = join(root, "profile");
  try { await run({ ...BROWSERS.edge, exes: () => [exe] }); }
  finally {
    if (saved === undefined) delete process.env.A11Y_EDGE_PROFILE; else process.env.A11Y_EDGE_PROFILE = saved;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

browserTest("a page that confirms on load fails a cold launch within 30 s, naming the dialog, and is not answered", opts, async () => {
  const page = await dialogPage();
  const marks: Mark[] = [];
  const diag = { mark: (event: string, info?: Record<string, unknown>) => { marks.push({ event, info }); } };
  const watch = createJsDialogWatch(diag);
  await withChromium(async (app) => {
    let browser: ChildProcess | null = null;
    try {
      const startedAt = Date.now();
      // What `server.ts` does: the capture is raced against the watch's failure.
      const error = await Promise.race([
        openPage(page.url, diag as never, { app, jsDialogWatch: watch }).then((opened) => { browser = opened; }),
        watch.failure,
      ]).then(() => null, (e: Error) => e);
      assert.ok(error, "the dialog went unseen");
      assert.ok(Date.now() - startedAt < 30_000);
      assert.equal(faultCode(error), "page-js-dialog");
      assert.equal(error.message, `page opened a JavaScript confirm dialog: ${MESSAGE}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(page.seen.includes("/ok-branch.html"), false, "nothing accepted the dialog");
      // The open's own clean-up closes the browser after the answer.
      for (let waited = 0; !marks.some((m) => m.event === "browserClosed") && waited < 30_000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(marks.some((m) => m.event === "browserClosed"), JSON.stringify(marks.map((m) => m.event)));
    } finally {
      watch.end();
      (browser as ChildProcess | null)?.kill();
      await page.close();
    }
  });
});

browserTest("a page showing content whose load event has not come after 30 s is marked and handed on", opts, async () => {
  // The image is never answered, so the document is shown and its load event never fires.
  let imageAsked!: () => void;
  const loading = new Promise<void>((resolve) => { imageAsked = resolve; });
  let pageAskedAt = NaN;
  const server = createServer((req, res) => {
    if (req.url === "/never") imageAsked();
    if (req.url !== "/") return;
    pageAskedAt = Date.now();
    void standInTimers.realPause(SLOW_HOST_MS).then(() => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<h1>shown</h1><img src=\"/never\" alt=\"\">");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const marks: Mark[] = [];
  let answeringAt = NaN;
  const diag = { mark: (event: string, info?: Record<string, unknown>) => {
    marks.push({ event, info });
    if (event === "browserAnswering") answeringAt = Date.now();
  } };
  await withChromium(async (app) => {
    let browser: ChildProcess | null = null;
    try {
      standInTimers.useStandInClock("real-pace");
      let handedOn = false;
      const opening = openPage(url, diag as never, { app }).finally(() => { handedOn = true; });
      await loading; // the page's own request: the navigation is under way, so the load bound is running
      await rs.advanceTimersByTimeAsync(answeringAt + 29_000 - Date.now());
      await standInTimers.realPause(200);
      assert.equal(handedOn, false, "not handed on before the 30 s are up");
      assert.equal(marks.some((m) => m.event === "pageLoadTimedOut"), false);
      await rs.advanceTimersByTimeAsync(pageAskedAt + 30_500 - Date.now());
      browser = await standInTimers.advanceUntil(opening, 100);
      assert.ok(Date.now() - pageAskedAt < 32_000, `handed on when the 30 s were up, not ${Date.now() - pageAskedAt} ms in`);
      assert.equal(marks.find((m) => m.event === "pageLoadTimedOut")?.info?.url, url);
      const cdp = await connect(Number(process.env.A11Y_CDP_PORT));
      assert.equal(await cdp.evaluate("history.length"), 1, "Back does not lead to the blank page the launch opened on");
      cdp.close();
    } finally {
      standInTimers.useRealClock();
      await killAndWait(browser);
      server.close();
      server.closeAllConnections();
    }
  });
});

browserTest("a frozen page's Back control stays on the page: the launch's blank page is not in the history", opts, async () => {
  const server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<h1>frozen</h1>"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const diag = { mark: () => undefined };
  await withChromium(async (app) => {
    let opened: Awaited<ReturnType<typeof openFrozenPage>> | null = null;
    try {
      opened = await openFrozenPage(url, diag as never, { app, frozenPage: { clock: "2026-01-01T00:00:00.000Z" } });
      const cdp = await connect(Number(process.env.A11Y_CDP_PORT));
      // From a timer: called directly, a Back that leaves the page ends the DevTools reply with an error.
      await cdp.evaluate("void setTimeout(() => history.back(), 50)");
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(await cdp.evaluate("location.href"), url);
      assert.equal(await cdp.evaluate("history.length"), 1);
      cdp.close();
    } finally {
      await opened?.guard.close();
      await killAndWait(opened?.browser ?? null);
      server.close();
      server.closeAllConnections();
    }
  });
});
