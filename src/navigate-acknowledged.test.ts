/** A11-879: what `navigateExisting` makes of a load event that does not come, against a stand-in DevTools socket. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import { endCaptureUrls, lastResolvedPageUrl, navigateExisting } from "./browser-session.ts";
import { NavigationLoadTimeout } from "./navigation-load.ts";
import { FAULT, faultCode } from "./capture-faults.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";

interface Browser {
  /** The reply to `Page.navigate`; null is a server that never answers. */
  reply: ((id: number) => object) | null;
  /** How long after `Page.enable` it is answered; null is never. */
  enableAfterMs?: number | null;
  /** Events the browser has for this socket before it answers `Page.enable`. */
  beforeEnabled?: object[];
  /** What the page answers when asked what it holds; absent is a read that never answers. */
  content?: object;
  /** The browser refuses that read with a CDP error. */
  readRefused?: boolean;
  /** The navigation's own time limit; absent is the default. */
  timeoutMs?: number;
  /** Events that follow the reply to `Page.navigate`. */
  afterNavigate?: object[];
  whileWaiting?: (socket: EventTarget) => void;
}

/** What was sent, and when on the faked clock; `settledAfterMs` is when the navigation ended. */
async function navigateAgainst({ reply, content, readRefused, timeoutMs, enableAfterMs = 0, beforeEnabled = [], afterNavigate = [], whileWaiting = () => undefined }: Browser) {
  const sent: { method: string; atMs: number }[] = [];
  const sockets: EventTarget[] = [];
  let startedAt = 0;
  class FakeSocket extends EventTarget {
    constructor() { super(); sockets.push(this); queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
    hear(message: object) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
    send(text: string) {
      const { id, method } = JSON.parse(text) as { id: number; method: string };
      sent.push({ method, atMs: Date.now() - startedAt });
      if (method === "Page.enable" && enableAfterMs !== null) {
        setTimeout(() => { for (const event of beforeEnabled) this.hear(event); this.hear({ id, result: {} }); }, enableAfterMs);
      }
      if (method === "Runtime.evaluate" && readRefused) queueMicrotask(() => this.hear({ id, error: { message: "Target closed" } }));
      if (method === "Runtime.evaluate" && content) queueMicrotask(() => this.hear({ id, result: { result: { value: content } } }));
      if (method === "Page.navigate" && reply) queueMicrotask(() => { this.hear(reply(id)); for (const event of afterNavigate) this.hear(event); });
    }
    close() { /* nothing to close */ }
  }
  const saved = { fetch: globalThis.fetch, socket: globalThis.WebSocket };
  globalThis.fetch = (async () => new Response(JSON.stringify([{ type: "page", url: "about:blank", webSocketDebuggerUrl: "ws://fake" }]))) as typeof fetch;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  rs.useFakeTimers();
  try {
    startedAt = Date.now();
    let settledAfterMs = -1;
    const outcome = navigateExisting("http://127.0.0.1:1/page", timeoutMs).then(() => null, (e: Error) => e).finally(() => { settledAfterMs = Date.now() - startedAt; });
    await rs.advanceTimersByTimeAsync(1_000);
    whileWaiting(sockets[0]);
    await rs.advanceTimersByTimeAsync(40_000);
    const error = await outcome;
    return { error, sent, settledAfterMs };
  } finally {
    rs.useRealTimers();
    globalThis.fetch = saved.fetch;
    globalThis.WebSocket = saved.socket;
  }
}

const navigateWithReply = async (reply: Browser["reply"], whileWaiting?: () => void) => (await navigateAgainst({ reply, whileWaiting })).error;

const accepted = (id: number) => ({ id, result: { frameId: "f" } });

test("an accepted navigation with no load event is a NavigationLoadTimeout, and says where it landed", async () => {
  assert.ok((await navigateAgainst({ reply: accepted, content: drawn })).error instanceof NavigationLoadTimeout);
  assert.equal(lastResolvedPageUrl(), "http://127.0.0.1:1/page");
});

test("a server that has not answered, so Page.navigate has not replied, is a slow page too", async () => {
  assert.ok((await navigateAgainst({ reply: null, content: drawn })).error instanceof NavigationLoadTimeout);
});

test("a refused navigation is not a slow page", async () => {
  const error = await navigateWithReply((id) => ({ id, error: { message: "Not attached" } }));
  assert.ok(error && !(error instanceof NavigationLoadTimeout), String(error));
  assert.match(error.message, /refused Page\.navigate: Not attached/);
});

test("a navigation still waiting when its capture ended records no landing address", async () => {
  endCaptureUrls();
  await navigateWithReply(accepted, endCaptureUrls);
  assert.equal(lastResolvedPageUrl(), null);
});

const methodsAndTimes = (sent: { method: string; atMs: number }[]) => sent.map(({ method, atMs }) => `${method}@${atMs}`);

test("Page.navigate is not sent until Page.enable is answered", async () => {
  const { sent } = await navigateAgainst({ reply: accepted, enableAfterMs: 800 });
  assert.deepEqual(methodsAndTimes(sent), ["Page.enable@0", "Page.navigate@800", "Runtime.evaluate@30800"]);
});

test("a Page.enable that is never answered holds Page.navigate for 5 s and no longer", async () => {
  const { sent } = await navigateAgainst({ reply: accepted, enableAfterMs: null });
  assert.deepEqual(methodsAndTimes(sent), ["Page.enable@0", "Page.navigate@5000", "Runtime.evaluate@35000"]);
});

test("a load event of the page being left, heard before Page.navigate is sent, is not this navigation's", async () => {
  const redirect = { method: "Page.frameNavigated", params: { frame: { url: "http://127.0.0.1:1/landed" } } };
  const load = { method: "Page.loadEventFired" };
  const { error } = await navigateAgainst({ reply: accepted, beforeEnabled: [load], content: drawn });
  assert.ok(error instanceof NavigationLoadTimeout, String(error));
  await navigateAgainst({ reply: accepted, beforeEnabled: [load], afterNavigate: [redirect, load] });
  assert.equal(lastResolvedPageUrl(), "http://127.0.0.1:1/landed");
});

test("a capture that ends while Page.enable is unanswered leaves the window alone", async () => {
  const { sent, error } = await navigateAgainst({ reply: accepted, enableAfterMs: null, whileWaiting: endCaptureUrls });
  assert.deepEqual(sent.map((s) => s.method), ["Page.enable"]);
  assert.match(String(error), /abandoned before it was sent/);
});

for (const [when, enableAfterMs] of [["the reply to Page.enable", null], ["the load event", 0]] as const) {
  test(`a connection that closes while ${when} is awaited fails at once, and is not a slow page`, async () => {
    const { error, settledAfterMs } = await navigateAgainst({ reply: accepted, enableAfterMs, whileWaiting: (socket) => socket.dispatchEvent(new Event("close")) });
    assert.equal(error?.message, "CDP: the browser closed the connection");
    assert.ok(!(error instanceof NavigationLoadTimeout));
    assert.ok(isLocallyRecoverable(error), "the worker retakes a lost browser");
    assert.equal(settledAfterMs, 1_000);
  });
}

const drawn = { readyState: "interactive", drawn: true, readable: true };

test("a page still arriving, or showing nothing, never drew, and the message keeps the timeout's words (A11-1073)", async () => {
  for (const content of [{ ...drawn, readyState: "loading" }, { ...drawn, drawn: false }]) {
    const { error } = await navigateAgainst({ reply: accepted, content });
    assert.equal(faultCode(error), FAULT.PAGE_NEVER_DREW, String(error));
    assert.ok(!(error instanceof NavigationLoadTimeout));
    assert.ok((error as Error).cause instanceof NavigationLoadTimeout, "the timeout it came from is kept");
    assert.match(String(error), /no Page\.loadEventFired within 30000ms/);
    assert.ok(isLocallyRecoverable(error));
  }
});

test("a drawn page whose load event is late gives the timeout as before, and so does a read the browser refuses", async () => {
  assert.ok((await navigateAgainst({ reply: accepted, content: drawn })).error instanceof NavigationLoadTimeout);
  assert.ok((await navigateAgainst({ reply: accepted, readRefused: true })).error instanceof NavigationLoadTimeout);
});

for (const [when, reply, said] of [
  ["its document was reached", accepted, "its document was reached, and then its renderer gave no reply for 5 s"],
  ["Page.navigate was not replied to", null, "the server had not answered the request for it"],
] as const) {
  test(`a page that gives no reply after the load limit, when ${when}, never answered (A11-1120)`, async () => {
    const { error, settledAfterMs } = await navigateAgainst({ reply });
    assert.equal(faultCode(error), FAULT.PAGE_NEVER_ANSWERED, String(error));
    assert.equal(error?.message, `CDP: no Page.loadEventFired within 30000ms: the page never answered: ${said}`);
    assert.ok(error?.cause instanceof NavigationLoadTimeout, "the timeout it came from is kept");
    assert.ok(isLocallyRecoverable(error), "a new browser loads it again");
    assert.equal((error as { documentKept?: boolean }).documentKept, reply ? undefined : true, "only an unreplied navigation left the old document");
    assert.equal(settledAfterMs, 35_000);
  });
}

const crash = { method: "Inspector.targetCrashed" };
const crashNow = (socket: EventTarget) => socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(crash) }));

for (const [when, browser, endsAtMs] of [
  ["right after the navigation is acknowledged", { reply: accepted, afterNavigate: [crash] }, 0],
  ["while the server has not answered", { reply: null, whileWaiting: crashNow }, 1_000],
  ["while the silent page is read", { reply: accepted, timeoutMs: 500, whileWaiting: crashNow }, 1_000],
] as const) {
  test(`a renderer that crashes ${when} ends the load at once (A11-1120)`, async () => {
    const { error, settledAfterMs } = await navigateAgainst(browser as Browser);
    assert.equal(faultCode(error), FAULT.PAGE_NEVER_ANSWERED, String(error));
    assert.equal(error?.message, "the page never answered: its renderer crashed while it loaded");
    assert.equal(settledAfterMs, endsAtMs);
    assert.ok(isLocallyRecoverable(error));
  });
}

test("a crash heard before Page.navigate is sent is the page being left, not this navigation's", async () => {
  const { error } = await navigateAgainst({ reply: accepted, beforeEnabled: [crash], content: drawn });
  assert.ok(error instanceof NavigationLoadTimeout, String(error));
});

test("a message that only mentions the crash event, as a page's own address can, is not a crash", async () => {
  const landed = { method: "Page.frameNavigated", params: { frame: { url: "http://127.0.0.1:1/Inspector.targetCrashed" } } };
  const load = { method: "Page.loadEventFired" };
  const { error } = await navigateAgainst({ reply: accepted, afterNavigate: [landed, load] });
  assert.equal(error ?? null, null, String(error));
});

test("a connection that closes while the silent page is read is a lost browser, not a page that never answered", async () => {
  const { error, settledAfterMs } = await navigateAgainst({
    reply: accepted,
    timeoutMs: 500,
    whileWaiting: (socket) => socket.dispatchEvent(new Event("close")),
  });
  assert.equal(faultCode(error), FAULT.BROWSER_LOST, String(error));
  assert.equal(settledAfterMs, 1_000);
});

test("a refused navigation is still refused, whatever the page would answer", async () => {
  const { error, sent } = await navigateAgainst({ reply: (id) => ({ id, error: { message: "Not attached" } }), content: { ...drawn, drawn: false } });
  assert.match(String(error), /refused Page\.navigate/);
  assert.ok(!sent.some((s) => s.method === "Runtime.evaluate"));
});

test("a time limit of the caller's own ends the load wait (A11-1073)", async () => {
  const { error, settledAfterMs } = await navigateAgainst({ reply: accepted, content: drawn, timeoutMs: 2_000 });
  assert.match(String(error), /within 2000ms/);
  assert.equal(settledAfterMs, 2_000);
});

test("a reply to Page.navigate that comes a second late still names the frame, so a page that stopped loading is loaded", async () => {
  const { error } = await navigateAgainst({
    reply: null,
    content: { readyState: "complete", href: "http://127.0.0.1:1/page" },
    whileWaiting: (socket) => {
      const hear = (message: object) => socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
      hear(accepted(2));
      hear({ method: "Page.frameStartedLoading", params: { frameId: "f" } });
      hear({ method: "Page.frameStoppedLoading", params: { frameId: "f" } });
    },
  });
  assert.equal(error, null);
});
