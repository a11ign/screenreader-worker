/**
 * While a capture runs, a browser process over the limit ends the browser and fails the capture with
 * `renderer-over-limit` (A11-650, Fix 3). A watchdog, not a JS heap flag: the flag bounds only V8's heap, and
 * would change every capture's browser command line, which this repo treats as evidence.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBrowserGuard, type BrowserGuardDependencies } from "./browser-guard.ts";
import { createBrowserMemoryWatch, type BrowserProcess } from "./browser-memory.ts";
import { faultCode, FAULT } from "./capture-faults.ts";

const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");

function rig(read: () => BrowserProcess[]) {
  const calls: string[] = [];
  const marks: string[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => ({ ok: true, processes: read(), programs: [] }) }),
    closeTabs: async () => { calls.push("closeTabs"); },
    endBrowser: async () => { calls.push("endBrowser"); },
    killStrays: async () => undefined, freeMemoryMb: () => 6000, workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 0,
    log: () => undefined, mark: (event) => marks.push(event),
  });
  return { guard, calls, marks };
}

test("a process over the limit mid-capture ends the browser and fails the capture, naming it", async () => {
  let processes: BrowserProcess[] = [{ pid: 3, type: "renderer", mb: 900 }];
  const { guard, calls, marks } = rig(() => processes);
  const capture = guard.beginCapture();
  let outcome: unknown = "pending";
  void Promise.race([new Promise((r) => setTimeout(r, 1_000, "capture still running")), capture.failure])
    .then((v) => { outcome = v; }, (e) => { outcome = e; });

  await guard.watchTick();
  assert.deepEqual(calls, [], "under the limit nothing happens");

  processes = [{ pid: 3, type: "renderer", mb: 5300 }];
  await guard.watchTick();
  assert.deepEqual(calls, ["endBrowser"]);
  assert.deepEqual(marks, ["boxMemory", "rendererMemory", "rendererMemory", "browserEnded"], "the box, one mark per tick, then the end");
  await new Promise((r) => setImmediate(r));
  assert.equal(faultCode(outcome), FAULT.RENDERER_OVER_LIMIT);
  assert.match((outcome as Error).message, /renderer process 3 at 5300 MB \(limit 2048 MB\)/);
});

test("the browser is ended once, not on every tick until the capture notices", async () => {
  const { guard, calls } = rig(() => [{ pid: 3, type: "renderer", mb: 5300 }]);
  const capture = guard.beginCapture();
  capture.failure.catch(() => undefined);
  await guard.watchTick();
  await guard.watchTick();
  assert.deepEqual(calls, ["endBrowser"]);
});

test("a tick after the capture has ended, or before one began, ends nothing", async () => {
  const { guard, calls } = rig(() => [{ pid: 3, type: "renderer", mb: 5300 }]);
  await guard.watchTick();
  const capture = guard.beginCapture();
  capture.end();
  await guard.watchTick();
  assert.deepEqual(calls, [], "a leftover timer must never end the NEXT capture's browser");
});

test("renderer-over-limit is a declared fault and is not retried locally", async () => {
  assert.equal(FAULT.RENDERER_OVER_LIMIT, "renderer-over-limit");
  const { isLocallyRecoverable } = await import("./worker-recovery.ts");
  assert.equal(isLocallyRecoverable(Object.assign(new Error(), { code: FAULT.RENDERER_OVER_LIMIT })), false,
    "the page is what grew, so the same page on a fresh browser would grow again");
});

test("wiring: runCapture races the capture against the watchdog and samples on a timer for its own lifetime", () => {
  const run = /async function runCapture\([\s\S]*?\n}\n/.exec(server)?.[0] ?? "";
  assert.match(run, /Promise\.race\(\[captureWithLocalRecovery\([^\n]*watchdog\.failure\]\)|raceWithDialogWatch\([\s\S]*?captureWithLocalRecovery\([^\n]*watchdog\.failure\)/);
  assert.match(run, /setInterval\([^\n]*browserGuard\.watchTick/);
  assert.match(run, /finally \{\s*clearInterval\(watchTimer\)/, "the timer must not outlive the capture");
});

test("a tick that began in one capture cannot end the next capture's browser", async () => {
  let release: () => void = () => undefined;
  let hold = false;
  const calls: string[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => {
      if (hold) await new Promise<void>((r) => { release = r; });
      return { ok: true, processes: [{ pid: 3, type: "renderer", mb: 5300 }], programs: [] };
    } }),
    closeTabs: async () => undefined, endBrowser: async () => { calls.push("endBrowser"); },
    killStrays: async () => undefined, freeMemoryMb: () => 6000, workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 0, log: () => undefined, mark: () => undefined,
  });
  const first = guard.beginCapture();
  hold = true;
  const tick = guard.watchTick(); // sampling while capture 1 runs
  await new Promise((r) => setImmediate(r));
  first.end();
  guard.beginCapture().failure.catch(() => undefined); // capture 2 arms before the old tick resolves
  release();
  await tick;
  assert.deepEqual(calls, []);
});

function unreadableRig() {
  const calls: string[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => ({ ok: false, reason: "timed out after 8000ms" }) }),
    closeTabs: async () => { calls.push("closeTabs"); }, endBrowser: async () => { calls.push("endBrowser"); },
    killStrays: async () => undefined, freeMemoryMb: () => 6000, workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 0, log: () => undefined, mark: () => undefined,
  });
  return { guard, calls };
}

test("an unreadable process list is not read as under the limit: after a capture the browser is ended", async () => {
  const { guard, calls } = unreadableRig();
  await guard.afterCapture({ abandoned: false });
  assert.deepEqual(calls, ["closeTabs", "endBrowser"]);
});

test("mid-capture, one unreadable tick is tolerated and three in a row end the browser as renderer-over-limit", async () => {
  const { guard, calls } = unreadableRig();
  const capture = guard.beginCapture();
  let outcome: unknown = "pending";
  capture.failure.catch((e) => { outcome = e; });
  await guard.watchTick();
  await guard.watchTick();
  assert.deepEqual(calls, [], "a slow PowerShell call must not fail a healthy capture");
  await guard.watchTick();
  assert.deepEqual(calls, ["endBrowser"]);
  await new Promise((r) => setImmediate(r));
  assert.equal(faultCode(outcome), FAULT.RENDERER_OVER_LIMIT);
  assert.match((outcome as Error).message, /could not be read for 3 checks in a row \(timed out/);
});

test("a readable tick resets the unreadable count", async () => {
  let readable = false;
  const calls: string[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => readable
      ? { ok: true, processes: [], programs: [] } : { ok: false, reason: "timed out" } }),
    closeTabs: async () => undefined, endBrowser: async () => { calls.push("endBrowser"); },
    killStrays: async () => undefined, freeMemoryMb: () => 6000, workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 0, log: () => undefined, mark: () => undefined,
  });
  guard.beginCapture().failure.catch(() => undefined);
  await guard.watchTick(); await guard.watchTick();
  readable = true; await guard.watchTick();
  readable = false; await guard.watchTick(); await guard.watchTick();
  assert.deepEqual(calls, [], "2 + reset + 2 never reaches 3 in a row");
});

test("each tick of a capture adds one rendererMemory mark, in order; a tick after it ended adds none (A11-700)", async () => {
  const sizes = [400, 900, 1700];
  let tick = 0;
  const marked: { event: string; info?: Record<string, unknown> }[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => ({ ok: true, processes: [
      { pid: 1, type: "browser", mb: 100 }, { pid: 3, type: "renderer", mb: sizes[tick++] ?? 1700 }], programs: [] }) }),
    closeTabs: async () => undefined, endBrowser: async () => undefined, killStrays: async () => undefined,
    freeMemoryMb: () => 6000, workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 0, log: () => undefined,
    mark: (event, info) => marked.push({ event, info }),
  });
  const capture = guard.beginCapture();
  await guard.watchTick(); await guard.watchTick(); await guard.watchTick();
  assert.deepEqual(marked.map((m) => m.event), ["boxMemory", "rendererMemory", "rendererMemory", "rendererMemory"]);
  const ticks = marked.slice(1);
  assert.deepEqual(ticks.map((m) => m.info?.largestMb), [400, 900, 1700]);
  assert.equal(ticks[0].info?.processType, "renderer");
  assert.equal(ticks[0].info?.processCount, 2);
  assert.equal(ticks[0].info?.atMs, undefined, "the server stamps the capture-relative atMs; the guard must not overwrite it");
  capture.end();
  await guard.watchTick();
  assert.equal(marked.length, 4, "a tick after the capture ended adds no mark");
});

test("the capture's marks say what the box had free at its start and at each tick, and what held it (A11-1095)", async () => {
  let free = 6100;
  const named = ["msedge.exe", "p1.exe", "p2.exe", "p3.exe", "p4.exe", "p5.exe", "NVDA.exe", "node.exe"];
  const programs = [800, 700, 600, 500, 400, 300, 200, 100].map((mb, i) => ({ name: named[i], mb, count: 1 }));
  const marked: { event: string; info?: Record<string, unknown> }[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => ({ ok: true, processes: [], programs }) }),
    closeTabs: async () => undefined, endBrowser: async () => undefined, killStrays: async () => undefined,
    freeMemoryMb: () => free, workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 0, log: () => undefined,
    mark: (event, info) => marked.push({ event, info }),
  });
  guard.beginCapture();
  assert.deepEqual([...marked], [{ event: "boxMemory", info: { freeMb: 6100 } }]);
  free = 2500;
  await guard.watchTick();
  assert.equal(marked[1].info?.freeMb, 2500);
  assert.deepEqual(marked[1].info?.programs, programs.slice(0, 6), "the 6 largest are named");
  assert.deepEqual(marked[1].info?.tracked, [programs[0], programs[6], programs[7]], "Edge, NVDA and node, however small");
  assert.equal(marked[1].info?.programsMb, 3600, "all of them are summed");
});

test("a throwing mark sink does not stop the watchdog ending an over-limit browser (A11-700)", async () => {
  const calls: string[] = [];
  const logged: string[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => ({ ok: true, processes: [{ pid: 3, type: "renderer", mb: 5300 }], programs: [] }) }),
    closeTabs: async () => undefined, endBrowser: async () => { calls.push("endBrowser"); }, killStrays: async () => undefined,
    freeMemoryMb: () => 6000, workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 0, log: (line) => logged.push(line),
    mark: (event) => { if (event !== "browserEnded") throw new Error("sink gone"); },
  });
  guard.beginCapture().failure.catch(() => undefined);
  await guard.watchTick();
  assert.deepEqual(calls, ["endBrowser"]);
  assert.deepEqual(logged.filter((line) => line.includes("could not record")),
    ["  could not record the boxMemory mark: sink gone", "  could not record the rendererMemory mark: sink gone"]);
});

const MB = 1024 * 1024;

/** The marks of one tick where `workerMemory` reads the worker's own, and what was logged. */
async function tickWith(workerMemory: BrowserGuardDependencies["workerMemory"]) {
  const marked: Parameters<BrowserGuardDependencies["mark"]>[] = [];
  const logged: string[] = [];
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => ({ ok: true, processes: [], programs: [] }) }),
    closeTabs: async () => undefined, endBrowser: async () => undefined, killStrays: async () => undefined,
    freeMemoryMb: () => 6000, workerMemory, floorMb: 1536, recoveryMs: 0, log: (line) => { logged.push(line); },
    mark: (...made) => { marked.push(made); },
  });
  guard.beginCapture();
  await guard.watchTick();
  return { mark: marked.find(([event]) => event === "rendererMemory")?.[1], logged };
}

test("a tick's mark says what the worker's own node process holds, in MB (A11-1245)", async () => {
  const { mark } = await tickWith(() => ({ rss: 1400 * MB, heapUsed: 900 * MB, heapTotal: 1100 * MB, external: 20 * MB + 1, arrayBuffers: 3.6 * MB }));
  assert.deepEqual(mark?.worker, { rssMb: 1400, heapUsedMb: 900, heapTotalMb: 1100, externalMb: 20, arrayBuffersMb: 4 });
});

test("a reading of the worker's memory that throws leaves the rest of the mark as it was (A11-1245)", async () => {
  const { mark, logged } = await tickWith(() => { throw new Error("no usage"); });
  assert.deepEqual(mark, { largestMb: 0, processType: null, processCount: 0, freeMb: 6000, programs: [], tracked: [], programsMb: 0 });
  assert.deepEqual(logged, ["  could not read the worker's memory: no usage"]);
});
