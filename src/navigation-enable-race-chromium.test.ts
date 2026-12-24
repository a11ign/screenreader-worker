/**
 * THE LOAD EVENT AND THE LANDING ADDRESS OF A NAVIGATION AWAY FROM A BUSY PAGE, against a real Chromium (A11-924).
 *
 * The page's renderer answers `Page.enable`; the browser process answers `Page.navigate`. While the old page's script holds its
 * main thread, sent together the new page commits before this socket is subscribed to page events, and what the browser says
 * about the navigation is never heard. The other site and the redirect are what made it show: the landing address was lost in
 * every run, the load event in most. One navigation per browser: a second one in the same browser did not reproduce the loss.
 * SKIPS, WITH ITS REASON, where no Chromium can start.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { rs } from "@rstest/core";

// Read by `browser-session.ts` as it is imported, so it is set before any import of it. Below Linux's ephemeral range.
rs.hoisted(() => { process.env.A11Y_CDP_PORT = String(10_000 + (process.pid % 10_000)); });

import { CDP_PORT, endCaptureUrls, lastResolvedPageUrl, navigateExisting } from "./browser-session.ts";
import { launch, SKIP } from "./js-dialog-chromium-harness.ts";

const BUSY_MS = 3_000;

/** `/busy` says it has begun and then holds its main thread; `/moved` redirects to `/landed`. */
async function site() {
  let begun: () => void = () => undefined;
  const busy = new Promise<void>((resolve) => { begun = resolve; });
  const server: Server = createServer((req, res) => {
    if (req.url === "/moved") { res.writeHead(302, { location: "/landed" }); res.end(); return; }
    if (req.url === "/begun") begun();
    res.writeHead(200, { "content-type": "text/html" });
    res.end(req.url === "/busy"
      ? `<h1>busy</h1><script>fetch("/begun").then(() => { const end = Date.now() + ${BUSY_MS}; while (Date.now() < end); });</script>`
      : "<h1>landed</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    // Two names that are two sites, so the navigation is one to another site.
    busyUrl: `http://localhost:${port}/busy`,
    movedUrl: `http://127.0.0.1:${port}/moved`,
    landedUrl: `http://127.0.0.1:${port}/landed`,
    busy,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

test("leaving a page that holds its main thread still hears the load event and where the redirect ended", { skip: SKIP, timeout: 90_000 }, async () => {
  const web = await site();
  const browser = await launch(web.busyUrl, CDP_PORT);
  try {
    await web.busy;
    // The reply to the page's fetch starts the loop; this puts the navigation inside it.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const outcome = await navigateExisting(web.movedUrl).then((r) => r, (e: Error) => e.message);
    assert.equal(lastResolvedPageUrl(), web.landedUrl);
    assert.deepEqual(outcome, { loadedBy: "load-event" });
  } finally {
    endCaptureUrls();
    await browser.stop();
    await web.close();
  }
});
