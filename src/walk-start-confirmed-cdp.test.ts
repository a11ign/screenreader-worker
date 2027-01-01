/**
 * The count a confirmed start reads, against a real Chromium and no reader (A11-1220): the worker's own focus read and count over a page with
 * late content, a footer and a dialog that keeps Tab. SKIPS, WITH ITS REASON, where no Chromium can start.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { rs } from "@rstest/core";

rs.hoisted(() => { process.env.A11Y_CDP_PORT = String(20_000 + (process.pid % 10_000)); });

import {
  CDP_PORT, endCaptureUrls, focusedElementIdentity, openPageSession, readTabStopsBefore, setExpectedPageUrl, tabbableCount,
} from "./browser-session.ts";
import { launch, SKIP } from "./js-dialog-chromium-harness.ts";
import type { Evaluate, UseFixture } from "./walk-start-confirmed-cdp.types.ts";

const PAGE = readFileSync(join(import.meta.dirname, "fixtures", "walk-start", "late-content-and-trap.html"));

async function onFixture(lateMs: number, use: UseFixture) {
  const site = await serveFixture();
  try {
    await inBrowser(`${site.url}?lateMs=${lateMs}`, use);
  } finally {
    await site.close();
  }
}

async function serveFixture() {
  const server: Server = createServer((_request, response) => { response.writeHead(200, { "content-type": "text/html" }); response.end(PAGE); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close };
}

async function inBrowser(url: string, use: UseFixture) {
  const browser = await launch(url, CDP_PORT);
  try {
    setExpectedPageUrl(url);
    await inSession(use);
  } finally {
    endCaptureUrls();
    await browser.stop();
  }
}

async function inSession(use: UseFixture) {
  const session = await openPageSession();
  try {
    await use(async (expression) => {
      const reply = await session.send("Runtime.evaluate", { expression, returnByValue: true });
      return reply.result?.value;
    });
  } finally {
    session.close();
  }
}

async function countReaches(wanted: number) {
  const deadline = Date.now() + 30_000;
  while (await tabbableCount() !== wanted && Date.now() < deadline) await sleep(100);
  return tabbableCount();
}

async function stopsBeforeFocused(evaluate: Evaluate, focus: string) {
  await evaluate(focus);
  const { identity } = await focusedElementIdentity();
  return readTabStopsBefore(identity);
}

test("the fixture counts fewer stops on its first load than after a reload", { skip: SKIP, timeout: 90_000 }, async () => {
  await onFixture(1_500, async (evaluate) => {
    assert.equal(await countReaches(18), 18, "as the first load settles");
    assert.equal(await countReaches(178), 178, "once the late links are in");
    await evaluate("location.reload()");
    assert.equal(await countReaches(178), 178, "a later load holds them at once");
  });
});

test("the stops before the first stop, a footer link and a dialog button; none for a place that is no stop", { skip: SKIP, timeout: 90_000 }, async () => {
  await onFixture(0, async (evaluate) => {
    await countReaches(178);
    const before = (id: string) => stopsBeforeFocused(evaluate, `document.getElementById("${id}").focus()`);
    assert.equal(await before("skip"), 0);
    assert.equal(await before("footer-link"), 173);
    assert.equal(await before("close"), 175);
    assert.equal(await stopsBeforeFocused(evaluate, "document.activeElement.blur()"), null);
    assert.equal(await readTabStopsBefore("0|5"), null, "an element in a frame");
    await evaluate(`document.body.prepend(document.createElement("div")); document.body.firstChild.attachShadow({ mode: "open" }).innerHTML = "<a href=#x>In a shadow root</a>"`);
    assert.equal(await before("skip"), null, "a stop the count cannot see may come before it");
    assert.equal(await before("footer-link"), 173, "a count above none stands");
  });
});
