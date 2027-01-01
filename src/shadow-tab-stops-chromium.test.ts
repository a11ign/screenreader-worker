/**
 * A11-1244: TAB STOPS IN SHADOW ROOTS ARE COUNTED, against a real Chromium: what a shadow root holds and what `inert` takes
 * from it are the browser's to say. Skips, with its reason, where none can start.
 */
import assert from "node:assert/strict";

import { test } from "@rstest/core";

import { connect, freePort, launch, SKIP } from "./js-dialog-chromium-harness.ts";
import type { PageCheck } from "./shadow-tab-stops-chromium.types.ts";
import { reloadBeforeWalk } from "./walk-start-reload.ts";

/** `browser-session.ts` reads the DevTools port as it loads, so the port is chosen first. */
const PORT = await freePort();
process.env.A11Y_CDP_PORT = String(PORT);
const { tabbableCount, tabStopCount } = await import("./browser-session.ts");

const OPTIONS = { timeout: 60_000 };
const browserTest = test.skipIf(Boolean(SKIP));

/** `shadow(id, html)` puts `html` in an open shadow root of the element `id`, looked for in the document or in `within`. */
const SHADOW = "const shadow = (id, html, within = document) => { const root = within.getElementById(id).attachShadow({ mode: 'open' }); root.innerHTML = html; return root; };";

async function withBody(html: string, script: string, check: PageCheck) {
  const browser = await launch("about:blank", PORT);
  try {
    await onBuiltPage(browser.port, `document.body.innerHTML = ${JSON.stringify(html)}; (() => { ${SHADOW} ${script} })()`, check);
  } finally {
    await browser.stop();
  }
}

async function onBuiltPage(port: number, build: string, check: PageCheck) {
  const cdp = await connect(port);
  await cdp.evaluate(build);
  await check(cdp);
  cdp.close();
}

const done = async () => undefined;

const counts = async () => [await tabbableCount(), await tabStopCount()];

browserTest("controls in shadow roots, nested ones too, are counted", OPTIONS, async () => {
  await withBody("<div id=host></div>", "const outer = shadow('host', '<a href=#a>a</a><button>b</button><div id=inner></div>'); shadow('inner', '<input>', outer);",
    async () => assert.deepEqual(await counts(), [3, 3]));
});

browserTest("an inert host takes out the stops in its shadow root, however deep", OPTIONS, async () => {
  await withBody("<div inert><div id=host></div></div><a href=#x>x</a>", "const outer = shadow('host', '<button>b</button><div id=inner></div>'); shadow('inner', '<input>', outer);",
    async () => assert.equal(await tabStopCount(), 1));
});

browserTest("a page with no shadow root counts as it did", OPTIONS, async () => {
  await withBody("<a href=#a>a</a><button>b</button><button style='display:none'>c</button><div inert><input></div>", "",
    async () => assert.deepEqual(await counts(), [4, 2]));
});

browserTest("a light-DOM banner that goes away leaves a page with stops: not stayed empty, not bare", OPTIONS, async () => {
  await withBody("<button id=banner>Accept</button><div id=host></div>", "shadow('host', '<a href=#a>a</a>');", async (cdp) => {
    const atLoad = { count: await tabbableCount(), url: "u" };
    await cdp.evaluate("document.getElementById('banner').remove()");
    const record = await reloadBeforeWalk(atLoad, {
      tabbableCount, currentPageUrl: async () => "u", navigate: done, settle: done, prepare: done, calm: async () => ({ error: null }),
      installFocusListener: async () => ({ installed: true }), installDialogWatch: async () => ({ installed: true }),
      installPageWatch: done, refreshBuffer: done, sleep: done, now: () => 0,
    }, { force: true });
    assert.deepEqual([atLoad.count, record.afterReload, record.stayedEmpty ?? false], [2, 1, false]);
  });
});
