/**
 * THE REAL PAGE OPENERS MEET THE DIALOG WATCH IN THE RIGHT ORDER (A11-737).
 *
 * `openPage` and `openFrozenPage` run for real (clean start, a launched stand-in executable). Only the DevTools side is
 * stubbed (`browser-session.ts`, the frozen guard), and every stub appends to one list, so the list IS the order the
 * watch is attached in relative to the launch, the guard and the navigation.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { rs } from "@rstest/core";
import * as browserSession from "./browser-session.ts" with { rstest: "importActual" };
import * as frozenPage from "./frozen-page.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => ({
  order: [] as string[], args: [] as string[], launchFails: false, offersPage: true, forgets: true,
  navigate: null as null | (() => Promise<{ loadedBy: string }>),
}));

/** A process handle that reports its exit as soon as somebody waits for it, so closing it takes no time. */
function standInReusable() {
  const child = new EventEmitter();
  child.on("newListener", (event) => { if (event === "exit") setImmediate(() => child.emit("exit")); });
  return Object.assign(child, { kill: () => true });
}
rs.mock("./browser-session.ts", () => ({
  ...browserSession,
  browserAlive: async () => true,
  launchReusable: async ({ args }: { args: string[] }) => {
    world.order.push("launchReusable");
    world.args = args;
    if (world.launchFails) throw new Error("Edge did not open its DevTools port");
    return standInReusable();
  },
  waitForPageTarget: async () => world.offersPage,
  forgetLaunchPage: async () => { world.order.push("forget"); return world.forgets; },
  navigateExisting: async () => { world.order.push("navigate"); return world.navigate ? world.navigate() : { loadedBy: "load" }; },
}));
rs.mock("./frozen-page.ts", () => ({
  ...frozenPage,
  openFrozenGuard: async () => { world.order.push("guard"); return { close: async () => undefined }; },
}));

import { openFrozenPage, openPage, refreshBrowseBuffer } from "./capture-setup.ts";
import { loginMarkOverride } from "./capture-core.ts";
import { captureFault, FAULT, faultCode } from "./capture-faults.ts";
import { NavigationLoadTimeout } from "./navigation-load.ts";
import { BROWSERS } from "./browsers.ts";
import type { JsDialogWatch } from "./js-dialog-watch.ts";

const watch = { attach: async (port: number) => { world.order.push(`attach:${port}`); } } as unknown as JsDialogWatch;
const marks: { event: string; detail?: Record<string, unknown> }[] = [];
const diag = { mark: (event: string, detail?: Record<string, unknown>) => { world.order.push(`mark:${event}`); marks.push({ event, detail }); } } as never;
const launchedUrls = () => marks.filter((m) => m.event === "browserLaunched").map((m) => m.detail?.url);
const steps = () => world.order.filter((step) => !step.startsWith("mark:"));

async function withStandInBrowser(run: (app: typeof BROWSERS.edge) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "a11-737-openers-"));
  const exe = join(root, "browser.sh");
  writeFileSync(exe, "#!/bin/sh\nexit 0\n");
  chmodSync(exe, 0o755);
  const saved = process.env.A11Y_EDGE_PROFILE;
  process.env.A11Y_EDGE_PROFILE = join(root, "profile");
  world.order.length = 0;
  marks.length = 0;
  Object.assign(world, { args: [], launchFails: false, offersPage: true, forgets: true, navigate: null });
  try { await run({ ...BROWSERS.edge, exes: () => [exe] }); }
  finally {
    if (saved === undefined) delete process.env.A11Y_EDGE_PROFILE; else process.env.A11Y_EDGE_PROFILE = saved;
    rmSync(root, { recursive: true, force: true });
  }
}
const opts = { skip: process.platform === "win32", timeout: 60_000 };

test("openFrozenPage opens the guard, then attaches the watch, THEN navigates", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openFrozenPage("http://127.0.0.1:1/page", diag, { app, frozenPage: {} as never, jsDialogWatch: watch });
    assert.deepEqual(steps(), ["guard", `attach:${browserSession.CDP_PORT}`, "navigate", "forget"]);
  });
});

test("openFrozenPage without a watch is the order it always was", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openFrozenPage("http://127.0.0.1:1/page", diag, { app, frozenPage: {} as never });
    assert.deepEqual(steps(), ["guard", "navigate", "forget"]);
  });
});

const PAGE = "http://127.0.0.1:1/page";
const WATCHED = [`attach:${browserSession.CDP_PORT}`, "navigate", "forget"];

test("a frozen open whose history reset is refused is marked with the URL, and the capture goes on", opts, async () => {
  await withStandInBrowser(async (app) => {
    world.forgets = false;
    const opened = await openFrozenPage(PAGE, diag, { app, frozenPage: {} as never });
    assert.ok(opened.browser && opened.guard, "the browser and the guard are handed to the capture");
    assert.equal(marks.find((m) => m.event === "launchPageKeptInHistory")?.detail?.url, PAGE);
    assert.ok(!marks.some((m) => m.event === "browserClosed"));
  });
});

for (const [name, error] of [
  ["is refused", new Error("CDP listed no page target to navigate")],
  ["has no load event", new NavigationLoadTimeout("CDP: no Page.loadEventFired within 30000ms")],
] as const) {
  test(`a frozen navigation that ${name} fails the open and asks for no history reset`, opts, async () => {
    await withStandInBrowser(async (app) => {
      world.navigate = async () => { throw error; };
      await assert.rejects(() => openFrozenPage(PAGE, diag, { app, frozenPage: {} as never }), error);
      assert.equal(world.order.includes("forget"), false);
      assert.ok(world.order.includes("mark:browserClosed"), "the browser was closed");
    });
  });
}

test("a clean one-shot launch opens a blank page, attaches the watch, THEN navigates, and NVDA's buffer is refreshed", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openPage(PAGE, diag, { reuse: false, app, jsDialogWatch: watch });
    assert.deepEqual(steps(), WATCHED);
    assert.deepEqual(launchedUrls(), ["about:blank"]);
    await refreshBrowseBuffer(diag).catch(() => undefined);
    assert.ok(!marks.some((m) => m.event === "browseBufferFresh"), "the navigated window is not taken for a fresh one");
    assert.ok(marks.some((m) => m.event === "browseBufferRefreshed" || m.event === "browseBufferRefreshFailed"));
  });
});

test("a reusable launch opens a blank page and is watched before it navigates, as is the reused window after it", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openPage(PAGE, diag, { reuse: true, app, jsDialogWatch: watch });
    assert.deepEqual(steps(), ["launchReusable", ...WATCHED]);
    assert.ok(world.args.includes("--app=about:blank"), world.args.join(" "));

    world.order.length = 0;
    await openPage(PAGE, diag, { reuse: true, app, jsDialogWatch: watch });
    assert.deepEqual(steps(), WATCHED.filter((step) => step !== "forget"), "no launch, so no launch page to drop");
  });
});

test("with no known executable the fallback launch is blank and watched too", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openPage(PAGE, diag, { reuse: true, app: { ...app, id: "none", exes: () => [] }, jsDialogWatch: watch });
    assert.deepEqual(steps(), WATCHED);
    assert.deepEqual(launchedUrls(), ["about:blank"]);
  });
});

test("after a failed reusable launch the profile is ended, and the fallback is blank and watched", opts, async () => {
  await withStandInBrowser(async (app) => {
    world.launchFails = true;
    await openPage(PAGE, diag, { reuse: true, app: { ...app, id: "other" }, jsDialogWatch: watch });
    assert.deepEqual(steps(), ["launchReusable", ...WATCHED]);
    assert.deepEqual(launchedUrls(), ["about:blank"]);
    const failed = world.order.indexOf("mark:browserReuseLaunchFailed");
    const launched = world.order.indexOf("mark:browserLaunched");
    assert.ok(world.order.slice(failed, launched).includes("mark:profileProcessesEnded"), "the first process is ended before the second starts");
  });
});

test("a load event that does not come is marked, and the capture goes on", opts, async () => {
  await withStandInBrowser(async (app) => {
    world.navigate = async () => { throw new NavigationLoadTimeout("CDP: no Page.loadEventFired within 30000ms"); };
    const browser = await openPage(PAGE, diag, { reuse: false, app, jsDialogWatch: watch });
    assert.ok(browser, "the browser is handed to the capture's page checks");
    assert.equal(marks.find((m) => m.event === "pageLoadTimedOut")?.detail?.url, PAGE);
    assert.ok(!marks.some((m) => m.event === "browserClosed"));
  });
});

for (const [name, arrange] of [
  ["offers no page to navigate", () => { world.offersPage = false; }],
  ["refuses the navigation", () => { world.navigate = async () => { throw new Error("CDP listed no page target to navigate"); }; }],
] as const) {
  for (const reuse of [false, true]) {
    test(`a cold-launched browser that ${name} fails the capture and is closed (reuse: ${reuse})`, opts, async () => {
      await withStandInBrowser(async (app) => {
        arrange();
        // A different preset per case, so no reusable browser from an earlier test is taken for this cold launch.
        await assert.rejects(() => openPage(PAGE, diag, { reuse, app: { ...app, id: `closed-${name}-${reuse}` }, jsDialogWatch: watch }), /page (to|target)/);
        assert.ok(world.order.includes("mark:browserClosed") || world.order.includes("mark:browserQuit"), "the browser was closed");
      });
    });
  }
}

test("the watch's dialog fails the open at once, without waiting for the load event", opts, async () => {
  await withStandInBrowser(async (app) => {
    let dialog: (error: Error) => void = () => undefined;
    const failure = new Promise<never>((_resolve, reject) => { dialog = reject; });
    world.navigate = () => { dialog(captureFault(FAULT.PAGE_JS_DIALOG, "page opened a JavaScript alert dialog: hi")); return new Promise(() => undefined); };
    await assert.rejects(() => openPage(PAGE, diag, { reuse: false, app, jsDialogWatch: { ...watch, failure } }),
      (error: Error) => faultCode(error) === "page-js-dialog");
  });
});

test("the login diagnostic's control run still ends with no buffer refresh, though the launch navigated", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openPage(PAGE, diag, { reuse: false, app, jsDialogWatch: watch });
    loginMarkOverride({ diag, env: { A11Y_DIAG_SKIP_LOGIN_MARK: "1" } }).markNavigated?.();
    await refreshBrowseBuffer(diag);
    assert.ok(marks.some((m) => m.event === "browseBufferFresh"));
  });
});
