/** When a navigation has loaded (A11-726), over a scripted socket: no browser. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { waitForNavigationLoaded, type DocumentRead } from "./navigation-load.ts";

const URL_ASKED = "https://regex101.com/";
type Message = { method?: string; params?: { frameId?: string } };

function run(messages: Message[], read: DocumentRead, { frame = "main", timeoutMs = 60 }: { frame?: string | null; timeoutMs?: number } = {}) {
  let reads = 0;
  const wait = waitForNavigationLoaded({
    socket: { onMessage: (listener) => { setTimeout(() => messages.forEach(listener), 5); } },
    navigatedFrameId: Promise.resolve(frame),
    readDocument: async () => { reads += 1; return read; },
    requested: URL_ASKED, timeoutMs,
  });
  return { wait, reads: () => reads };
}

const COMPLETE: DocumentRead = { readyState: "complete", href: URL_ASKED };
const STARTED: Message = { method: "Page.frameStartedLoading", params: { frameId: "main" } };
const NO_LOAD = "CDP: no Page.loadEventFired within 60ms";

test("a load event resolves `load-event`", async () => {
  assert.deepEqual(await run([{ method: "Page.loadEventFired" }], COMPLETE).wait, { loadedBy: "load-event" });
});

test("the main frame stopping on a complete document at the requested URL, with no load event, resolves `stopped-complete`", async () => {
  assert.deepEqual(await run([STARTED, { method: "Page.frameStoppedLoading", params: { frameId: "main" } }], COMPLETE).wait, { loadedBy: "stopped-complete" });
});

test("a subframe's stop keeps waiting, and never reads the document", async () => {
  const { wait, reads } = run([{ method: "Page.frameStoppedLoading", params: { frameId: "ad" } }], COMPLETE);
  await assert.rejects(wait, { message: NO_LOAD });
  assert.equal(reads(), 0);
});

test("a stop with no start of this navigation (a late stop of the old document) keeps waiting", async () => {
  const { wait, reads } = run([{ method: "Page.frameStoppedLoading", params: { frameId: "main" } }], COMPLETE);
  await assert.rejects(wait, { message: NO_LOAD });
  assert.equal(reads(), 0);
});

test("`interactive` keeps waiting", async () => {
  await assert.rejects(run([STARTED, { method: "Page.frameStoppedLoading", params: { frameId: "main" } }], { readyState: "interactive", href: URL_ASKED }).wait, { message: NO_LOAD });
});

test("a different URL keeps waiting", async () => {
  await assert.rejects(run([STARTED, { method: "Page.frameStoppedLoading", params: { frameId: "main" } }], { readyState: "complete", href: "https://example.org/" }).wait, { message: NO_LOAD });
});

test("a navigate reply with no frame id keeps waiting", async () => {
  await assert.rejects(run([STARTED, { method: "Page.frameStoppedLoading", params: { frameId: "main" } }], COMPLETE, { frame: null }).wait, { message: NO_LOAD });
});
