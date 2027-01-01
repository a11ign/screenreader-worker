/**
 * A11-1112 IN A REAL CHROMIUM: the focus read says when a frame has the focus, same-origin or not, and the blur the
 * sweeps already use takes it back to the page's own document. No NVDA and no speech claim.
 * Skips, with its reason, where no Chromium starts.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { FOCUS_DESCRIPTOR_EXPRESSION, type FocusDescriptor } from "./browse-mode-guard.ts";
import { FOCUS_RESTORE_EXPRESSION } from "./browser-session.ts";
import { connect, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "focus-left-in-frame");
const INNER_FIELD = `<!doctype html><input id="q" autofocus>`;

/** The generated pages, and the pages the other cases make up, by path. */
async function serve(made: Record<string, (port: number) => string>) {
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0]!.slice(1);
    const port = (server.address() as AddressInfo).port;
    res.writeHead(200, { "content-type": "text/html" });
    res.end(made[path]?.(port) ?? readFileSync(join(FIXTURES, path)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: (path: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${path}`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

async function onPage(path: string, made: Record<string, (port: number) => string>, ready: string, work: (cdp: Cdp) => Promise<void>) {
  const pages = await serve(made);
  const browser = await launch(pages.url(path), undefined, ["--window-size=800,600"]);
  const cdp = await connect(browser.port);
  try {
    await until("the page to have its focus", 10_000, () => cdp.evaluate(ready));
    await work(cdp);
  } finally {
    cdp.close();
    await browser.stop();
    await pages.close();
  }
}

const read = async (cdp: Cdp) => await cdp.evaluate(FOCUS_DESCRIPTOR_EXPRESSION) as FocusDescriptor;
const IN_FRAME = "document.activeElement?.tagName === 'IFRAME'";

async function leavesTheFrame(cdp: Cdp) {
  assert.equal((await read(cdp))!.inFrame, true);
  await cdp.evaluate(FOCUS_RESTORE_EXPRESSION);
  const after = (await read(cdp))!;
  assert.deepEqual([after.inFrame, after.hasFocus], [false, true]);
}

const options = { timeout: 60_000 };
const browserTest = test.skipIf(Boolean(SKIP));

browserTest("frame.html: the same-origin frame takes the focus on load, on every load", options, async () => {
  const ready = `${IN_FRAME} && document.readyState === 'complete'`;
  await onPage("frame.html", {}, ready, async (cdp) => {
    await leavesTheFrame(cdp);
    await cdp.evaluate("window.beforeReload = true");
    await cdp.send("Page.reload");
    await until("the frame to take the focus again", 10_000, () => cdp.evaluate(`!window.beforeReload && ${ready}`));
    assert.equal((await read(cdp))!.inFrame, true);
  });
});

browserTest("a cross-origin frame with the focus", options, async () => {
  const outer = (port: number) => `<!doctype html><iframe src="http://localhost:${port}/inner" onload="this.focus()"></iframe>`;
  await onPage("outer", { outer, inner: () => "<p>elsewhere</p>" }, IN_FRAME, async (cdp) => {
    assert.equal((await read(cdp))!.crossOrigin, true);
    await leavesTheFrame(cdp);
  });
});

browserTest("a field inside a frame", options, async () => {
  const outer = () => `<!doctype html><iframe src="inner"></iframe>`;
  const ready = `${IN_FRAME} && document.querySelector('iframe').contentDocument.activeElement.id === 'q'`;
  await onPage("outer", { outer, inner: () => INNER_FIELD }, ready, async (cdp) => {
    assert.equal((await read(cdp))!.tag, "input");
    await leavesTheFrame(cdp);
  });
});

browserTest("a frame inside an open shadow root", options, async () => {
  const outer = () => `<!doctype html><div id="host"></div><script>
    const frame = document.createElement("iframe");
    frame.onload = () => frame.contentWindow.focus();
    frame.src = "inner";
    host.attachShadow({ mode: "open" }).append(frame);</script>`;
  const ready = "document.activeElement?.shadowRoot?.activeElement?.tagName === 'IFRAME'";
  await onPage("outer", { outer, inner: () => "<p>inside</p>" }, ready, leavesTheFrame);
});

browserTest("a page with no frame, and one whose frame does not have the focus, say no", options, async () => {
  await onPage("tab-bar.html", {}, "document.readyState === 'complete'", async (cdp) => {
    assert.equal((await read(cdp))!.inFrame, false);
  });
  const outer = () => `<!doctype html><button autofocus>Go</button><iframe src="inner"></iframe>`;
  await onPage("outer", { outer, inner: () => "<p>inside</p>" }, "document.readyState === 'complete'", async (cdp) => {
    assert.equal((await read(cdp))!.inFrame, false);
  });
});
