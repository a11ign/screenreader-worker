// FROZEN-PAGE MODE AGAINST A REAL CHROMIUM (A11-697): two runs of one frozen page through the guard and the
// preparation give the same page, the same blocked list, and the lazy section loaded in both.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, exactly as `auth-flow-cdp.test.ts` does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard } from "./frozen-page.ts";
import { launch, skipReason } from "./frozen-chromium.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "frozen-page");

const SKIP = await skipReason('frozen-page mode');

/** The fixture directory, served over HTTP; counts what the server saw so a leak to it is visible too. */
async function frozenCopy() {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    seen.push(path);
    const file = path === "/" ? "index.html" : path.slice(1);
    if (!/^[a-z.-]+$/.test(file) || !existsSync(join(FIXTURES, file))) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": file.endsWith(".json") ? "application/json" : file.endsWith(".js") ? "text/javascript" : "text/html" });
    res.end(readFileSync(join(FIXTURES, file)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    seen,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/** One capture's worth of the guard: launch, guard, navigate, prepare, read the page, close. */
async function runOnce(url: string, afterPrepare?: (browserPort: number) => Promise<void>) {
  const host = new URL(url).hostname;
  const browser = await launch(host);
  const marks: { event: string; detail?: Record<string, unknown> }[] = [];
  try {
    const guard = await openFrozenGuard({ port: browser.port, host, clock: DEFAULT_FROZEN_CLOCK, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const targets = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    let id = 0;
    const waiters = new Map<number, (value: { result?: { result?: { value?: unknown } } }) => void>();
    let loaded: () => void = () => undefined;
    const loadFired = new Promise<void>((resolve) => { loaded = resolve; });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === "Page.loadEventFired") loaded();
      if (message.id !== undefined) waiters.get(message.id)?.({ result: message.result });
    });
    const call = (method: string, params: object = {}) => new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
      id += 1; waiters.set(id, resolve); socket.send(JSON.stringify({ id, method, params }));
    });
    await call("Page.enable");
    await call("Page.navigate", { url });
    await loadFired;
    await guard.prepare();
    const text = (await call("Runtime.evaluate", { expression: "document.body.innerText", returnByValue: true })).result?.result?.value as string;
    const later = (await call("Runtime.evaluate", { expression: "Date.now()", returnByValue: true })).result?.result?.value as number;
    const pageUrl = (await call("Runtime.evaluate", { expression: "location.href", returnByValue: true })).result?.result?.value as string;
    await afterPrepare?.(browser.port);
    socket.close();
    await guard.close();
    return { text, later, marks, pageUrl };
  } finally {
    await browser.stop();
  }
}

test("two captures of one frozen page agree: same page text, same blocked list, lazy content loaded", { skip: SKIP, timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  try {
    const first = await runOnce(copy.url);
    const second = await runOnce(copy.url);
    assert.equal(first.text, second.text, "clock, randomness and lazy content must read the same on both captures");
    assert.match(first.text, /lazy content loaded/, "the scroll pass must bring the lazy section in");
    assert.match(first.text, /now=1796083200000 iso=2026-12-01T00:00:00.000Z/, "Date reads the frozen instant while the page loads");
    const blockedOf = (run: typeof first) => (run.marks.find((m) => m.event === "frozenPageBlocked")!.detail as { count: number; requests: unknown[] });
    assert.deepEqual(blockedOf(first), blockedOf(second));
    const byPath = (list: { path: string }[]) => [...list].sort((a, b) => a.path.localeCompare(b.path));
    assert.deepEqual(byPath(blockedOf(first).requests as { path: string }[]), [
      { origin: "http://10.255.255.1:81", path: "/beacon", type: "XHR" },
      { origin: "http://outside.example.invalid", path: "/tracker.gif", type: "Image" },
    ], "both outside requests (a host name and an IP literal) are blocked and listed, without their query strings");
    assert.equal(blockedOf(first).count, 2);
    assert.ok(first.later > 1796083200000, "after load the clock runs on: timers and debounces still see time pass");
    } finally {
    await copy.close();
  }
});

const blockedMark = (run: { marks: { event: string; detail?: Record<string, unknown> }[] }) => run.marks.find((m) => m.event === "frozenPageBlocked")!.detail as {
  count: number; requests: { origin: string; path: string; type: string }[];
  navigationsBlocked: { origin: string; path: string; frame: string }[]; targets: { attached: number; byType: Record<string, number> };
};

test("a frame and a worker reaching another host are blocked and counted, and no error page is left in the frame", { skip: SKIP, timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  try {
    const frameDocuments: string[] = [];
    const run = await runOnce(`${copy.url}cross-origin-frame.html`, async (port) => {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; url: string }[];
      // /json/list names the URL a frame was asked for; the document it holds is read from the frame itself.
      for (const t of targets.filter((x) => x.type === "iframe") as unknown as { webSocketDebuggerUrl: string }[]) {
        const frame = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((resolve) => frame.addEventListener("open", resolve, { once: true }));
        frameDocuments.push(await new Promise<string>((resolve) => {
          frame.addEventListener("message", (event) => resolve(String(JSON.parse(String(event.data)).result?.result?.value)), { once: true });
          frame.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "location.href", returnByValue: true } }));
        }));
        frame.close();
      }
    });
    const mark = blockedMark(run);
    const byPath = (path: string) => mark.requests.filter((r) => r.path === path);
    assert.equal(byPath("/frame.html").length, 1, "the foreign frame's document is blocked and counted");
    assert.equal(byPath("/from-worker.json").length, 1, "the worker's own fetch is blocked and counted, from the worker's session");
    assert.equal(byPath("/added.html").length, 1, "a frame a script adds is blocked and counted too");
    assert.equal(mark.count, 3);
    assert.ok(mark.targets.attached >= 1 && (mark.targets.byType.worker ?? 0) >= 1, `the worker target was attached: ${JSON.stringify(mark.targets)}`);
    assert.deepEqual(frameDocuments.filter((u) => u.startsWith("chrome-error:")), [], "no frame holds Chromium's error page");
  } finally {
    await copy.close();
  }
});

test("a page that sets top.location to another host stays on the frozen page, and the attempt is recorded", { skip: SKIP, timeout: 120_000 }, async () => {
  const copy = await frozenCopy();
  try {
    const run = await runOnce(`${copy.url}leaves-on-load.html`);
    const mark = blockedMark(run);
    assert.equal(run.pageUrl, `${copy.url}leaves-on-load.html`, "the top window never left the frozen page");
    assert.deepEqual(mark.navigationsBlocked, [{ origin: "http://other-b.test", path: "/away.html", frame: "top" }]);
    assert.equal(mark.count, 1);
    const idle = (run.marks.find((m) => m.event === "frozenPage")!.detail as { idle: { timedOut: boolean } }).idle;
    assert.equal(idle.timedOut, false, "a blocked navigation is not left in flight, so the network goes idle");
  } finally {
    await copy.close();
  }
});
