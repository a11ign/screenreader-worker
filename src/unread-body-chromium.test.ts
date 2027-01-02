import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "@rstest/core";
import { chromium } from "playwright";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard, resolverRuleSwitch } from "./frozen-page.ts";
import { claimPort } from "./test-port.ts";

const HOST = "127.0.0.1";
const LARGE_BYTES = 3 * 1024 * 1024;
const PART_GAP_MS = 700;
const PARTS = ["one ", "two ", "three ", "four"];

/** The pages under test, by path. `window.kept` holds each answer, so none is collected and cancelled. */
const SCRIPTS = new Map([
  ["/small-chunked", "fetch('/chunked').then((answer) => { window.kept = answer; })"],
  ["/large-with-length", "fetch('/large').then((answer) => { window.kept = answer; })"],
  ["/worker", "window.kept = new Worker('/worker.js')"],
  ["/slow-read", "fetch('/slow').then((answer) => answer.text()).then((text) => { document.body.append(text); })"],
]);

const ANSWERS = new Map([
  ["/chunked", (response: ServerResponse) => { response.end("unread"); }],
  ["/large", (response: ServerResponse) => { response.end(Buffer.alloc(LARGE_BYTES, "a")); }],
  ["/slow", sendSlowly],
  ["/worker.js", sendWorker],
]);

function sendSlowly(response: ServerResponse) {
  for (const [index, part] of PARTS.entries()) setTimeout(() => { response.write(part); }, index * PART_GAP_MS);
  setTimeout(() => { response.end(); }, (PARTS.length - 1) * PART_GAP_MS);
}

function sendWorker(response: ServerResponse) {
  response.setHeader("content-type", "text/javascript");
  response.end("fetch('/chunked').then((answer) => { self.kept = answer; })");
}

/** One preparation of the page at `path`: the `frozenPage` mark's `idle`, and what the page then said. */
async function prepared(path: string) {
  const copy = await frozenCopy();
  const browser = await launch();
  const marks = new Map<string, Record<string, unknown> | undefined>();
  const guard = await openFrozenGuard({ port: browser.port, host: HOST, clock: DEFAULT_FROZEN_CLOCK, diag: { mark: (event, detail) => { marks.set(event, detail); } } });
  const page = browser.context.pages()[0];
  const read = async () => {
    await page.goto(`${copy.url}${path}`);
    await guard.prepare();
    return { idle: marks.get("frozenPage")?.idle, text: await page.innerText("body") };
  };
  const close = async () => {
    await guard.close();
    await browser.stop();
    copy.close();
  };
  try {
    return await read();
  } finally {
    await close();
  }
}

/** The installed Chromium, or the one `A11Y_TEST_CHROMIUM` names, with a DevTools port for the guard. */
async function launch() {
  const port = await claimPort();
  const profile = mkdtempSync(join(tmpdir(), "unread-body-"));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.A11Y_TEST_CHROMIUM,
    args: [`--remote-debugging-port=${port}`, resolverRuleSwitch(HOST)],
  });
  const stop = async () => {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  };
  return { port, context, stop };
}

async function frozenCopy() {
  const server = createServer(serve);
  await new Promise<void>((resolve) => { server.listen(0, HOST, () => { resolve(); }); });
  const { port } = server.address() as AddressInfo;
  const close = () => { server.closeAllConnections(); server.close(); };
  return { url: `http://${HOST}:${port}`, close };
}

/**
 * Answers `request` on `response`. Every answer is `no-store`: Chromium reads a cacheable body into its cache, and such
 * a request ends by itself. Only `/large` is sent with a `Content-Length`; Node chunks the others.
 */
function serve(request: IncomingMessage, response: ServerResponse) {
  const path = request.url ?? "/";
  response.setHeader("cache-control", "no-store");
  if (path === "/large") response.setHeader("content-length", LARGE_BYTES);
  else response.setHeader("transfer-encoding", "chunked");
  const answer = ANSWERS.get(path);
  if (answer) { answer(response); return; }
  response.setHeader("content-type", "text/html");
  response.end(`<!doctype html><body><script>${SCRIPTS.get(path) ?? ""}</script></body>`);
}

/** Why no browser can be driven here, or `undefined`. */
async function browserProblem() {
  try {
    await launchAndStop();
    return;
  } catch (error) {
    return String(error);
  }
}

async function launchAndStop() {
  const browser = await launch();
  await browser.stop();
}

const PROBLEM = await browserProblem();
if (PROBLEM) console.warn(`no Chromium can be driven here; the unread body was NOT exercised: ${PROBLEM}`);

const UNREAD = [
  { path: "/small-chunked", what: "a small chunked body" },
  { path: "/large-with-length", what: "a 3 MB body with a Content-Length" },
  { path: "/worker", what: "a small chunked body a worker fetched" },
];

for (const { path, what } of UNREAD) {
  test.skipIf(Boolean(PROBLEM))(`${what} that nothing reads does not run the idle wait out, and the mark says so`, { timeout: 60_000 }, async () => {
    const { idle } = await prepared(path);
    assert.partialDeepStrictEqual(idle, { timedOut: false, unread: 1 });
  });
}

test.skipIf(Boolean(PROBLEM))("a body the page reads, with parts further apart than the quiet period, is waited for", { timeout: 60_000 }, async () => {
  const { idle, text } = await prepared("/slow-read");
  assert.equal(text, PARTS.join(""));
  assert.deepEqual(Object.keys(idle as object), ["waitedMs", "timedOut"]);
  assert.partialDeepStrictEqual(idle, { timedOut: false });
});
