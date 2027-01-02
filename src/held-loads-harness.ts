import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { rs } from "@rstest/core";

import { DEFAULT_FROZEN_CLOCK } from "./frozen-page.ts";
import type { Asking, Body, Delay, Event, Held, HoldBody, Navigation, Open, PageEvents, Request, Stand } from "./held-loads-harness.types.ts";
import { AFTER_SCROLL_MS, createLoadGate, createTimerHold, OPENING_MS } from "./held-timers.ts";
import { pause, press } from "./held-timers-harness.ts";
import { type Cdp, connect, type Json,launch, until } from "./js-dialog-chromium-harness.ts";
import { pageClockSource } from "./page-clock.ts";

const PAGES = join(import.meta.dirname, "fixtures", "held-timers", "loads");

/** A WAV file of a tenth of a second of silence: 800 samples at 8000 Hz, 8-bit, one channel. */
function silence() {
  const wav = Buffer.alloc(844, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(836, 4);
  wav.write("WAVEfmt ", 8);
  Buffer.from("100000000100010040 1f0000401f000001000800".replace(" ", ""), "hex").copy(wav, 16);
  wav.write("data", 36);
  wav.writeUInt32LE(800, 40);
  return wav;
}

const ANSWERS = new Map([
  ["answer", { type: "text/plain", body: Buffer.from("ok") }],
  ["slow-body", { type: "text/plain", body: Buffer.from("ok") }],
  ["answer.js", { type: "text/javascript", body: Buffer.from("wrote();") }],
  ["tone.wav", { type: "audio/wav", body: silence() }],
]);

/** The pages of `fixtures/held-timers/loads`, every load of theirs answered after `delayMs` says, in real time. */
export async function loadSite(delayMs: Delay) {
  const server = createServer((request, response) => serve(request, response, delayMs));
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => closeServer(server),
  };
}

/**
 * Answers one `request` into `response`, late by what `delayMs` says. `slow-body` sends its headers at once and its body later;
 * `stream` and `never` do not end.
 */
function serve(request: IncomingMessage, response: ServerResponse, delayMs: Delay) {
  const [path = ""] = (request.url ?? "/").slice(1).split("?", 1);
  const answer = ANSWERS.get(path);
  response.setHeader("cache-control", "no-store");
  if (path === "never") return;
  if (path === "stream") return openStream(response);
  if (!answer) return servePage(path, response);
  response.setHeader("content-type", answer.type);
  if (path === "slow-body") response.flushHeaders();
  setTimeout(() => response.end(answer.body), delayMs());
}

function openStream(response: ServerResponse) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(":\n\n");
}

function servePage(path: string, response: ServerResponse) {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(readFileSync(join(PAGES, path)));
}

async function closeServer(server: Server) {
  server.closeAllConnections();
  await new Promise((resolve) => { server.close(resolve); });
}

const COMPLETE = "!window.before && location.protocol === 'http:' && document.readyState === 'complete'";

const isCompleteNow = async (page: Cdp) => (await page.evaluate(COMPLETE)) === true;

const ignore: PageEvents = () => {};


/** What a test does with an open hold, `held`. */
const driverOf = (held: Held) => ({
  page: held.page,
  load: (navigation: Navigation, untilMs?: number) => loadAndPrepare(held, navigation, untilMs),
  input: () => pressAndPay(held),
  end: () => endMark(held),
});

/**
 * The guard's preparation without its own waits for the network, on what `navigation` brings to the `page` and its `hold`.
 * It ends with the move after the scroll; `OPENING_MS` as `untilMs` ends it after the opening move.
 */
async function loadAndPrepare({ page, hold }: Held, navigation: Navigation, untilMs = OPENING_MS + AFTER_SCROLL_MS) {
  await page.evaluate("window.before = true");
  await navigation();
  await until("the document", 10_000, () => isComplete(page));
  await hold.clock.openingMove(OPENING_MS, async () => {});
  if (untilMs > OPENING_MS) await hold.clock.openingMove(untilMs, async () => {});
  await hold.clock.startWatching();
}

async function isComplete(page: Cdp) {
  try { return await isCompleteNow(page); } catch { return false; }
}

async function pressAndPay({ page, hold }: Held) {
  await press(page, "a", 65, "a");
  await hold.clock.pay();
}

async function endMark({ hold }: Held) {
  let mark: Json;
  await hold.writeMark({ targetsByType: () => ({}), mark: (_event, detail) => { mark = detail; } });
  return mark;
}

/** A browser with the hold open and nothing loaded, for `body`; a load is given up after `loadLimitMs`. */
export async function withLoadHold(body: HoldBody, loadLimitMs?: number) {
  const browser = await launch();
  try { await driveHold(browser.port, body, loadLimitMs); } finally { await browser.stop(); }
}

async function driveHold(port: number, body: HoldBody, loadLimitMs?: number) {
  const held = await openHold(port, loadLimitMs);
  await body(driverOf(held));
  held.page.close();
}

async function openHold(port: number, loadLimitMs?: number) {
  let onEvent = ignore;
  const page = await connect(port, undefined, (message) => onEvent(message));
  const hold = createTimerHold({ send: page.send, now: Date.now, sleep: async (ms) => { await pause(ms); } }, loadLimitMs);
  onEvent = hold.handle;
  await page.send("Page.enable");
  await page.send("Network.enable");
  await hold.install();
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: pageClockSource(DEFAULT_FROZEN_CLOCK) });
  return { page, hold };
}

/** A gate on a clock the test moves, with what it answered each document. `limitMs` is its limit. */
export function gateOver(limitMs = 1000) {
  const stand: Stand = { now: 0, asked: 0, answers: [] };
  const gate = createLoadGate({ now: () => stand.now, send: async (_method, sent) => { stand.answers.push(answerOf(sent)); } }, limitMs);
  return driverOfGate(gate, stand);
}

function driverOfGate(gate: ReturnType<typeof createLoadGate>, stand: Stand) {
  const event: Event = (method, parameters, sessionId) => gate.handle({ method, params: parameters, sessionId });
  const sent = ({ requestId, type = "Script", ...extra }: Request) => sendRequest(event, { requestId, type, ...extra });
  return {
    gate, event, sent,
    answers: stand.answers,
    finished: (requestId: string, sessionId?: string) => event("Network.loadingFinished", { requestId }, sessionId),
    ask: (asking: Asking = {}) => askNow({ gate, stand }, asking),
    pass: (ms: number) => passTime(stand, ms),
  };
}

/** "contextId.seq verdict", out of what the gate evaluates in the page, as `evaluation` says. */
function answerOf(evaluation: Json) {
  const [, seq, verdict] = /word\((\d+), "(\w+)"/.exec(evaluation.expression) ?? [];
  return `${evaluation.contextId}.${seq} ${verdict}`;
}

/** A request's event, `into` the gate as `request` says it. */
function sendRequest(into: Event, request: Request) {
  const { requestId, type, url, frameId = "top", loaderId = "L1", sessionId } = request;
  const parameters = { requestId, type, frameId, loaderId, request: { url: url ?? `http://p/${requestId}?q=secret` } };
  into("Network.requestWillBeSent", parameters, sessionId);
}

/** One document's question, `asking`, and what the `open` gate answered it at once: nothing while it is held. */
function askNow(open: Open, asking: Asking) {
  const { media = [], isReading = false, contextId = 1 } = asking;
  const before = open.stand.answers.length;
  Object.assign(open.stand, { asked: open.stand.asked + 1 });
  open.gate.ask(contextId, { seq: open.stand.asked, media, isReading });
  const [answer] = open.stand.answers.slice(before);
  return answer?.split(" ", 2)[1];
}

/** `ms` of real time pass, on the gate's clock, which `stand` holds, and on its timer's. */
async function passTime(stand: Stand, ms: number) {
  Object.assign(stand, { now: stand.now + ms });
  await rs.advanceTimersByTimeAsync(ms);
}

/** Runs `body` with the timers faked, so that the gate's own can be run. */
export const faked = (body: Body) => async () => {
  rs.useFakeTimers();
  await withRealTimersAfter(body);
};

async function withRealTimersAfter(body: Body) {
  try { await body(); } finally { rs.useRealTimers(); }
}
