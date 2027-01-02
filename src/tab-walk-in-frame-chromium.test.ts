/**
 * The Tab walk where the first stop is in a frame, against a real Chromium and no reader (A11-1275): real Tab presses and the
 * worker's own focus read, count and walk. Full Chromium with `--site-per-process`, so that a frame of another site is in
 * another process. SKIPS, WITH ITS REASON, where no such Chromium can start.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join } from "node:path";

import { afterAll, test } from "@rstest/core";

import { CDP_PORT, endCaptureUrls, focusedElementIdentity, readTabStopsBefore, setExpectedPageUrl } from "./browser-session.ts";
import { type Cdp, connect, fullChromiumPath, launch, SKIP, targetsOf, until } from "./js-dialog-chromium-harness.ts";
import { nextWalkStep, runTabWalk, type WalkSeams, type WalkState } from "./tab-walk.ts";
import type { CursorToTop, FrameCase, UsePage } from "./tab-walk-in-frame-chromium.types.ts";

const FOLDER = join(import.meta.dirname, "fixtures", "tab-walk-in-frame");
const OPTIONS = { timeout: 90_000 };

/** The fixtures under two names that are two sites. */
const server: Server = createServer((request, response) => {
  const name = basename(new URL(request.url ?? "/", "http://fixture").pathname);
  const file = join(FOLDER, name || "page.html");
  response.writeHead(existsSync(file) ? 200 : 404, { "content-type": "text/html" });
  response.end(existsSync(file) ? readFileSync(file) : "");
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const { port: sitePort } = server.address() as AddressInfo;
const SITE = `http://127.0.0.1:${sitePort}/`;
const OTHER_SITE = `http://localhost:${sitePort}/`;

/** One browser for the file: a second one on the same port can find the port still held by the one just ended. */
const CHROMIUM = await fullChromiumPath();
const browserTest = test.skipIf(Boolean(SKIP) || !CHROMIUM);
const BROWSER = SKIP || !CHROMIUM ? null : await launch(SITE, CDP_PORT, ["--site-per-process"], CHROMIUM);
const PAGE = BROWSER ? await connect(CDP_PORT) : null;

afterAll(async () => {
  endCaptureUrls();
  PAGE?.close();
  await BROWSER?.stop();
  await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
});

const CROSS_SITE: FrameCase = { name: "a frame of another site", query: { frame: `${OTHER_SITE}inner.html` }, otherProcess: true };
const CLOSED_ROOT: FrameCase = { name: "a frame in a closed shadow root", query: { closed: "1" }, otherProcess: false };
const CASES: FrameCase[] = [
  CROSS_SITE,
  CLOSED_ROOT,
  { name: "a frame in a closed shadow root, of another site", query: { closed: "1", frame: `${OTHER_SITE}inner.html` }, otherProcess: true },
  { name: "a frame on the same site", query: {}, otherProcess: false },
  { name: "a sandboxed frame of the page's own site", query: { sandbox: "1" }, otherProcess: true },
  { name: "an object that holds a document, in a frame of another site", query: { frame: `${OTHER_SITE}object.html` }, otherProcess: true },
  { name: "an embed that holds a document, in a frame of another site", query: { frame: `${OTHER_SITE}object.html?as=embed` }, otherProcess: true },
  { name: "a frame in a frame, across sites", query: { frame: `${OTHER_SITE}outer.html?inner=${SITE}inner.html` }, otherProcess: true },
];

/** Loads the page of `query` anew, waits until its framed buttons can take focus, and hands it to `use`. */
async function onPage(query: Record<string, string>, use: UsePage) {
  assert.ok(PAGE, "no browser was started");
  const url = `${SITE}?${new URLSearchParams({ ...query, load: String(performance.now()) })}`;
  setExpectedPageUrl(url);
  await PAGE.send("Page.navigate", { url });
  await until("the page", 30_000, async () => (await PAGE.evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`)) === true);
  await use(PAGE);
}

/** The identities of `presses` Tabs from the top of `cdp`'s page. */
async function visit(cdp: Cdp, presses: number) {
  await toTop(cdp);
  const identities: (string | null)[] = [];
  for (let press = 0; press < presses; press += 1) identities.push(await identityAfterTab(cdp));
  return identities;
}

/** The identity of where one Tab of `cdp`'s page lands. */
async function identityAfterTab(cdp: Cdp) {
  await pressTab(cdp);
  const { identity } = await focusedElementIdentity();
  return identity;
}

/** One Tab, as a key press of `cdp`'s page. */
async function pressTab(cdp: Cdp) {
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
}

/** Puts `cdp`'s page back to before its first tab stop. */
async function toTop(cdp: Cdp) {
  await cdp.evaluate(`document.activeElement?.blur(); document.body.tabIndex = -1; document.body.focus(); document.body.removeAttribute("tabindex")`);
  return "";
}

/** The walk over `cdp`'s page as the worker makes it, its start set by `cursorToTop`; each phrase is a number, so only identities end it. */
function seams(cdp: Cdp, cursorToTop: CursorToTop): WalkSeams {
  let presses = 0;
  const press = async (state: WalkState) => {
    await pressTab(cdp);
    const phrase = `stop ${presses += 1}`;
    return { ...nextWalkStep(state, { phrase, ...(await focusedElementIdentity()) }), phrase };
  };
  return {
    press, now: Date.now,
    startAtDocument: async () => ({ reset: null, heldBefore: null, heldAfter: null }),
    restartAtDocumentStart: async () => undefined,
    firstStopRead: async () => null,
    confirmLeftPage: async () => ({ tabbableAfter: null, focus: null }),
    retryFromLastStop: press,
    confirmStart: { cursorToTop, tabStopsBefore: readTabStopsBefore },
  };
}

for (const { name, query, otherProcess } of CASES) {
  browserTest(`every stop in ${name} has an identity of its own, the same on a second visit`, OPTIONS, async () => {
    await onPage(query, async (cdp) => {
      const first = await visit(cdp, 2);
      for (const identity of first) assert.match(identity ?? "", /^\|[\d>]+(\/[^|/]+\|[\d>]+)+$/);
      assert.notEqual(first[0], first[1]);
      assert.deepEqual(await visit(cdp, 2), first);
      const targets = await targetsOf(CDP_PORT);
      if (otherProcess) assert.ok(targets.some(({ type }) => type === "iframe"), "no frame is in a process of its own");
    });
  });
}

for (const { name, query } of [CROSS_SITE, CLOSED_ROOT]) {
  browserTest(`a walk that confirms its start does so on the first button of ${name}, in two tries`, OPTIONS, async () => {
    await onPage(query, async (cdp) => {
      const visited = await visit(cdp, 1);
      const firstButton = visited[0];
      const walk = await runTabWalk(seams(cdp, () => toTop(cdp)), Date.now() + 60_000, 2);
      assert.equal(walk.startConfirmed?.confirmed, true);
      assert.equal(walk.startConfirmed?.tries.length, 2);
      assert.equal(walk.state.identities[0], firstButton);
    });
  });
}

browserTest("a try that lands on the frame's second button is not confirmed by the frame: the walk begins at its first", OPTIONS, async () => {
  await onPage(CROSS_SITE.query, async (cdp) => {
    const visited = await visit(cdp, 1);
      const firstButton = visited[0];
    let tries = 0;
    const leavesCursorOnFirstButtonOnce = async () => {
      await toTop(cdp);
      if ((tries += 1) === 1) await pressTab(cdp);
      return "";
    };
    const walk = await runTabWalk(seams(cdp, leavesCursorOnFirstButtonOnce), Date.now() + 60_000, 2);
    assert.equal(walk.startConfirmed?.confirmed, true);
    assert.equal(walk.startConfirmed?.tries.length, 3);
    assert.equal(walk.state.identities[0], firstButton);
  });
});

/** The page goes round by its own key handler: Chromium's own wrap passes through the browser's controls. */
const GO_ROUND_BY_ITS_OWN_HANDLER = `document.getElementById("after").addEventListener("keydown", (event) => {
  if (event.key !== "Tab") return;
  event.preventDefault();
  document.querySelector("iframe").focus(); })`;

browserTest("a walk that begins in a frame and goes round ends cycled after one lap", OPTIONS, async () => {
  await onPage({}, async (cdp) => {
    await cdp.evaluate(GO_ROUND_BY_ITS_OWN_HANDLER);
    await toTop(cdp);
    const walk = await runTabWalk(seams(cdp, () => toTop(cdp)), Date.now() + 60_000, 12);
    assert.equal(walk.stop, "cycled");
    assert.equal(new Set(walk.state.identities).size, walk.state.identities.length, walk.state.identities.join(" "));
  });
});

browserTest("with `lateMs` the fixture adds links after its load, and holds them at once on the next, so that a capture reloads it", OPTIONS, async () => {
  await onPage({ sandbox: "1", lateMs: "500" }, async (cdp) => {
    const links = () => cdp.evaluate("document.links.length");
    assert.equal(await links(), 1, "as loaded");
    await until("the late links", 10_000, async () => await links() === 21);
    await cdp.evaluate("location.reload()");
    await until("the reloaded page", 10_000, async () => (await cdp.evaluate(`performance.getEntriesByType("navigation")[0].type === "reload" && document.readyState === "complete"`)) === true);
    assert.equal(await links(), 21, "a later load");
  });
});
