/**
 * A11-1262: the sizing against a REAL Chromium, then the generated page that logs its size. Skips, with its reason,
 * where no Chromium can start. A headless browser has no new-tab UI, so the 34 px Edge takes away is not seen here.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { test } from "@rstest/core";

import { sizeCaptureWindow } from "./capture-window.ts";
import type { Mark } from "./capture-window.types.ts";
import { HOLDING_PAGE, openSizingWindow } from "./capture-window-devtools.ts";
import { connect, type Json, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";

const PAGE = readFileSync(join(import.meta.dirname, "fixtures", "capture-window", "size-log.html"));

async function sizeThenOpen(port: number, page: Awaited<ReturnType<typeof servePage>>) {
  const marks = await sizeTwice(port);
  assertSized(marks);
  const size = `${String(marks.first.innerWidth)}x${String(marks.first.innerHeight)}`;
  assert.deepEqual(await openAndReadLog(port, page.url), [["start", size], ["load", size]]);
  assert.deepEqual(page.requests.filter((path) => path === "/size-log"), ["/size-log"]);
}

async function sizeTwice(port: number) {
  const marks: Mark[] = [];
  const diag = { mark: (event: string, detail?: Record<string, unknown>) => { marks.push({ event, ...detail }); } };
  await sizeCaptureWindow(diag, () => openSizingWindow(port));
  await sizeCaptureWindow(diag, () => openSizingWindow(port));
  const [first = {}, second = {}] = marks;
  return { first, second };
}

function assertSized({ first, second }: Awaited<ReturnType<typeof sizeTwice>>) {
  assert.deepEqual([first.ok, first.windowState, first.already], [true, "maximized", false], JSON.stringify(first));
  assert.deepEqual(
    [second.already, second.ok, second.innerWidth, second.innerHeight],
    [true, true, first.innerWidth, first.innerHeight],
  );
}

async function openAndReadLog(port: number, url: string) {
  const tab = await connect(port);
  assert.equal(await tab.evaluate("location.href"), HOLDING_PAGE);
  await tab.send("Page.navigate", { url });
  const log = async () => String(await tab.evaluate("document.getElementById('log')?.textContent ?? ''"));
  await until("the page's load line", 10_000, async () => {
    const text = await log();
    return text.includes("load ");
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const text = await log();
  tab.close();
  return text.trim().split("\n").map((line) => line.split(" ").slice(0, 2));
}

async function servePage() {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("content-type", "text/html");
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/size-log`;
  return { url, requests, close: () => { server.closeAllConnections(); server.close(); } };
}

async function stop(browser: Awaited<ReturnType<typeof launch>>, page: Awaited<ReturnType<typeof servePage>>) {
  await browser.stop();
  page.close();
}

const sizedOpen = "the sized window opens the page once, at the size marked, and the page hears no resize";

test.skipIf(Boolean(SKIP))(sizedOpen, { timeout: 60_000 }, async () => {
  const page = await servePage();
  const browser = await launch("about:blank", undefined, ["--window-size=700,500"]);
  try {
    await sizeThenOpen(browser.port, page);
    assert.equal(page.requests.filter((path) => path === "/size-log").length, 1);
  } finally {
    await stop(browser, page);
  }
});

const sameRenderer = "opening the page after the sizing leaves no renderer behind for a page timeline's trace to wait on";

test.skipIf(Boolean(SKIP))(sameRenderer, { timeout: 60_000 }, async () => {
  const page = await servePage();
  const browser = await launch("about:blank");
  try {
    const { before, after } = await renderersAroundOpen(browser.port, page.url);
    assert.deepEqual([before.length, after], [1, before], "the sized tab's one renderer is the page's");
  } finally {
    await stop(browser, page);
  }
});

async function renderersAroundOpen(port: number, url: string) {
  await sizeTwice(port);
  const before = await renderers(port);
  await openAndReadLog(port, url);
  return { before, after: await renderers(port) };
}

/** The process ids of the renderers of the browser on `port`, asked of the browser itself. */
async function renderers(port: number) {
  const version: Json = await getJson(`http://127.0.0.1:${port}/json/version`);
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await once(socket, "open");
  socket.send(JSON.stringify({ id: 1, method: "SystemInfo.getProcessInfo" }));
  const [message] = await once(socket, "message");
  socket.close();
  const reply: Json = JSON.parse(String((message as MessageEvent).data));
  return reply.result.processInfo.filter((process: Json) => process.type === "renderer").map((process: Json) => Number(process.id))
    .toSorted((first: number, second: number) => first - second);
}

async function getJson(url: string) {
  const response = await fetch(url);
  return await response.json();
}
