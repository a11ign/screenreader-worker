/**
 * `focusedElementIdentity` is what tells the Tab walk whether the page answered (A11-692). Driven here through the
 * global `fetch` and `WebSocket` it uses, with stand-ins, so no browser and no DevTools port is needed: the producer
 * of `pageAnswered` is run, not assumed.
 */
import { afterEach, test } from "@rstest/core";
import assert from "node:assert/strict";
import { focusedElementIdentity } from "./browser-session.ts";
import type { FrameStub, Listener, Reply, SocketStubs } from "./focused-identity.types.ts";
import { FRAME_LIMIT_MS } from "./focused-stop-name.ts";

/** A reply that is never sent. */
const NEVER = Symbol("never");

const realFetch = globalThis.fetch;
const realWebSocket = globalThis.WebSocket;
afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realWebSocket;
});

/**
 * A page whose focused element is node 42 with a closed shadow root (A11-1257): `activeElement` is the reply that says what
 * that root has focused, `partName` the node name of that part and `partId` the id DevTools gives it (null: none).
 */
function stubShadowHost(activeElement: unknown, partName = "button", partId: number | null = 43) {
  stubTargets(true);
  const nodes = [{ backendNodeId: 42, shadowRoots: [{ backendNodeId: 7 }] }, { backendNodeId: partId ?? undefined, localName: partName }];
  const replies = {
    "Runtime.evaluate": () => ({ result: { value: { hasFocus: true, path: "", crossOrigin: false }, objectId: "host" } }),
    "DOM.describeNode": () => ({ node: nodes.shift() }),
    "DOM.resolveNode": () => ({ object: { objectId: "root" } }),
    "Runtime.callFunctionOn": () => activeElement,
  };
  stubSocket({ opens: true, reply: (method) => replies[method as keyof typeof replies]() });
}

/** `/json/list` `answers` with one page target and `others`, or fails as a browser that is gone does. */
function stubTargets(answers: boolean, others: unknown[] = []) {
  globalThis.fetch = (async () => {
    if (!answers) throw new TypeError("fetch failed");
    return { ok: true, json: async () => [{ type: "page", url: "http://page.test/", webSocketDebuggerUrl: "ws://stub/1" }, ...others] };
  }) as unknown as typeof fetch;
}

/**
 * A DevTools socket that `opens` (or errors instead), then answers each command through `reply`; one on a frame's target
 * behaves as `frame` says. Returns the addresses of the sockets closed, as they are closed.
 */
function stubSocket({ opens, reply, frame }: SocketStubs) {
  const closed: string[] = [];
  class StubSocket {
    private listeners = new Map<string, Listener[]>();
    private url: string;
    private stub: FrameStub;
    constructor(url: string) {
      this.url = url;
      this.stub = url === "ws://stub/frame" && frame ? frame : { opens, reply };
      const opened = this.stub.opens ?? true;
      if (opened !== "never") setTimeout(() => this.emit(opened ? "open" : "error", {}), 0);
    }
    addEventListener(type: string, listener: Listener) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    send(raw: string) {
      const { id, method, params } = JSON.parse(raw);
      const result = this.stub.reply?.(method, params);
      if (result === NEVER) return;
      setTimeout(() => this.emit("message", { data: JSON.stringify(result instanceof Error ? { id, error: { message: result.message } } : { id, result }) }), this.stub.delayMs ?? 0);
    }
    close() { closed.push(this.url); }
    private emit(type: string, event: unknown) { for (const listener of this.listeners.get(type) ?? []) listener(event); }
  }
  globalThis.WebSocket = StubSocket as unknown as typeof WebSocket;
  return closed;
}

test("no page target at all: the page did not answer", async () => {
  stubTargets(false);
  assert.deepEqual(await focusedElementIdentity(), { inPage: null, identity: null, pageAnswered: false });
});

test("a target whose DevTools socket never opens: the page did not answer", async () => {
  stubTargets(true);
  stubSocket({ opens: false });
  assert.deepEqual(await focusedElementIdentity(), { inPage: null, identity: null, pageAnswered: false });
});

test("an open socket whose read fails is unknown, not lost: the page answered", async () => {
  stubTargets(true);
  stubSocket({ opens: true, reply: () => new Error("Cannot find context with specified id") });
  assert.deepEqual(await focusedElementIdentity(), { inPage: null, identity: null, pageAnswered: true });
});

test("an open socket whose read has no hasFocus is unknown, not lost: the page answered", async () => {
  stubTargets(true);
  stubSocket({ opens: true, reply: () => ({ result: { value: {} } }) });
  assert.deepEqual(await focusedElementIdentity(), { inPage: null, identity: null, pageAnswered: true });
});

test("focus outside the document is answered, not lost", async () => {
  stubTargets(true);
  stubSocket({ opens: true, reply: () => ({ result: { value: { hasFocus: false, path: "", crossOrigin: false } } }) });
  assert.deepEqual(await focusedElementIdentity(), { inPage: false, identity: null, pageAnswered: true });
});

test("focus on an element gives its identity, and the page answered", async () => {
  stubTargets(true);
  stubSocket({
    opens: true,
    reply: (method) => method === "DOM.describeNode" ? { node: { backendNodeId: 42 } }
      : method === "Runtime.evaluate" ? { result: { value: { hasFocus: true, path: "", crossOrigin: false }, objectId: "o1" } } : {},
  });
  assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: "|42", pageAnswered: true });
});

const PART_FOCUSED = { result: { objectId: "part" } };

test("focus on a part inside a shadow root names the host and the part", async () => {
  stubShadowHost(PART_FOCUSED);
  assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: "|42>43", pageAnswered: true });
});

test("a shadow root with nothing focused leaves the host's identity as it was", async () => {
  stubShadowHost({ result: { subtype: "null", value: null } });
  assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: "|42", pageAnswered: true });
});

test("a failed read of the inside gives no identity, never the host alone, and keeps inPage", async () => {
  stubShadowHost(new Error("Cannot find context with specified id"));
  assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: null, pageAnswered: true });
});

for (const frame of ["iframe", "frame"]) {
  test(`a <${frame}> inside a shadow root that cannot be followed gives no identity`, async () => {
    stubShadowHost(PART_FOCUSED, frame);
    assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: null, pageAnswered: true });
  });
}

test("a focused part DevTools names no node for gives no identity, never the host alone", async () => {
  stubShadowHost(PART_FOCUSED, "button", null);
  assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: null, pageAnswered: true });
});

for (const [what, element] of [
  ["an <object> that holds no document", { localName: "object" }],
  ["the document element, which carries its own document's frame id", { localName: "html", frameId: "F1" }],
] as const) {
  test(`${what} is the stop itself`, async () => {
    stubTargets(true);
    stubSocket({
      opens: true,
      reply: (method) => method === "DOM.describeNode" ? { node: { backendNodeId: 42, ...element } }
        : { result: { value: { hasFocus: true }, objectId: "o1" } },
    });
    assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: "|42", pageAnswered: true });
  });
}

const NOT_FOLLOWED = { inPage: true, identity: null, pageAnswered: true };

/**
 * A page whose focused element is the frame element 42, whose document is in another process: the page's socket names the
 * frame and no more. `inFrame` is how the frame's own socket behaves, and `listed` the target list's entry for it.
 */
function stubFrame(inFrame: FrameStub = {}) {
  stubTargets(true, [inFrame.listed ?? FRAME_TARGET]);
  return stubSocket({
    opens: true,
    reply: (method) => method === "DOM.describeNode" ? { node: { backendNodeId: 42, localName: "iframe", frameId: "F1" } }
      : { result: { value: { hasFocus: true }, objectId: "frame-element" } },
    frame: inFrame,
  });
}

const FRAME_TARGET = { type: "iframe", id: "F1", webSocketDebuggerUrl: "ws://stub/frame" };

/** The frame's socket answers each `method` with its button, node 9. */
const IN_FRAME: Reply = (method) => method === "DOM.describeNode" ? { node: { backendNodeId: 9, localName: "button" } } : { result: { objectId: "button" } };

test("a frame in another process is named through its own socket, which is closed", async () => {
  const closed = stubFrame({ reply: IN_FRAME });
  assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: "|42/F1|9", pageAnswered: true });
  assert.equal(closed.filter((url) => url === FRAME_TARGET.webSocketDebuggerUrl).length, 1);
});

test("a frame with no target of its id cannot be followed", async () => {
  stubFrame({ reply: IN_FRAME, listed: { ...FRAME_TARGET, id: "other" } });
  assert.deepEqual(await focusedElementIdentity(), NOT_FOLLOWED);
});

for (const [what, inFrame] of [
  ["a socket that does not open", { opens: false }],
  ["a reply that is an error", { reply: () => new Error("Cannot find context with specified id") }],
  ["a document with no active element", { reply: () => ({ result: { subtype: "null", value: null } }) }],
] as const) {
  test(`${what} gives no identity, and the frame's socket is closed`, async () => {
    const closed = stubFrame(inFrame);
    assert.deepEqual(await focusedElementIdentity(), NOT_FOLLOWED);
    assert.ok(closed.includes(FRAME_TARGET.webSocketDebuggerUrl));
  });
}

for (const [what, inFrame] of [["a socket that never opens", { opens: "never" }], ["a reply that never comes", { reply: () => NEVER }]] as const) {
  test(`${what} is given up on within the limit, and the socket is closed`, async () => {
    const closed = stubFrame(inFrame);
    const began = performance.now();
    assert.deepEqual(await focusedElementIdentity(), NOT_FOLLOWED);
    assert.ok(performance.now() - began < FRAME_LIMIT_MS + 500, "within the limit");
    assert.ok(closed.includes(FRAME_TARGET.webSocketDebuggerUrl));
  });
}

test("a target list that never answers is given up on within the limit", async () => {
  stubFrame({ reply: IN_FRAME });
  const answers = globalThis.fetch;
  let lists = 0;
  let isListGivenUp = false;
  globalThis.fetch = ((url: string, init: RequestInit) => {
    lists += 1;
    if (lists === 1) return answers(url, init);
    return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => {
      isListGivenUp = true;
      reject(new Error("aborted"));
    }));
  }) as typeof fetch;
  const began = performance.now();
  assert.deepEqual(await focusedElementIdentity(), NOT_FOLLOWED);
  assert.ok(performance.now() - began < FRAME_LIMIT_MS + 500, "within the limit");
  assert.ok(isListGivenUp, "the request for the list is not left running");
});

/** A frame socket whose focused element is, at every `method`, one more frame. */
const ANOTHER_FRAME: Reply = (method) => method === "DOM.describeNode" ? { node: { backendNodeId: 9, localName: "iframe", frameId: "F1" } } : { result: { objectId: "next" } };

test("the limit is one for all of a stop's frames, not one for each", async () => {
  const closed = stubFrame({ reply: ANOTHER_FRAME, delayMs: 100 });
  const began = performance.now();
  assert.deepEqual(await focusedElementIdentity(), NOT_FOLLOWED);
  assert.ok(performance.now() - began < FRAME_LIMIT_MS + 500, "fifty frames at 200 ms each would take ten seconds");
  assert.ok(closed.length > 2, "several frames were followed");
});
