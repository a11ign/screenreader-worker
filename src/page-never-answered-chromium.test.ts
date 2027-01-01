// A11-1120: A PAGE THAT NEVER ANSWERS, AGAINST A REAL CHROMIUM. No speech claim. `Page.crash` from a second client stands in for
// the CHECK the fleet's pages hit (docs/page-never-answered-a11-1120.md), and an endless script for any other silence. Skips,
// with its reason, where no Chromium can start.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { freePort, launch, SKIP } from "./js-dialog-chromium-harness.ts";
import { advanceUntil, useRealClock, useStandInClock } from "./stand-in-clock.ts";
import { FAULT, faultCode } from "./capture-faults.ts";

// `browser-session.ts` reads the DevTools port as it loads, so the port is chosen first.
const PORT = await freePort();
process.env.A11Y_CDP_PORT = String(PORT);
const { navigateExisting } = await import("./browser-session.ts");

const LOAD_LIMIT_MS = 3_000;
const OPTIONS = { timeout: 60_000 };
const browserTest = test.skipIf(Boolean(SKIP));

const page = (script: string) =>
  `<!doctype html><html lang=en><head><title>A page</title></head><body><h1>Heading</h1><script>${script}</script></body></html>`;

/** Ends the renderer of the tab being loaded, as a failed CHECK in it does. */
async function crashTheTab() {
  const targets = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  socket.send(JSON.stringify({ id: 1, method: "Page.crash" }));
}

/** `whenPictureAsked` runs once the page asks for `/held.png`, which is never answered. */
async function load(html: string, whenPictureAsked: () => unknown = () => undefined): Promise<unknown> {
  const server = createServer((req, res) => {
    if (req.url === "/held.png") void whenPictureAsked();
    else res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await launch("about:blank", PORT);
  try {
    return await navigateExisting(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, LOAD_LIMIT_MS).catch((e: unknown) => e);
  } finally {
    await browser.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
  }
}

browserTest("a page whose renderer gives no reply after the load limit never answered", OPTIONS, async () => {
  let asked!: () => void;
  const reached = new Promise<void>((resolve) => { asked = resolve; });
  // The load limit and the read's bound are 8 s: the clock stands in, and is moved over them once the page is there.
  useStandInClock("real-pace");
  let outcome: unknown;
  try {
    const loading = load(`${page("")}<img src=/held.png alt=""><script>for (;;) {}</script>`, asked);
    await reached;
    outcome = await advanceUntil(loading);
  } finally {
    useRealClock();
  }
  assert.equal(faultCode(outcome), FAULT.PAGE_NEVER_ANSWERED, String(outcome));
  assert.match(String(outcome), /its document was reached, and then its renderer gave no reply/);
});

browserTest("a page whose renderer crashes while it loads is refused then, not at the load limit", OPTIONS, async () => {
  const startedAt = Date.now();
  const outcome = await load(`${page("")}<img src=/held.png alt="">`, crashTheTab);
  assert.equal(faultCode(outcome), FAULT.PAGE_NEVER_ANSWERED, String(outcome));
  assert.match(String(outcome), /its renderer crashed while it loaded/);
  assert.ok(Date.now() - startedAt < LOAD_LIMIT_MS, "before the load limit");
});

browserTest("the same page without the endless script loads", OPTIONS, async () => {
  assert.deepEqual(await load(page("")), { loadedBy: "load-event" });
});
