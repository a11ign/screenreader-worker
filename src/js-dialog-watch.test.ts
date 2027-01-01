// A11-737: the JavaScript dialog watch, against a fake DevTools transport so a Linux test runs it without a browser.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { faultCode } from "./capture-faults.ts";
import {
  createJsDialogWatch, DIALOG_MESSAGE_LIMIT, navigateWatched, raceWithDialogWatch, type DialogSession,
} from "./js-dialog-watch.ts";

type Marked = { event: string; info?: Record<string, unknown> };
type Sent = { method: string; params?: object; sessionId?: string };

function harness(options: { failOn?: string; noBrowser?: boolean } = {}) {
  const marks: Marked[] = [];
  const sent: Sent[] = [];
  const closed: number[] = [];
  let emit: (message: unknown) => void = () => undefined;
  let opened = 0;
  const watch = createJsDialogWatch({
    mark: (event, info) => marks.push({ event, info }),
    browserSocketUrl: async () => (options.noBrowser ? { url: null, why: "refused" } : { url: "ws://fake/browser" }),
    readyTimeoutMs: 20,
    sleep: async () => undefined,
    openSession: async (_url, onEvent): Promise<DialogSession> => {
      const id = ++opened;
      emit = onEvent;
      return {
        send: async (method, params, sessionId) => {
          sent.push({ method, params, sessionId });
          if (method === options.failOn) throw new Error(`CDP error: ${method} refused`);
          return method === "Target.attachToTarget" ? { sessionId: `session-${(params as { targetId: string }).targetId}` } : {};
        },
        close: () => { closed.push(id); },
      };
    },
  });
  const dialog = (params: object) => emit({ method: "Page.javascriptDialogOpening", sessionId: "s", params });
  const settled = async () => { await new Promise((resolve) => setImmediate(resolve)); };
  return { watch, marks, sent, closed, dialog, settled, emit: (m: unknown) => emit(m) };
}

const rejection = (promise: Promise<unknown>) => promise.then(() => null, (e: Error) => e);

test("a dialog marks jsDialog with type, message and url, and rejects with page-js-dialog and the exact reason", async () => {
  const h = harness();
  await h.watch.attach(9222);
  h.dialog({ type: "confirm", message: "Please allow ads on this site. Click OK to learn more.", url: "https://example.test/a" });
  const error = await rejection(h.watch.failure);
  assert.equal(faultCode(error), "page-js-dialog");
  assert.equal(error?.message, "page opened a JavaScript confirm dialog: Please allow ads on this site. Click OK to learn more.");
  assert.deepEqual(h.marks, [{ event: "jsDialog", info: { type: "confirm", message: "Please allow ads on this site. Click OK to learn more.", url: "https://example.test/a" } }]);
});

test("the dialog is never answered: no Page.handleJavaScriptDialog is sent", async () => {
  const h = harness();
  await h.watch.attach(9222);
  h.emit({ method: "Target.targetCreated", params: { targetInfo: { type: "page", targetId: "t1" } } });
  await h.settled();
  h.dialog({ type: "alert", message: "hi", url: "u" });
  await rejection(h.watch.failure);
  await h.settled();
  assert.equal(h.sent.some((s) => s.method === "Page.handleJavaScriptDialog"), false);
});

test("it rejects once and marks once, however many dialogs follow", async () => {
  const h = harness();
  await h.watch.attach(9222);
  h.dialog({ type: "alert", message: "first", url: "u" });
  h.dialog({ type: "prompt", message: "second", url: "u" });
  const error = await rejection(h.watch.failure);
  assert.match(error!.message, /alert dialog: first$/);
  assert.equal(h.marks.filter((m) => m.event === "jsDialog").length, 1);
});

test("after end() a late dialog does nothing, and the socket is closed", async () => {
  const h = harness();
  await h.watch.attach(9222);
  h.watch.end();
  h.dialog({ type: "confirm", message: "late", url: "u" });
  assert.deepEqual(h.marks, []);
  assert.deepEqual(h.closed, [1]);
  const outcome = await Promise.race([rejection(h.watch.failure), h.settled().then(() => "pending")]);
  assert.equal(outcome, "pending");
});

test("a 300-character message is cut to 200 in the mark and in the reason", async () => {
  const h = harness();
  await h.watch.attach(9222);
  h.dialog({ type: "confirm", message: "x".repeat(300), url: "u" });
  const error = await rejection(h.watch.failure);
  assert.equal(DIALOG_MESSAGE_LIMIT, 200);
  assert.equal((h.marks[0].info!.message as string).length, 200);
  assert.equal(error!.message, `page opened a JavaScript confirm dialog: ${"x".repeat(200)}`);
});

test("every page target is attached once, with flat sessions and Page.enable on its session; other targets are ignored", async () => {
  const h = harness();
  await h.watch.attach(9222);
  const created = (targetId: string, type: string) => ({ method: "Target.targetCreated", params: { targetInfo: { type, targetId } } });
  h.emit(created("p1", "page"));
  h.emit({ method: "Target.targetInfoChanged", params: { targetInfo: { type: "page", targetId: "p1" } } });
  h.emit(created("p2", "page"));
  h.emit(created("w1", "service_worker"));
  await h.settled();
  assert.equal(h.sent[0].method, "Target.setDiscoverTargets");
  assert.equal(h.sent.filter((s) => s.method === "Target.attachToTarget").length, 2, "each page is attached once");
  assert.equal(h.sent.length, 5);
  assert.deepEqual(h.sent.filter((s) => s.method === "Target.attachToTarget").map((s) => s.params), [
    { targetId: "p1", flatten: true }, { targetId: "p2", flatten: true },
  ]);
  assert.deepEqual(h.sent.filter((s) => s.method === "Page.enable").map((s) => s.sessionId), ["session-p1", "session-p2"]);
});

test("a watch that cannot attach marks jsDialogWatchFailed and does not reject or throw", async () => {
  for (const options of [{ noBrowser: true }, { failOn: "Target.setDiscoverTargets" }]) {
    const h = harness(options);
    await h.watch.attach(9222);
    assert.equal(h.marks.length, 1);
    assert.equal(h.marks[0].event, "jsDialogWatchFailed");
    assert.equal(typeof h.marks[0].info!.error, "string");
    const outcome = await Promise.race([rejection(h.watch.failure), h.settled().then(() => "pending")]);
    assert.equal(outcome, "pending");
  }
});

test("attaching again closes the earlier socket first (a local-recovery retry launches a fresh browser)", async () => {
  const h = harness();
  await h.watch.attach(9222);
  await h.watch.attach(9222);
  assert.deepEqual(h.closed, [1]);
});

// The seams the capture meets the watch through (`server.ts`, `capture-setup.ts`), run for real with a fake watch.
const fakeWatch = (log: string[]) => ({
  failure: new Promise<never>(() => undefined), attach: async () => { log.push("attach"); }, end: () => { log.push("end"); },
}) as unknown as import("./js-dialog-watch.ts").JsDialogWatch;

test("navigateWatched attaches to the port BEFORE it navigates, and a missing watch just navigates", async () => {
  const order: string[] = [];
  const watch = { attach: async (port: number) => { order.push(`attach:${port}`); } } as unknown as import("./js-dialog-watch.ts").JsDialogWatch;
  assert.equal(await navigateWatched(watch, 9222, async () => { order.push("navigate"); return "loaded"; }), "loaded");
  assert.deepEqual(order, ["attach:9222", "navigate"]);
  assert.equal(await navigateWatched(undefined, 9222, async () => "plain"), "plain");
});

test("attach returns only once the pages Chromium announced are watched, so a navigation after it is seen", async () => {
  const order: string[] = [];
  let emit: (message: unknown) => void = () => undefined;
  const watch = createJsDialogWatch({
    mark: () => undefined,
    browserSocketUrl: async () => ({ url: "ws://fake/browser" }),
    openSession: async (_url, onEvent) => {
      emit = onEvent;
      return {
        send: async (method) => {
          if (method === "Target.setDiscoverTargets") emit({ method: "Target.targetCreated", params: { targetInfo: { type: "page", targetId: "t1" } } });
          if (method === "Page.enable") { await new Promise((resolve) => setTimeout(resolve, 20)); order.push("enabled"); }
          return { sessionId: "s1" };
        },
        close: () => undefined,
      };
    },
  });
  await watch.attach(9222);
  order.push("attached");
  assert.deepEqual(order, ["enabled", "attached"]);
  watch.end();
});

test("raceWithDialogWatch hands the watch to the capture, fails with the dialog while the capture never ends, and ends the watch", async () => {
  const h = harness();
  await h.watch.attach(9222);
  let handed: unknown = null;
  const race = raceWithDialogWatch(h.watch, (watch) => { handed = watch; return new Promise<never>(() => undefined); });
  h.dialog({ type: "confirm", message: "ads?", url: "u" });
  const error = await rejection(race);
  assert.equal(handed, h.watch);
  assert.equal(faultCode(error), "page-js-dialog");
  assert.deepEqual(h.closed, [1], "the watch ended: its socket is closed");
});

test("raceWithDialogWatch returns the capture's result and ends the watch; another failure wins the race and also ends it", async () => {
  const log: string[] = [];
  assert.equal(await raceWithDialogWatch(fakeWatch(log), async () => "captured"), "captured");
  assert.deepEqual(log, ["end"]);
  const other = Promise.reject<never>(new Error("renderer over limit"));
  other.catch(() => undefined);
  const lost: string[] = [];
  const error = await rejection(raceWithDialogWatch(fakeWatch(lost), () => new Promise<never>(() => undefined), other));
  assert.equal(error?.message, "renderer over limit");
  assert.deepEqual(lost, ["end"]);
});
