/** A11-1117: which action guidepup's queue is on, and the wait for it. A made-up guidepup: no NVDA. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { guidepupSession, QueueHeldError, untilQueueFree, type GuidepupNvda } from "./guidepup-session.ts";

/** guidepup's `nvda`, whose every action ends when the test says so. */
function madeUpNvda() {
  const ends: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const action = () => new Promise<void>((resolve, reject) => { ends.push({ resolve, reject }); });
  const nvda = { start: async () => undefined, stop: async () => undefined, press: action, perform: action, type: action, act: action, next: action };
  return { session: guidepupSession(nvda as unknown as GuidepupNvda), ends };
}

const settled = () => new Promise((resolve) => { setImmediate(resolve); });

test("the queue is held by the oldest action that has not ended, however it ends", async () => {
  const { session, ends } = madeUpNvda();
  const holder = () => session.queueHolder!()?.action ?? null;
  assert.equal(holder(), null);
  const first = session.press("Escape");
  const second = session.perform({ representation: "NVDA-T" } as never);
  assert.equal(holder(), "press Escape");
  ends[0]!.reject(new Error("no"));
  await assert.rejects(first, /no/);
  await settled();
  assert.equal(holder(), "NVDA-T");
  ends[1]!.resolve();
  await second;
  await settled();
  assert.equal(holder(), null);
});

test("an action is named by its command, and what is typed is never in a name", () => {
  for (const [send, name] of [
    [(session) => session.perform({ description: "Reads the title" } as never), "Reads the title"],
    [(session) => session.perform({ keyCode: [] } as never), "a command with no key"],
    [(session) => session.type("hunter2"), "type"],
    [(session) => session.act(), "act"],
    [(session) => session.next(), "next"],
  ] as [(session: ReturnType<typeof madeUpNvda>["session"]) => unknown, string][]) {
    const { session } = madeUpNvda();
    send(session);
    assert.equal(session.queueHolder!()?.action, name);
  }
});

test("a new NVDA's queue holds nothing of the old one's", async () => {
  for (const restart of ["start", "stop"] as const) {
    const { session } = madeUpNvda();
    void session.press("Escape");
    await session[restart]();
    assert.equal(session.queueHolder!(), null, restart);
  }
});

test("the wait ends when the holding action does, and every action behind it", async () => {
  const { session, ends } = madeUpNvda();
  void session.press("Escape");
  void session.press("Tab");
  let free = false;
  const waited = untilQueueFree(session.queueHolder!, 60_000).then(() => { free = true; });
  ends[0]!.resolve();
  await settled();
  assert.equal(free, false);
  ends[1]!.resolve();
  await waited;
  assert.equal(free, true);
});

test("a queue still held at the limit throws, naming the action that holds it", async () => {
  const { session } = madeUpNvda();
  void session.press("Control+End");
  await assert.rejects(untilQueueFree(session.queueHolder!, 5), (error: unknown) => {
    assert.ok(error instanceof QueueHeldError);
    assert.equal(error.action, "press Control+End");
    assert.equal(error.message, "guidepup's queue was still held by press Control+End");
    return true;
  });
});
