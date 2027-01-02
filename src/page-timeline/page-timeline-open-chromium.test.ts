/**
 * A11-1138: the real `openPage` and `openFrozenPage` against a real Chromium start the page timeline before the page's
 * first script, and end it where the page is never reached. No screen reader runs here.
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

// Read by `browser-session.ts` as it is imported, so it is set before any import of it.
rs.hoisted(() => { process.env.A11Y_CDP_PORT = String(10_000 + (process.pid % 20_000)); });

import { openFrozenPage, openPage } from "../capture-setup.ts";
import { BROWSERS } from "../browsers.ts";
import { chromiumPath, dialogPage, SKIP } from "../js-dialog-chromium-harness.ts";
import { createJsDialogWatch } from "../js-dialog-watch.ts";
import { createPageTimeline } from "./recorder.ts";
import * as standInTimers from "../stand-in-clock.ts" with { rstest: "importActual" };
import type { PageTimeline } from "./record.ts";

const opts = { timeout: 120_000 };
const browserTest = test.skipIf(Boolean(SKIP || process.platform === "win32"));
const PAGE = "<!doctype html><button id=b>go</button><script>setTimeout(function first() { b.after(document.createElement('p')); }, 200);</script>";

async function withChromium(run: (app: typeof BROWSERS.edge) => Promise<ChildProcess | null>) {
  const root = mkdtempSync(join(tmpdir(), "a11-1138-open-"));
  const exe = join(root, "browser.sh");
  const chromium = (await chromiumPath())!;
  const headless = chromium.endsWith("chrome-headless-shell") ? "" : "--headless=new";
  writeFileSync(exe, [
    "#!/bin/sh",
    'for a in "$@"; do shift; case "$a" in --app=*) a="${a#--app=}";; esac; set -- "$@" "$a"; done',
    `exec "${chromium}" ${headless} --no-sandbox --disable-gpu "$@"`,
  ].join("\n"));
  chmodSync(exe, 0o755);
  const saved = process.env.A11Y_EDGE_PROFILE;
  process.env.A11Y_EDGE_PROFILE = join(root, "profile");
  let browser: ChildProcess | null = null;
  try { browser = await run({ ...BROWSERS.edge, exes: () => [exe] }); }
  finally {
    if (browser) { const exited = once(browser, "exit"); browser.kill("SIGKILL"); await exited; }
    if (saved === undefined) delete process.env.A11Y_EDGE_PROFILE; else process.env.A11Y_EDGE_PROFILE = saved;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function served() {
  const server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(PAGE); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => { server.closeAllConnections(); server.close(); } };
}

function recording() {
  const marks: (PageTimeline & { event: string })[] = [];
  const recorder = createPageTimeline({
    port: Number(process.env.A11Y_CDP_PORT), mark: (event, info) => marks.push({ event, ...info } as never),
  });
  return { marks, recorder };
}

const diag = { mark: () => undefined };

for (const frozen of [false, true]) {
  browserTest(`${frozen ? "openFrozenPage" : "openPage"} starts the timeline before the page's own script, whose timer it records`, opts, async () => {
    const page = await served();
    const { marks, recorder } = recording();
    try {
      await withChromium(async (app) => {
        const browser = frozen
          ? await openFrozenPage(page.url, diag as never, { app, frozenPage: {} as never, recorder }).then(async ({ browser: opened, guard }) => {
            await guard.close();
            return opened;
          })
          : await openPage(page.url, diag as never, { app, recorder });
        await new Promise((resolve) => setTimeout(resolve, 500));
        await recorder.finish();
        return browser as ChildProcess;
      });
      assert.equal(marks[0]!.error, null);
      const added = marks[0]!.entries.find((entry) => entry.kind === "change" && entry.type === "inserted" && entry.node?.tag === "p");
      assert.equal(added?.place?.function, "first", JSON.stringify(marks[0]!.entries.map((entry) => entry.kind)));
    } finally {
      page.close();
    }
  });
}

browserTest("a page that opens a dialog on load has its timeline written, bounded, before the browser closes", opts, async () => {
  const page = await dialogPage();
  const { marks, recorder } = recording();
  const order: string[] = [];
  const told = { mark: (event: string) => { order.push(event); } };
  const watch = createJsDialogWatch(told);
  // The page answers nothing under its dialog, so the recorder's own bounds are what end it: waited out on the stand-in clock.
  const finish = async () => {
    standInTimers.useStandInClock("real-pace");
    try { await standInTimers.advanceUntil(recorder.finish()); } finally { standInTimers.useRealClock(); }
    order.push("timeline");
  };
  try {
    await withChromium(async (app) => {
      await assert.rejects(openPage(page.url, told as never, {
        app, jsDialogWatch: watch, recorder: { beforeNavigation: recorder.beforeNavigation, finish },
      }), /dialog/);
      return null;
    });
  } finally {
    watch.end();
    await page.close();
  }
  assert.equal(marks.length, 1);
  assert.match(marks[0]!.error!, /the page did not answer/);
  assert.ok(marks[0]!.cost.readMs < 20_000, `${marks[0]!.cost.readMs} ms`);
  assert.ok(order.indexOf("timeline") >= 0 && order.indexOf("timeline") < order.indexOf("browserClosed"), order.join(" "));
});
