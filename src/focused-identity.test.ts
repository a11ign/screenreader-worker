/**
 * `focusedElementIdentity` is what tells the Tab walk whether the page answered (A11-692). Driven here through the
 * global `fetch` and `WebSocket` it uses, with stand-ins, so no browser and no DevTools port is needed: the producer
 * of `pageAnswered` is run, not assumed.
 */
import { afterEach, test } from "@rstest/core";
import assert from "node:assert/strict";
import { focusedElementIdentity } from "./browser-session.ts";

type Reply = (method: string, params: { expression?: string }) => unknown;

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

/** `/json/list` answers with one page target, or fails as a browser that is gone does. */
function stubTargets(answers: boolean) {
  globalThis.fetch = (async () => {
    if (!answers) throw new TypeError("fetch failed");
    return { ok: true, json: async () => [{ type: "page", url: "http://page.test/", webSocketDebuggerUrl: "ws://stub/1" }] };
  }) as unknown as typeof fetch;
}

/** A DevTools socket that opens (or errors instead), then answers each command through `reply`. */
function stubSocket({ opens, reply }: { opens: boolean; reply?: Reply }) {
  class StubSocket {
    private listeners = new Map<string, ((event: unknown) => void)[]>();
    constructor() { setTimeout(() => this.emit(opens ? "open" : "error", {}), 0); }
    addEventListener(type: string, listener: (event: unknown) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    send(raw: string) {
      const { id, method, params } = JSON.parse(raw);
      const result = reply?.(method, params);
      setTimeout(() => this.emit("message", { data: JSON.stringify(result instanceof Error ? { id, error: { message: result.message } } : { id, result }) }), 0);
    }
    close() { /* nothing to release */ }
    private emit(type: string, event: unknown) { for (const listener of this.listeners.get(type) ?? []) listener(event); }
  }
  globalThis.WebSocket = StubSocket as unknown as typeof WebSocket;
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
  test(`a <${frame}> inside a shadow root gives no identity`, async () => {
    stubShadowHost(PART_FOCUSED, frame);
    assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: null, pageAnswered: true });
  });
}

test("a focused part DevTools names no node for gives no identity, never the host alone", async () => {
  stubShadowHost(PART_FOCUSED, "button", null);
  assert.deepEqual(await focusedElementIdentity(), { inPage: true, identity: null, pageAnswered: true });
});
