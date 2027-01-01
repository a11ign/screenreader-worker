import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readPageTargets } from "./page-targets.ts";

const answering = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

test("two page targets: the one without a webSocketDebuggerUrl is attached; devtools is left out", async () => {
  const result = await readPageTargets({ fetchImpl: answering([
    { type: "page", url: "http://a/", webSocketDebuggerUrl: "ws://x" },
    { type: "page", url: "http://b/" },
    { type: "page", url: "devtools://devtools/x", webSocketDebuggerUrl: "ws://y" },
    { type: "service_worker", url: "http://sw/" },
  ]) });
  assert.deepEqual(result, { count: 2, targets: [{ url: "http://a/", attached: false }, { url: "http://b/", attached: true }] });
});

test("more than 10 targets: count is whole, the list is capped", async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ type: "page", url: `http://p${i}/`, webSocketDebuggerUrl: "ws://x" }));
  const result = await readPageTargets({ fetchImpl: answering(many) });
  assert.ok("count" in result && result.count === 12 && result.targets.length === 10);
});

test("HTTP 500 is unreadable with the reason", async () => {
  const result = await readPageTargets({ fetchImpl: answering({}, 500) });
  assert.deepEqual(result, { unreadable: "CDP /json/list returned HTTP 500" });
});

test("a timeout is unreadable and does not throw", async () => {
  const hang = ((_: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  })) as typeof fetch;
  const result = await readPageTargets({ fetchImpl: hang, timeoutMs: 20 });
  assert.ok("unreadable" in result && result.unreadable.length > 0);
});
