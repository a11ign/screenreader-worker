/** A11-1161: the watch beside a capture, over a stand-in DevTools port and look, with short times. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { FAULT, faultCode } from "./capture-faults.ts";
import {
  ASK_EVERY_MS, askDevToolsList, createEdgeWatch, FROZEN_VERDICT_MS, SILENCE_MS, watchAttempt, type EdgeBrowser, type EdgeWatchDeps, type ListAnswer,
} from "./edge-freeze.ts";
import { LOOK_TIMEOUT_MS, type ThreadLook } from "./edge-thread-look.ts";
import type { FrozenStack } from "./nvda-frozen-stack.ts";

const HUNG: ThreadLook = { ok: true, ms: 3, hung: true, chain: [], cycle: false, endsAt: null };
const STUCK: FrozenStack = { found: true, frozenSeconds: 45.2, threads: [{ name: "MainThread", frames: ["core.pyc:1028 main"] }] };
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
type Port = "answers" | "silent" | "refuses";

/** A watch over a port that does what `world.port` says, and a record of what the watch did. */
function watchOver({ browser = { pid: 7, exitCode: null, signalCode: null }, ...deps }: Partial<EdgeWatchDeps> & { browser?: EdgeBrowser } = {}) {
  const world = { port: "answers" as Port, asked: 0, looked: [] as number[], marks: [] as { event: string; info?: Record<string, unknown> }[] };
  const watch = createEdgeWatch({
    askList: () => {
      world.asked += 1;
      if (world.port === "silent") return new Promise<ListAnswer>(() => undefined);
      return Promise.resolve(world.port === "answers" ? "answered" : "refused");
    },
    look: async (pid) => { world.looked.push(pid); return HUNG; },
    openCalls: () => ({ count: 1, first: [{ method: "Page.navigate", sentMsAgo: 9, waiting: false }] }),
    nvdaStack: () => STUCK,
    askEveryMs: 5, silenceMs: 40,
    ...deps,
  });
  let verdict: string | null = null;
  watch.frozen.catch((error: unknown) => { verdict = faultCode(error); });
  return { watch, world, browser, verdict: () => verdict, arm: () => watch.arm(browser, (event, info) => { world.marks.push({ event, info }); }) };
}

test("from the first unanswered moment to the fault is less than the ticket's 60 s", () => {
  assert.equal(FROZEN_VERDICT_MS, ASK_EVERY_MS + SILENCE_MS + LOOK_TIMEOUT_MS);
  assert.ok(FROZEN_VERDICT_MS < 60_000, String(FROZEN_VERDICT_MS));
});

test("a port that falls silent under a living browser is looked at once, marked and failed as edge-frozen", async () => {
  const { watch, world, arm, verdict } = watchOver();
  arm();
  await wait(20);
  world.port = "silent";
  await wait(150);
  assert.equal(verdict(), FAULT.EDGE_FROZEN);
  assert.deepEqual(world.looked, [7]);
  assert.deepEqual(world.marks.map((mark) => mark.event), ["edgeFrozen"]);
  const info = world.marks[0]!.info as { silentMs: number; look: ThreadLook; openCalls: unknown; nvda: FrozenStack };
  assert.ok(info.silentMs >= 35, String(info.silentMs));
  assert.deepEqual(info.look, HUNG);
  assert.deepEqual(info.nvda, STUCK);
  assert.deepEqual(info.openCalls, { count: 1, first: [{ method: "Page.navigate", sentMsAgo: 9, waiting: false }] });
  const asked = world.asked;
  await wait(100); // longer than a silence and the pause after it
  await watch.settle();
  assert.equal(world.asked, asked, "nothing more is asked after the verdict");
  watch.disarm();
});

test("a failed look is marked and the capture is still edge-frozen", async () => {
  const { world, arm, verdict, watch } = watchOver({ look: async () => { throw new Error("secret text"); } });
  arm();
  await wait(20);
  world.port = "silent";
  await wait(150);
  assert.equal(verdict(), FAULT.EDGE_FROZEN);
  assert.deepEqual((world.marks[0]!.info as { look: unknown }).look, { ok: false, ms: 0, reason: "failed" });
  watch.disarm();
});

test("a refused connection, a port never heard and a browser that has ended are not a freeze", async () => {
  for (const scene of ["refused", "never heard", "ended"] as const) {
    const browser = { pid: 7, exitCode: null as number | null, signalCode: null };
    const { world, arm, verdict, watch } = watchOver({ browser });
    if (scene === "never heard") world.port = "silent";
    arm();
    await wait(20);
    if (scene === "refused") world.port = "refuses";
    if (scene === "ended") { browser.exitCode = 0; world.port = "silent"; }
    await wait(150);
    assert.deepEqual([verdict(), world.marks, world.looked], [null, [], []], scene);
    watch.disarm();
  }
});

test("a browser that ends during the look is not frozen", async () => {
  const browser = { pid: 7, exitCode: null as number | null, signalCode: null };
  const { world, arm, verdict, watch } = watchOver({ browser, look: async () => { browser.exitCode = 1; return HUNG; } });
  arm();
  await wait(20);
  world.port = "silent";
  await wait(150);
  assert.deepEqual([verdict(), world.marks], [null, []]);
  watch.disarm();
});

test("settle waits out a silence that has begun, and returns at once when the port answers", async () => {
  const { watch, world, arm, verdict } = watchOver({ askEveryMs: 10_000 });
  arm();
  await wait(5);
  await watch.settle();
  assert.equal(world.asked, 2);
  world.port = "silent";
  await watch.settle();
  assert.equal(verdict(), FAULT.EDGE_FROZEN);
  assert.equal(world.marks.length, 1);
  watch.disarm();
});

test("a disarmed watch says nothing", async () => {
  const { watch, world, arm, verdict } = watchOver();
  arm();
  await wait(20);
  world.port = "silent";
  await wait(10);
  watch.disarm();
  await wait(100);
  assert.deepEqual([verdict(), world.marks, world.looked], [null, [], []]);
});

test("an attempt under watch ends as edge-frozen while it is still running", async () => {
  const { watch, world, arm } = watchOver();
  const running = watchAttempt(watch, new Promise<string>(() => undefined));
  arm();
  await wait(20);
  world.port = "silent";
  await assert.rejects(running, { code: FAULT.EDGE_FROZEN });
});

test("the DevTools port is answered, refused or left open", async () => {
  const server: Server = createServer((_req, res) => { res.end("[]"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  assert.equal(await askDevToolsList(port)(new AbortController().signal), "answered");
  await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  assert.equal(await askDevToolsList(port)(new AbortController().signal), "refused");
});

test("closing a browser before the watch has one leaves it to watch the next; closing the watched one ends it", async () => {
  const { watch, world, arm, verdict } = watchOver();
  watch.closing(); // a start closes what an earlier one left
  arm();
  await wait(20);
  assert.ok(world.asked > 0);
  watch.closing();
  world.port = "silent";
  await wait(100);
  assert.equal(verdict(), null);
});

test("an Edge heard when it was prepared is frozen without answering again; one never heard is not", async () => {
  for (const [heard, frozen] of [[true, FAULT.EDGE_FROZEN], [false, null]] as const) {
    const { watch, world, verdict, browser } = watchOver();
    world.port = "silent";
    watch.arm(browser, () => undefined, heard);
    await wait(150);
    assert.deepEqual([verdict(), world.looked.length], [frozen, frozen ? 1 : 0], String(heard));
    watch.disarm();
  }
});
