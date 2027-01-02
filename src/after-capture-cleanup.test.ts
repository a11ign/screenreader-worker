/**
 * After ANY capture ends the worker closes the capture's tabs, and ends the browser if it is over the limit or
 * its capture was abandoned (A11-650, Fix 1).
 *
 * The seams are injected, so no Edge is needed. WHICH HALF IS PROVED: the decisions (`createBrowserGuard`), the
 * CDP calls (`closeSurplusTabs`, against a stub endpoint) and the WIRING, read off `server.ts` as
 * `busy-claim.test.ts` does because `server.ts` needs guidepup. That a real Edge exits is the fleet's reading.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBrowserGuard } from "./browser-guard.ts";
import { createBrowserMemoryWatch, type BrowserProcess } from "./browser-memory.ts";
import { closeSurplusTabs } from "./browser-session.ts";

const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");

function rig(processes: BrowserProcess[], options: { tabsThrow?: boolean } = {}) {
  const calls: string[] = [];
  const marks: { event: string; info?: Record<string, unknown> }[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => ({ ok: true, processes, programs: [] }) }),
    closeTabs: async () => { calls.push("closeTabs"); if (options.tabsThrow) throw new Error("browser gone"); },
    endBrowser: async () => { calls.push("endBrowser"); },
    killStrays: async () => { calls.push("killStrays"); },
    freeMemoryMb: () => 6000, workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 0, log: () => undefined,
    mark: (event, info) => marks.push({ event, info }),
  });
  return { guard, calls, marks };
}

const small: BrowserProcess[] = [{ pid: 1, type: "browser", mb: 300 }, { pid: 2, type: "renderer", mb: 700 }];
const leaked: BrowserProcess[] = [...small, { pid: 3, type: "renderer", mb: 5300 }];

test("after a normal capture the tabs are closed and the guard ends no browser", async () => {
  const { guard, calls, marks } = rig(small);
  await guard.afterCapture({ abandoned: false });
  assert.deepEqual(calls, ["closeTabs"]);
  assert.deepEqual(marks, []);
});

test("after a capture whose renderer is over the limit the browser is ended, and the mark names it", async () => {
  const { guard, calls, marks } = rig(leaked);
  await guard.afterCapture({ abandoned: false });
  assert.deepEqual(calls, ["closeTabs", "endBrowser"]);
  assert.equal(marks[0].event, "browserEnded");
  assert.deepEqual([marks[0].info?.processType, marks[0].info?.pid, marks[0].info?.mb], ["renderer", 3, 5300]);
});

test("an abandoned capture ends the browser even when no process is over the limit", async () => {
  const { guard, calls, marks } = rig(small);
  await guard.afterCapture({ abandoned: true });
  assert.deepEqual(calls, ["endBrowser"], "its orphan is still driving the browser, so closing tabs is not enough");
  assert.equal(marks[0].event, "browserEnded");
});

test("a browser that will not answer for its tabs is still checked and ended when over the limit", async () => {
  const { guard, calls } = rig(leaked, { tabsThrow: true });
  await guard.afterCapture({ abandoned: false });
  assert.deepEqual(calls, ["closeTabs", "endBrowser"]);
});

test("closeSurplusTabs closes every page target but the first, and never a service worker or the browser", async () => {
  const closed: string[] = [];
  const fetchImpl = (async (url: string) => {
    if (url.endsWith("/json/list")) {
      return new Response(JSON.stringify([
        { id: "keep", type: "page", webSocketDebuggerUrl: "ws://x/keep" }, { id: "popup", type: "page", webSocketDebuggerUrl: "ws://x/popup" },
        { id: "sw", type: "service_worker" }, { id: "second", type: "page", webSocketDebuggerUrl: "ws://x/second" },
      ]));
    }
    closed.push(url.split("/json/close/")[1]);
    return new Response("Target is closing");
  }) as unknown as typeof fetch;
  assert.equal(await closeSurplusTabs({ fetchImpl }), 2);
  assert.deepEqual(closed.sort(), ["popup", "second"]);
});

test("wiring: runCapture starts the cleanup without holding busy, and the next request waits for it instead of being refused", () => {
  const run = /async function runCapture\([\s\S]*?\n}\n/.exec(server)?.[0] ?? "";
  assert.ok(run, "runCapture not found; this scan is broken, not passing");
  assert.match(run.slice(run.lastIndexOf("} finally {")), /await freeWorkerAfterCapture\(/, "the finally releases busy through freeWorkerAfterCapture");
  // A11-691: the cleanup and the release now run in `createWorkerRelease`; its ordering is tested at runtime in
  // `abandoned-capture.test.ts`. Here: the server's collaborator starts the cleanup, and does not await it.
  assert.match(server, /endBrowser: \(abandoned\) => \{\s*cleaning = browserGuard\.afterCapture\(\{ abandoned \}\)/);
  assert.doesNotMatch(server, /await browserGuard\.afterCapture/, "awaiting it here would 429 the next case for seconds");
  const accept = /function acceptCaptureRequest\([\s\S]*?\n}\n/.exec(server)?.[0] ?? "";
  assert.match(accept, /await cleaning;[\s\S]*recoverLowMemory/, "the next request waits for the cleanup before recovering or capturing");
  assert.match(run, /FAULT\.HARD_TIMEOUT[\s\S]*FAULT\.RENDERER_OVER_LIMIT|isAbandonment\(e\)/, "abandonment is keyed on fault codes");
});

test("wiring: the next start is made inside the cleanup a request waits for, and not after an abandoned capture", () => {
  assert.match(server, /cleaning = browserGuard\.afterCapture\(\{ abandoned \}\)[\s\S]{0,600}?abandoned \? endPreparedStart\("abandoned capture"\) : prepareNextStart\(\)[\s\S]{0,200}?cleaning = null/);
});

test("wiring: an abandoned capture's orphan neither retries nor leaves NVDA running", () => {
  // A11-691: the fault list moved to `abandoned-capture.ts`, where `abandoned-capture.test.ts` runs it.
  assert.match(server, /import \{[^}]*isAbandonment[^}]*\} from "\.\/abandoned-capture\.ts"/);
  // A11-1161: stopped, and only then forgotten: a forgotten NVDA is one the stop leaves running (`box-errors-capture.test.ts` runs it).
  assert.match(server, /if \(isAbandonment\(error\)\) \{[\s\S]{0,300}?await shutdownScreenReader\(\)[\s\S]{0,300}?forgetScreenReader\(\);\n\}/, "recoverFromFailure stops NVDA for both faults");
  assert.match(server, /abandoned\?\.aborted \|\| !isLocallyRecoverable\(error\)/, "the orphan is not retried");
});

test("closeSurplusTabs keeps the first USABLE page: not devtools, and one with a websocket URL", async () => {
  const closed: string[] = [];
  const ws = "ws://127.0.0.1:9222/devtools/page/";
  const fetchImpl = (async (url: string) => {
    if (url.endsWith("/json/list")) {
      return new Response(JSON.stringify([
        { id: "dt", type: "page", url: "devtools://devtools/x", webSocketDebuggerUrl: ws + "dt" },
        { id: "nosocket", type: "page", url: "http://z/" }, // another client holds it: nothing can attach
        { id: "real", type: "page", url: "http://a/", webSocketDebuggerUrl: ws + "real" },
        { id: "popup", type: "page", url: "http://b/", webSocketDebuggerUrl: ws + "popup" },
      ]));
    }
    closed.push(url.split("/json/close/")[1]);
    return new Response("");
  }) as unknown as typeof fetch;
  await closeSurplusTabs({ fetchImpl });
  assert.deepEqual(closed, ["popup"], "`real` is kept; the unusable ones are not counted as the window");
});

test("the leaked page is recorded as a fixture, with what could not be read said so and `reproduced` null", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/leaked-renderer-page.json", import.meta.url), "utf8"));
  assert.equal(fixture.job, "fj-20261217T081434Z-331513");
  assert.equal(fixture.box, "a11y-worker-12");
  assert.match(fixture.page, /:18125\//);
  assert.equal(fixture.reproduced, null, "a prediction never fills an evidence field");
  assert.ok(fixture.why, "a field it could not fill carries the reason");
});

test("wiring: an abandoned capture's late unwind cannot taskkill the next capture's browser", () => {
  const setup = readFileSync(new URL("./capture-setup.ts", import.meta.url), "utf8");
  const stop = /export async function stopAndCleanup\([\s\S]*?\n}\n/.exec(setup)?.[0] ?? "";
  assert.ok(stop, "stopAndCleanup not found; this scan is broken, not passing");
  assert.ok(stop.indexOf("endedBrowsers.has(browser)") > 0
    && stop.indexOf("endedBrowsers.has(browser)") < stop.indexOf("await closeBrowser"), "the ended check must come first");
  assert.match(setup, /endedBrowsers\.add\(ending\.browser\)/);
});
