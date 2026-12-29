// A11-1120: A PAGE THAT GIVES NO REPLY AFTER THE LOAD LIMIT, AGAINST A REAL CHROMIUM. No speech claim. An endless script stands in
// for the silence: what the fleet's pages wait for is not this, and only the silence is shared. Skips, with its reason, where no
// Chromium can start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { freePort, launch, SKIP } from "./js-dialog-chromium-harness.ts";
import { FAULT, faultCode } from "./capture-faults.ts";

// `browser-session.ts` reads the DevTools port as it loads, so the port is chosen first.
const PORT = await freePort();
process.env.A11Y_CDP_PORT = String(PORT);
const { navigateExisting } = await import("./browser-session.ts");

const LOAD_LIMIT_MS = 3_000;
const OPTIONS = { skip: SKIP, timeout: 60_000 };

const page = (script: string) =>
  `<!doctype html><html lang=en><head><title>A page</title></head><body><h1>Heading</h1><script>${script}</script></body></html>`;

async function load(html: string): Promise<unknown> {
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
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

test("a page whose renderer gives no reply after the load limit never answered", OPTIONS, async () => {
  const outcome = await load(page("for (;;) {}"));
  assert.equal(faultCode(outcome), FAULT.PAGE_NEVER_ANSWERED, String(outcome));
  assert.match(String(outcome), /its document was reached, and then its renderer gave no reply/);
});

test("the same page without the endless script loads", OPTIONS, async () => {
  assert.deepEqual(await load(page("")), { loadedBy: "load-event" });
});
