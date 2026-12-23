/** A11-879: what `navigateExisting` makes of a load event that does not come, against a stand-in DevTools socket. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import { endCaptureUrls, lastResolvedPageUrl, navigateExisting } from "./browser-session.ts";
import { NavigationLoadTimeout } from "./navigation-load.ts";

async function navigateWithReply(reply: ((id: number) => object) | null, whileWaiting: () => void = () => undefined) {
  class FakeSocket extends EventTarget {
    constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
    send(text: string) {
      const { id, method } = JSON.parse(text) as { id: number; method: string };
      if (method !== "Page.navigate" || !reply) return;
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(reply(id)) })));
    }
    close() { /* nothing to close */ }
  }
  const saved = { fetch: globalThis.fetch, socket: globalThis.WebSocket };
  globalThis.fetch = (async () => new Response(JSON.stringify([{ type: "page", url: "about:blank", webSocketDebuggerUrl: "ws://fake" }]))) as typeof fetch;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  rs.useFakeTimers();
  try {
    const outcome = navigateExisting("http://127.0.0.1:1/page").then(() => null, (e: Error) => e);
    await rs.advanceTimersByTimeAsync(1_000);
    whileWaiting();
    await rs.advanceTimersByTimeAsync(40_000);
    return await outcome;
  } finally {
    rs.useRealTimers();
    globalThis.fetch = saved.fetch;
    globalThis.WebSocket = saved.socket;
  }
}

const accepted = (id: number) => ({ id, result: { frameId: "f" } });

test("an accepted navigation with no load event is a NavigationLoadTimeout, and says where it landed", async () => {
  assert.ok(await navigateWithReply(accepted) instanceof NavigationLoadTimeout);
  assert.equal(lastResolvedPageUrl(), "http://127.0.0.1:1/page");
});

test("a server that has not answered, so Page.navigate has not replied, is a slow page too", async () => {
  assert.ok(await navigateWithReply(null) instanceof NavigationLoadTimeout);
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
