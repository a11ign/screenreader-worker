/** A11-879: a load timeout is "a slow page" only when the browser took `Page.navigate`; otherwise the navigation failed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import { navigateExisting } from "./browser-session.ts";
import { NavigationLoadTimeout } from "./navigation-load.ts";

async function navigateWithReply(reply: ((id: number) => object) | null) {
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
    await rs.advanceTimersByTimeAsync(40_000);
    return await outcome;
  } finally {
    rs.useRealTimers();
    globalThis.fetch = saved.fetch;
    globalThis.WebSocket = saved.socket;
  }
}

test("an accepted navigation with no load event is a NavigationLoadTimeout", async () => {
  assert.ok(await navigateWithReply((id) => ({ id, result: { frameId: "f" } })) instanceof NavigationLoadTimeout);
});

for (const [name, reply] of [["refused", (id: number) => ({ id, error: { message: "Not attached" } })], ["never answered", null]] as const) {
  test(`a navigation the browser ${name} is not a slow page`, async () => {
    const error = await navigateWithReply(reply);
    assert.ok(error && !(error instanceof NavigationLoadTimeout), String(error));
    assert.match(error.message, /did not accept Page\.navigate/);
  });
}
