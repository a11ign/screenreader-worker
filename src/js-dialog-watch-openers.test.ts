/**
 * THE REAL PAGE OPENERS MEET THE DIALOG WATCH IN THE RIGHT ORDER (A11-737).
 *
 * `openPage` and `openFrozenPage` run for real (clean start, a launched stand-in executable). Only the DevTools side is
 * stubbed (`browser-session.ts`, the frozen guard), and every stub appends to one list, so the list IS the order the
 * watch is attached in relative to the launch, the guard and the navigation.
 */
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as browserSession from "./browser-session.ts" with { rstest: "importActual" };
import * as frozenPage from "./frozen-page.ts" with { rstest: "importActual" };
import * as captureWindow from "./capture-window.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => ({
  order: [] as string[], args: [] as string[], offersPage: true, forgets: true,
  navigate: null as null | (() => Promise<{ loadedBy: string }>),
  entries: [] as NavigationEntry[],
}));

rs.mock("./browser-session.ts", () => ({
  ...browserSession,
  navigationOutcome: async () => world.entries.shift() ?? null,
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  waitForPageTarget: async () => world.offersPage,
  forgetLaunchPage: async () => { world.order.push("forget"); return world.forgets; },
  navigateExisting: async () => { world.order.push("navigate"); return world.navigate ? world.navigate() : { loadedBy: "load" }; },
}));
rs.mock("./capture-window.ts", () => ({
  ...captureWindow,
  sizeCaptureWindow: async () => { world.order.push("size"); },
}));
rs.mock("./frozen-page.ts", () => ({
  ...frozenPage,
  openFrozenGuard: async () => { world.order.push("guard"); return { close: async () => undefined }; },
}));

import { assertPageWasServed, openFrozenPage, openPage, refreshBrowseBuffer } from "./capture-setup.ts";
import { loginMarkOverride } from "./capture-core.ts";
import { captureFault, FAULT, faultCode } from "./capture-faults.ts";
import { NavigationLoadTimeout } from "./navigation-load.ts";
import { BROWSERS } from "./browsers.ts";
import { HOLDING_PAGE } from "./capture-window-devtools.ts";
import type { NavigationEntry } from "./capture-window.types.ts";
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
  // The seed is made already (A11-1046), so what a case does to the browser is done to the capture's and not the seed's.
  mkdirSync(join(root, "profile", "seed", "unknown"), { recursive: true });
  const saved = process.env.A11Y_EDGE_PROFILE;
  process.env.A11Y_EDGE_PROFILE = join(root, "profile");
  world.order.length = 0;
  marks.length = 0;
  Object.assign(world, { args: [], offersPage: true, forgets: true, navigate: null });
  try { await run({ ...BROWSERS.edge, exes: () => [exe] }); }
  finally {
    if (saved === undefined) delete process.env.A11Y_EDGE_PROFILE; else process.env.A11Y_EDGE_PROFILE = saved;
    rmSync(root, { recursive: true, force: true });
  }
}
const opts = { timeout: 60_000 };
const browserTest = test.skipIf(process.platform === "win32");

browserTest("openFrozenPage opens the guard, then attaches the watch, THEN navigates", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openFrozenPage("http://127.0.0.1:1/page", diag, { app, frozenPage: {} as never, jsDialogWatch: watch });
    assert.deepEqual(steps(), ["size", "guard", `attach:${browserSession.CDP_PORT}`, "navigate", "forget"]);
  });
});

browserTest("openFrozenPage without a watch is the order it always was", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openFrozenPage("http://127.0.0.1:1/page", diag, { app, frozenPage: {} as never });
    assert.deepEqual(steps(), ["size", "guard", "navigate", "forget"]);
  });
});

const PAGE = "http://127.0.0.1:1/page";
const WATCHED = ["size", `attach:${browserSession.CDP_PORT}`, "navigate", "forget"];

browserTest("a frozen open whose history reset is refused is marked with the URL, and the capture goes on", opts, async () => {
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
  browserTest(`a frozen navigation that ${name} fails the open and asks for no history reset`, opts, async () => {
    await withStandInBrowser(async (app) => {
      world.navigate = async () => { throw error; };
      await assert.rejects(() => openFrozenPage(PAGE, diag, { app, frozenPage: {} as never }), error);
      assert.equal(world.order.includes("forget"), false);
      assert.ok(world.order.includes("mark:browserClosed"), "the browser was closed");
    });
  });
}

browserTest("a launch opens a blank page, attaches the watch, THEN navigates, and NVDA+F5 is not pressed", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openPage(PAGE, diag, { app, backend: "own", jsDialogWatch: watch });
    assert.deepEqual(steps(), WATCHED);
    assert.deepEqual(launchedUrls(), ["about:blank"]);
    await refreshBrowseBuffer(diag);
    assert.ok(marks.some((m) => m.event === "browseBufferFresh"), "the only earlier document is about:blank");
    assert.ok(!marks.some((m) => m.event === "browseBufferRefreshed" || m.event === "browseBufferRefreshFailed"));
  });
});

browserTest("the window is sized before the recorder, the watch and the page", opts, async () => {
  const recorder = { beforeNavigation: async () => { world.order.push("record"); }, finish: async () => undefined };
  for (const open of [
    (app: typeof BROWSERS.edge) => openPage(PAGE, diag, { app, jsDialogWatch: watch, recorder }),
    (app: typeof BROWSERS.edge) => openFrozenPage(PAGE, diag, { app, frozenPage: {} as never, jsDialogWatch: watch, recorder }),
  ]) {
    await withStandInBrowser(async (app) => {
      await open(app);
      assert.deepEqual(steps().filter((step) => step !== "guard"), ["size", "record", ...WATCHED.slice(1)]);
    });
  }
});

browserTest("with no known executable the fallback launch is blank and watched too", opts, async () => {
  await withStandInBrowser(async (app) => {
    // The edge preset, so its profile is under the test's own folder.
    await openPage(PAGE, diag, { app: { ...app, exes: () => [] }, jsDialogWatch: watch });
    assert.deepEqual(steps(), WATCHED);
    assert.deepEqual(launchedUrls(), ["about:blank"]);
  });
});

browserTest("a load event that does not come is marked, and the capture goes on", opts, async () => {
  await withStandInBrowser(async (app) => {
    world.navigate = async () => { throw new NavigationLoadTimeout("CDP: no Page.loadEventFired within 30000ms"); };
    const browser = await openPage(PAGE, diag, { app, jsDialogWatch: watch });
    assert.ok(browser, "the browser is handed to the capture's page checks");
    assert.equal(marks.find((m) => m.event === "pageLoadTimedOut")?.detail?.url, PAGE);
    assert.ok(!marks.some((m) => m.event === "browserClosed"));
  });
});

browserTest("a page that never drew fails the open, and its browser is closed (A11-1073)", opts, async () => {
  await withStandInBrowser(async (app) => {
    world.navigate = async () => { throw captureFault(FAULT.PAGE_NEVER_DREW, "the page never drew"); };
    await assert.rejects(() => openPage(PAGE, diag, { app, jsDialogWatch: watch }), (error: Error) => faultCode(error) === "page-never-drew");
    assert.ok(world.order.includes("mark:browserClosed") || world.order.includes("mark:browserQuit"), "the browser was closed");
    assert.ok(!marks.some((m) => m.event === "pageLoadTimedOut"));
  });
});

for (const [name, arrange] of [
  ["offers no page to navigate", () => { world.offersPage = false; }],
  ["refuses the navigation", () => { world.navigate = async () => { throw new Error("CDP listed no page target to navigate"); }; }],
] as const) {
  browserTest(`a launched browser that ${name} fails the capture and is closed`, opts, async () => {
    await withStandInBrowser(async (app) => {
      arrange();
      await assert.rejects(() => openPage(PAGE, diag, { app, jsDialogWatch: watch }), /page (to|target)/);
      assert.ok(world.order.includes("mark:browserClosed") || world.order.includes("mark:browserQuit"), "the browser was closed");
    });
  });
}

browserTest("the watch's dialog fails the open at once, without waiting for the load event", opts, async () => {
  await withStandInBrowser(async (app) => {
    let dialog: (error: Error) => void = () => undefined;
    const failure = new Promise<never>((_resolve, reject) => { dialog = reject; });
    world.navigate = () => { dialog(captureFault(FAULT.PAGE_JS_DIALOG, "page opened a JavaScript alert dialog: hi")); return new Promise(() => undefined); };
    await assert.rejects(() => openPage(PAGE, diag, { app, jsDialogWatch: { ...watch, failure } }),
      (error: Error) => faultCode(error) === "page-js-dialog");
  });
});

browserTest("the login diagnostic's control run still ends with no buffer refresh, though the launch navigated", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openPage(PAGE, diag, { app, jsDialogWatch: watch });
    loginMarkOverride({ diag, env: { A11Y_DIAG_SKIP_LOGIN_MARK: "1" } }).markNavigated?.();
    await refreshBrowseBuffer(diag);
    assert.ok(marks.some((m) => m.event === "browseBufferFresh"));
  });
});

test("the holding page's own entry is not judged as the site's answer", async () => {
  marks.length = 0;
  world.entries = [{ url: HOLDING_PAGE, status: 200, responseEnd: 5 }, { url: PAGE, status: 200, responseEnd: 9 }];
  await assertPageWasServed(PAGE, diag);
  const served = marks.find((m) => m.event === "pageServed")?.detail;
  assert.deepEqual([served?.polls, served?.url], [2, PAGE]);
});
