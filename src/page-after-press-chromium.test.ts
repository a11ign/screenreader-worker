// A11-1049: THE BROWSER'S SIGNAL over a real Chromium and the real browser-session (CDP): what moves the page's revision,
// and when the page says it is busy. SKIPS, WITH ITS REASON, where no Chromium is installed, as the A11-737 tests do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { rs } from "@rstest/core";

import { watchPageAfterPress } from "./page-after-press.ts";
import { connect, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 30_000 + ((process.pid + 7) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

const PAGES: Record<string, string> = {
  "/": `<title>Shop</title>
    <a id=go href=/about>About</a>
    <button id=timer onclick="setTimeout(() => document.querySelector('#status').textContent = 'Added', 100)">Add</button>
    <button id=nothing>Nothing</button>
    <button id=route onclick="history.pushState({}, '', '/routed')">Route</button>
    <button id=slow onclick="location.href = '/slow'">Slow</button>
    <button id=frame onclick="frames[0].location.href = '/about'">Frame</button>
    <p id=status role=status></p><iframe src=/inner></iframe>`,
  "/inner": "<p>inner</p>",
  "/about": "<title>About</title><h1>About</h1><script>setTimeout(() => document.querySelector('h1').textContent = 'About us', 200)</script>",
};

test("the watch sees a navigation, a change from a timer, a route change, and nothing for a press that does nothing", { skip: SKIP, timeout: 90_000 }, async () => {
  let held: ServerResponse | null = null;
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    if (req.url === "/slow") held = res; // answered when the test says so
    else res.end(PAGES[req.url ?? "/"] ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const home = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const browser = await launch("about:blank", world.port);
  try {
    const cdp = await connect(world.port);
    await cdp.send("Page.enable");
    const load = async () => {
      await cdp.send("Page.navigate", { url: home });
      await until("the page to load", 10_000, async () => (await cdp.evaluate("document.title + document.readyState")) === "Shopcomplete");
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
    const press = (id: string) => cdp.evaluate(`document.querySelector('#${id}').click()`);

    await load();
    let watch = await watchPageAfterPress();
    const before = await watch.read();
    assert.equal(before.busy, false);
    await press("nothing");
    await settle();
    assert.deepEqual(await watch.read(), before, "a press that changes nothing moves nothing");
    await press("frame");
    await settle();
    assert.deepEqual(await watch.read(), before, "a frame's own navigation is not the page's: our add-on's bufferChange covers it");
    await press("timer");
    await until("the timer's change", 5_000, async () => (await watch.read()).revision !== before.revision);
    watch.close();

    watch = await watchPageAfterPress();
    const atRoute = await watch.read();
    await press("route");
    await until("the route change", 5_000, async () => (await watch.read()).revision !== atRoute.revision);
    assert.equal((await watch.read()).busy, false, "a same-document route change loads nothing");
    watch.close();

    await load();
    watch = await watchPageAfterPress();
    const atLink = await watch.read();
    await press("go");
    await until("the new document", 5_000, async () => (await cdp.evaluate("document.title")) === "About");
    await until("the new document's own change", 5_000, async () => (await cdp.evaluate("document.querySelector('h1').textContent")) === "About us");
    const after = await watch.read();
    assert.equal(after.busy, false);
    assert.notEqual(after.revision, atLink.revision);
    assert.match(after.revision, /\|[1-9]\d*$/, "a change in the NEW document is counted: the watch went in before it was built");
    watch.close();

    await load();
    watch = await watchPageAfterPress();
    await press("slow");
    await until("the request", 5_000, async () => held !== null);
    assert.equal((await watch.read()).busy, true, "a navigation the server has not answered is under way");
    held!.end("<title>Slow</title><h1>Slow</h1>");
    await until("the load", 5_000, async () => !(await watch.read()).busy);
    watch.close();
    cdp.close();
  } finally {
    await browser.stop();
    server.closeAllConnections();
    server.close();
  }
});
