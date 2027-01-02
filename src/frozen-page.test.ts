// Frozen-page mode, the half that needs no browser (A11-697): the request field, the launch switch, the block
// decision, the record, the prelude run twice in `node:vm`, the preparation loops, and that a request without the
// field gets the launch arguments it always got.
import { afterEach, expect, rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import vm from "node:vm";

import { BROWSERS, browserArgs } from "./browsers.ts";
import { functionWithRealTimers, withRealTimers } from "./held-timers.ts";
import { CAPTURE_PROTOCOL_VERSION } from "./protocol-version.ts";
import { settledFocusExpression } from "./settled-focus.ts";
import {
  BLOCKED_LIST_CAP, DEFAULT_FROZEN_CLOCK, SCROLL_MAX_STEPS,
  blockedRequestOf, fetchDecision, frozenHostOf, frozenPageOptionsFor, preludeSource, resolverRuleSwitch,
  scrollPass, summarizeBlocked, validateFrozenPage, waitForNetworkIdle, type PreparationSeams,
  IDLE_MAX_MS, requestBook, openFrozenGuard,
} from "./frozen-page.ts";
import * as cdpCalls from "./cdp-calls.ts" with { rstest: "importActual" };
import * as standIn from "./devtools-stand-in.ts" with { rstest: "importActual" };

const devtools = rs.hoisted(() => ({ opened: [] as ReturnType<typeof standIn.devtoolsStandIn>[] }));
rs.mock("./cdp-calls.ts", () => ({
  ...cdpCalls,
  openCdpSocket: () => {
    const socket = standIn.devtoolsStandIn();
    devtools.opened.push(socket);
    return socket;
  },
}));

// ---- the request field ----

test("frozenPage absent is not frozen; {} is frozen at the default clock; a good clock is kept", () => {
  assert.equal(validateFrozenPage(undefined), undefined);
  assert.equal(validateFrozenPage(null), undefined, "an option serialised as null is unset");
  assert.deepEqual(validateFrozenPage({}), { clock: DEFAULT_FROZEN_CLOCK });
  assert.deepEqual(validateFrozenPage({ clock: "2026-01-02T03:04:05Z" }), { clock: "2026-01-02T03:04:05.000Z" });
});

test("a malformed frozenPage is refused, naming the field", () => {
  for (const bad of ["yes", 3, [], { clock: "yesterday" }, { clock: 5 }]) {
    assert.throws(() => validateFrozenPage(bad), /frozenPage/, JSON.stringify(bad));
  }
});

test("frozenPage with auth is refused; frozenPage forces reuseBrowser false; no frozenPage adds nothing", () => {
  assert.throws(() => frozenPageOptionsFor({ frozenPage: {}, auth: { flow: [] } }), /frozenPage cannot be combined with auth/);
  assert.deepEqual(frozenPageOptionsFor({ frozenPage: {} }), { frozenPage: { clock: DEFAULT_FROZEN_CLOCK }, reuseBrowser: false });
  assert.deepEqual(frozenPageOptionsFor({}), {});
  assert.deepEqual(frozenPageOptionsFor({ auth: {} }), {}, "auth alone is not this module's business");
});

// ---- the launch switch and the block decision ----

test("the launch switch maps every host name away and excludes the frozen host, for a name and for an IP literal", () => {
  assert.equal(resolverRuleSwitch(frozenHostOf("http://frozen.lab:8080/p")), "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE frozen.lab");
  assert.equal(resolverRuleSwitch(frozenHostOf("http://192.168.1.108:5050/p")), "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 192.168.1.108");
});

test("the Fetch decision: the frozen host on any port continues, data/blob continue, every other host is blocked", () => {
  const host = "192.168.1.108";
  assert.equal(fetchDecision("http://192.168.1.108:5050/a.css", host), "continue");
  assert.equal(fetchDecision("http://192.168.1.108/a.css", host), "continue");
  assert.equal(fetchDecision("data:image/png;base64,AAAA", host), "continue");
  assert.equal(fetchDecision("blob:http://192.168.1.108:5050/1-2", host), "continue");
  assert.equal(fetchDecision("https://cdn.example.com/lib.js", host), "block");
  assert.equal(fetchDecision("http://10.0.0.1/pixel", host), "block");
  assert.equal(fetchDecision("http://192.168.1.109/x", host), "block");
  assert.equal(fetchDecision("https://192.168.1.108.evil.test/x", host), "block");
  assert.equal(fetchDecision("not a url", host), "block");
});

test("a request without frozenPage gets the launch arguments it always got", () => {
  const edge = BROWSERS.edge;
  const plain = browserArgs(edge, "http://pages/case/good");
  assert.ok(!plain.some((a) => a.startsWith("--host-resolver-rules")));
  assert.equal(plain.at(-1), "--app=http://pages/case/good");
  const frozen = browserArgs(edge, "about:blank", [resolverRuleSwitch("pages")]);
  assert.deepEqual(frozen.filter((a) => !a.startsWith("--user-data-dir") && !a.startsWith("--app=") && !a.startsWith("--host-resolver-rules")),
    plain.filter((a) => !a.startsWith("--user-data-dir") && !a.startsWith("--app=")), "the one extra switch is the only difference");
  assert.equal(frozen.at(-1), "--app=about:blank");
});

// ---- the record ----

test("a blocked request is recorded without its query string or fragment", () => {
  assert.deepEqual(blockedRequestOf("https://t.example.com/pixel.gif?token=abc#frag", "Image"),
    { origin: "https://t.example.com", path: "/pixel.gif", type: "Image" });
});

test("the blocked list is capped at 100 distinct requests with the whole count beside it", () => {
  const all = Array.from({ length: 130 }, (_, i) => blockedRequestOf(`https://h${i}.example.com/x`, "Script"));
  const summary = summarizeBlocked([...all, ...all.slice(0, 5)]);
  assert.equal(summary.count, 135);
  assert.equal(summary.requests.length, BLOCKED_LIST_CAP);
  assert.equal(summarizeBlocked([all[0], all[0]]).requests.length, 1, "the same request twice is listed once");
});

// ---- the prelude ----

type Handler = () => void;
function runPrelude(clock: string) {
  let loadHandler: Handler = () => undefined;
  let perfNow = 5;
  const context: Record<string, unknown> = {
    performance: { now: () => perfNow },
    addEventListener: (_: string, handler: Handler) => { loadHandler = handler; },
    crypto: {},
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(preludeSource(clock), context);
  const evaluate = (source: string) => vm.runInContext(source, context);
  return { evaluate, load: () => loadHandler(), advance: (ms: number) => { perfNow += ms; } };
}

test("run twice, the prelude gives the same Date, Math.random, getRandomValues and randomUUID sequences", () => {
  const read = () => {
    const page = runPrelude(DEFAULT_FROZEN_CLOCK);
    return page.evaluate(`JSON.stringify({
      now: Date.now(), iso: new Date().toISOString(), made: new Date(2020, 0, 1).getFullYear(),
      random: [Math.random(), Math.random(), Math.random()],
      bytes: Array.from(crypto.getRandomValues(new Uint8Array(6))),
      uuid: [crypto.randomUUID(), crypto.randomUUID()],
    })`);
  };
  const first = read();
  assert.equal(first, read());
  const parsed = JSON.parse(first as string);
  assert.equal(parsed.now, Date.parse(DEFAULT_FROZEN_CLOCK));
  assert.equal(parsed.made, 2020, "Date with arguments is untouched");
  assert.match(parsed.uuid[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(parsed.uuid[0], parsed.uuid[1]);
  assert.ok(parsed.random.every((r: number) => r >= 0 && r < 1));
});

test("Date holds still until load, then advances with real time", () => {
  const page = runPrelude(DEFAULT_FROZEN_CLOCK);
  const start = Date.parse(DEFAULT_FROZEN_CLOCK);
  page.advance(500);
  assert.equal(page.evaluate("Date.now()"), start, "before load a script reads one value however long it takes");
  page.load();
  page.advance(250);
  assert.equal(page.evaluate("Date.now()"), start + 250);
  assert.equal(page.evaluate("new Date().getTime()"), start + 250);
});

test("a page that spins on the clock before load is not hung: a value read 1000 times moves on", () => {
  const page = runPrelude(DEFAULT_FROZEN_CLOCK);
  const moved = page.evaluate(`(() => { const s = Date.now(); let n = 0; while (Date.now() === s) n++; return n; })()`);
  assert.ok((moved as number) <= 1001);
});

// ---- the preparation ----

function fakeSeams(over: Partial<PreparationSeams> & { inFlightAt?: (t: number) => number } = {}) {
  let t = 0;
  const seams: PreparationSeams = {
    inFlight: () => over.inFlightAt?.(t) ?? 0,
    now: () => t,
    sleep: async (ms) => { t += ms; },
    scrollStep: async () => ({ y: 0, height: 1000, viewport: 800, atBottom: true }),
    scrollToTop: async () => undefined,
    ...over,
  };
  return { seams, time: () => t };
}

test("network idle needs a quiet period, and gives up at its cap, saying so", async () => {
  const quiet = fakeSeams();
  assert.deepEqual(await waitForNetworkIdle(quiet.seams, 500, 10_000), { waitedMs: 500, timedOut: false });
  const busy = fakeSeams({ inFlightAt: () => 1 });
  const result = await waitForNetworkIdle(busy.seams, 500, 10_000);
  assert.equal(result.timedOut, true);
  assert.ok(result.waitedMs >= 10_000);
  const late = fakeSeams({ inFlightAt: (t) => (t < 2_000 ? 1 : 0) });
  const settled = await waitForNetworkIdle(late.seams, 500, 10_000);
  assert.equal(settled.timedOut, false);
  assert.ok(settled.waitedMs >= 2_500);
});

test("giving up takes only what was in flight for half a whole wait: a request just sent is waited for again", () => {
  let now = 0;
  const requests = requestBook(() => now);
  const request = (url: string) => ({ url, type: "Fetch", loaderId: "l" });
  requests.sent("a:1", request("http://p/poll"));
  now = IDLE_MAX_MS - 50;
  requests.sent("a:2", request("http://p/lazy"));
  now = IDLE_MAX_MS;
  requests.giveUp();
  assert.equal(requests.size(), 1, "the young one is still in flight");
  requests.ended("2", "a");
  requests.sent("a:3", request("http://p/poll"));
  assert.equal(requests.size(), 0, "the one that outlasted the wait is not waited for");
  requests.sent("a:4", request("http://p/lazy"));
  assert.equal(requests.size(), 1);
});

test("the scroll pass stops at the bottom once the page stops growing, then returns to the top", async () => {
  let step = 0;
  let top = false;
  const heights = [3000, 3000, 3400, 3400, 3400];
  const { seams } = fakeSeams({
    scrollStep: async () => { const height = heights[Math.min(step, heights.length - 1)]; step += 1; return { y: step * 700, height, viewport: 800, atBottom: step >= 3 }; },
    scrollToTop: async () => { top = true; },
  });
  const result = await scrollPass(seams);
  assert.equal(result.reachedBottom, true);
  assert.equal(result.steps, 4, "the bottom was reached at step 3, but the page grew; it stops when a step shows no growth");
  assert.equal(top, true);
});

test("the scroll pass is capped by steps, and says it did not reach the bottom", async () => {
  const { seams } = fakeSeams({ scrollStep: async () => ({ y: 1, height: Math.random(), viewport: 800, atBottom: false }) });
  const result = await scrollPass(seams);
  assert.equal(result.steps, SCROLL_MAX_STEPS);
  assert.equal(result.reachedBottom, false);
});

// ---- holding timers (A11-974) ----

test("holdTimers is on only when true: absent or false is the value it always was, anything else is a 400 naming it", () => {
  assert.deepEqual(validateFrozenPage({ holdTimers: true }), { clock: DEFAULT_FROZEN_CLOCK, holdTimers: true });
  assert.deepEqual(validateFrozenPage({ holdTimers: true, clock: "2026-01-02T03:04:05Z" }), { clock: "2026-01-02T03:04:05.000Z", holdTimers: true });
  assert.deepEqual(validateFrozenPage({ holdTimers: false }), { clock: DEFAULT_FROZEN_CLOCK });
  for (const bad of ["yes", 1, null, {}]) assert.throws(() => validateFrozenPage({ holdTimers: bad }), /frozenPage\.holdTimers/, JSON.stringify(bad));
});

test("off changes nothing: the prelude is byte for byte what it was, and no page script of the worker's is wrapped", () => {
  const hash = createHash("sha256").update(preludeSource(DEFAULT_FROZEN_CLOCK)).digest("hex");
  assert.equal(hash, "5adbe42ecfe167f6486c97aed5e94322f2a8a799609d62ef5e131b67df8c4a1e");
  assert.equal(preludeSource(DEFAULT_FROZEN_CLOCK, false), preludeSource(DEFAULT_FROZEN_CLOCK));
  assert.notEqual(preludeSource(DEFAULT_FROZEN_CLOCK, true), preludeSource(DEFAULT_FROZEN_CLOCK));
  for (const expression of ["1", settledFocusExpression(null, true)]) assert.equal(withRealTimers(expression), expression);
  assert.equal(functionWithRealTimers("function () {}"), "function () {}");
  assert.ok(!settledFocusExpression(null, true).includes("__a11yHeld"));
  assert.equal(CAPTURE_PROTOCOL_VERSION, 77);
});

function requestAnswered(headers: Record<string, unknown>) {
  const requests = requestBook(() => 0);
  requests.sent("a:1", { url: "http://p/graphql", type: "Fetch", loaderId: "l" });
  requests.answered("1", headers, "a");
  return requests;
}

test.each([
  { name: "all its bytes", headers: { "Content-Length": "504" }, parts: [504], inFlight: 0 },
  { name: "its bytes in two parts", headers: { "Content-Length": "504" }, parts: [500, 4], inFlight: 0 },
  { name: "one byte short", headers: { "Content-Length": "504" }, parts: [503], inFlight: 1 },
  { name: "no Content-Length", headers: { "Content-Type": "application/json" }, parts: [504], inFlight: 1 },
  { name: "a Content-Length that is no number", headers: { "Content-Length": "many" }, parts: [504], inFlight: 1 },
  { name: "a Content-Length of nothing", headers: { "Content-Length": "0" }, parts: [0], inFlight: 1 },
  { name: "a lower-case header name", headers: { "content-length": "504" }, parts: [504], inFlight: 0 },
  { name: "an upper-case header name", headers: { "CONTENT-LENGTH": "504" }, parts: [504], inFlight: 0 },
])("a request with $name and no reported end is in flight $inFlight times (A11-1258)", ({ headers, parts, inFlight }) => {
  const requests = requestAnswered(headers);
  for (const bytes of parts) requests.received("1", bytes, "a");
  assert.equal(requests.size(), inFlight);
});

test("an end for a session's own request leaves another session's request of the same id (A11-1258)", () => {
  const requests = requestAnswered({ "Content-Length": "4" });
  requests.sent("b:1", { url: "http://p/other", type: "Fetch", loaderId: "l" });
  requests.ended("1", "a");
  assert.equal(requests.size(), 1);
});

test("a request sent again under its id is not ended by what the last one announced (A11-1258)", () => {
  const requests = requestAnswered({ "Content-Length": "4" });
  requests.received("1", 4, "a");
  requests.sent("a:1", { url: "http://p/next", type: "Fetch", loaderId: "l" });
  requests.received("1", 1, "a");
  assert.equal(requests.size(), 1);
});

afterEach(() => { rs.unstubAllGlobals(); });

test.each([
  { from: "the page", sessionId: undefined },
  { from: "a worker of the page", sessionId: "child" },
])("the guard's idle wait ends on a body from $from that has all come over the wire, compressed as it was (A11-1258)", { timeout: 30_000 }, async ({ sessionId }) => {
  rs.stubGlobal("fetch", async () => ({ ok: true, json: async () => [{ type: "page", webSocketDebuggerUrl: "ws://devtools" }] }));
  const marks: unknown[] = [];
  const guard = await openFrozenGuard({ port: 1, host: "p", clock: DEFAULT_FROZEN_CLOCK, diag: { mark: (event, detail) => { marks.push({ event, ...detail }); } } });
  const browser = devtools.opened.at(-1) as ReturnType<typeof standIn.devtoolsStandIn>;
  browser.report("Network.requestWillBeSent", { requestId: "1", loaderId: "l", type: "Fetch", request: { url: "http://p/graphql" } }, sessionId);
  browser.report("Network.responseReceived", { requestId: "1", response: { headers: { "content-encoding": "gzip", "content-length": "100" } } }, sessionId);
  browser.report("Network.dataReceived", { requestId: "1", dataLength: 400, encodedDataLength: 100 }, sessionId);
  await guard.prepare();
  await guard.close();
  expect(marks).toContainEqual(expect.objectContaining({ event: "frozenPage", idle: expect.objectContaining({ timedOut: false }) }));
});

test.each([
  { url: "blob:http://p/0b6f3c1e", inFlight: 0 },
  { url: "data:text/javascript,postMessage(1)", inFlight: 0 },
  { url: "about:blank", inFlight: 0 },
  { url: "https://p/worker.js", inFlight: 1 },
  { url: "https://p/events", type: "EventSource", inFlight: 0 },
])("a request for $url, sent and never ended, is in flight $inFlight times (A11-1245)", ({ url, type = "Script", inFlight }) => {
  const requests = requestBook(() => 0);
  requests.sent("a:1", { url, type, loaderId: "l" });
  assert.equal(requests.size(), inFlight);
  assert.equal(requests.seen("a:1")?.url, url, "it is still known, so its later events are matched to it");
});
