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
import { rs } from "@rstest/core";
import * as browserSession from "./browser-session.ts" with { rstest: "importActual" };
import * as frozenPage from "./frozen-page.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => ({ order: [] as string[] }));

rs.mock("./browser-session.ts", () => ({
  ...browserSession,
  browserAlive: async () => true,
  launchReusable: async () => { world.order.push("launchReusable"); return { kill: () => true }; },
  navigateExisting: async () => { world.order.push("navigate"); return { loadedBy: "load" }; },
}));
rs.mock("./frozen-page.ts", () => ({
  ...frozenPage,
  openFrozenGuard: async () => { world.order.push("guard"); return { close: async () => undefined }; },
}));

import { openFrozenPage, openPage } from "./capture-setup.ts";
import { BROWSERS } from "./browsers.ts";
import type { JsDialogWatch } from "./js-dialog-watch.ts";

const watch = { attach: async (port: number) => { world.order.push(`attach:${port}`); } } as unknown as JsDialogWatch;
const diag = { mark: (event: string) => { world.order.push(`mark:${event}`); } } as never;
const steps = () => world.order.filter((step) => !step.startsWith("mark:"));

async function withStandInBrowser(run: (app: typeof BROWSERS.edge) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "a11-737-openers-"));
  const exe = join(root, "browser.sh");
  writeFileSync(exe, "#!/bin/sh\nexit 0\n");
  chmodSync(exe, 0o755);
  const saved = process.env.A11Y_EDGE_PROFILE;
  process.env.A11Y_EDGE_PROFILE = join(root, "profile");
  world.order.length = 0;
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
    assert.deepEqual(steps(), ["guard", `attach:${browserSession.CDP_PORT}`, "navigate"]);
  });
});

test("openFrozenPage without a watch is the order it always was", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openFrozenPage("http://127.0.0.1:1/page", diag, { app, frozenPage: {} as never });
    assert.deepEqual(steps(), ["guard", "navigate"]);
  });
});

test("openPage cold-launches, THEN attaches; a reused window is attached BEFORE it navigates", opts, async () => {
  await withStandInBrowser(async (app) => {
    await openPage("http://127.0.0.1:1/page", diag, { reuse: false, app, jsDialogWatch: watch });
    assert.deepEqual(steps(), [`attach:${browserSession.CDP_PORT}`], "a one-shot launch attaches once, after it");
    assert.ok(world.order.indexOf("mark:browserLaunched") < world.order.indexOf(`attach:${browserSession.CDP_PORT}`), "the launch came first");

    world.order.length = 0;
    await openPage("http://127.0.0.1:1/page", diag, { reuse: true, app, jsDialogWatch: watch });
    assert.deepEqual(steps(), ["launchReusable", `attach:${browserSession.CDP_PORT}`], "a reusable launch attaches after it");

    world.order.length = 0;
    await openPage("http://127.0.0.1:1/page", diag, { reuse: true, app, jsDialogWatch: watch });
    assert.deepEqual(steps(), [`attach:${browserSession.CDP_PORT}`, "navigate"], "a reused window is watched before it navigates");
  });
});
