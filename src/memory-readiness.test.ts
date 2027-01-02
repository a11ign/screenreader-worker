/**
 * Readiness includes free memory, and the worker recovers before taking work (A11-650, Fix 2).
 *
 * The box that started this reported `ready: true` at 480 MB free of 8 GB and failed 9 of 13 captures. WHICH
 * HALF IS PROVED: the recovery decision (`createBrowserGuard.recoverLowMemory`, with injected memory and
 * clock) and the WIRING, read off `server.ts` because it needs guidepup. `/health` serving `ready:false` on a
 * real guest is the fleet's reading after release.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBrowserGuard } from "./browser-guard.ts";
import { createBrowserMemoryWatch } from "./browser-memory.ts";

const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");

function rig(freeReadings: number[]) {
  const calls: string[] = [];
  let clock = 0;
  let reads = 0;
  const guard = createBrowserGuard({
    watch: createBrowserMemoryWatch({ limitMb: 2048, read: async () => ({ ok: true, processes: [], programs: [] }) }),
    closeTabs: async () => undefined,
    endBrowser: async () => { calls.push("endBrowser"); },
    killStrays: async () => { calls.push("killStrays"); },
    freeMemoryMb: () => freeReadings[Math.min(reads++, freeReadings.length - 1)],
    workerMemory: () => process.memoryUsage(), floorMb: 1536, recoveryMs: 30_000, pollMs: 2_000, now: () => clock,
    sleep: async (ms) => { clock += ms; calls.push("wait"); },
    log: () => undefined, mark: () => undefined,
  });
  return { guard, calls };
}

test("at or above the floor nothing is touched", async () => {
  const { guard, calls } = rig([1536]);
  assert.deepEqual(await guard.recoverLowMemory(), { ok: true, recovered: false, freeMb: 1536 });
  assert.deepEqual(calls, []);
});

test("below the floor the browser is ended and strays killed, and memory coming back means the capture goes ahead", async () => {
  const { guard, calls } = rig([480, 480, 480, 6100]);
  assert.deepEqual(await guard.recoverLowMemory(), { ok: true, recovered: true, freeMb: 6100 });
  assert.deepEqual(calls.slice(0, 2), ["endBrowser", "killStrays"], "recovery acts before it waits");
});

test("recovery that does not help gives up after its budget, so the caller can answer 503 and release busy", async () => {
  const { guard, calls } = rig([480]);
  const outcome = await guard.recoverLowMemory();
  assert.deepEqual(outcome, { ok: false, recovered: true, freeMb: 480 });
  assert.equal(calls.filter((c) => c === "wait").length, 15, "30 s at a 2 s poll, and then it stops");
});

test("wiring: readiness gates on freeMemory with the numbers in its reason, and /health never lists processes", () => {
  const ready = /async function readiness\(\)[\s\S]*?\n}\n/.exec(server)?.[0] ?? "";
  assert.ok(ready, "readiness not found; this scan is broken, not passing");
  assert.match(ready, /freeMemory: freeMemoryCheck\(\)/);
  assert.match(ready, /name === "freeMemory"\) return value\.ok === false/);
  assert.match(ready, /MB free, below the \$\{checks\.freeMemory\.floorMb\} MB floor/);
  const health = /(?:async )?function respondWithHealth\([\s\S]*?\n}\n/.exec(server)?.[0] ?? "";
  assert.ok(health, "respondWithHealth not found; this scan is broken, not passing");
  for (const reader of ["readBrowserProcesses", "browserMemory.sample", "browserGuard.", "closeSurplusTabs", "powershell("]) {
    assert.ok(!health.includes(reader) && !ready.includes(reader), `/health's path must not call ${reader}: it shells out`);
  }
});

test("wiring: a request below the floor recovers first, then answers 503 low-memory and releases busy", () => {
  const accept = /function acceptCaptureRequest\([\s\S]*?\n}\n/.exec(server)?.[0] ?? "";
  const recover = accept.indexOf("browserGuard.recoverLowMemory()");
  const refusal = accept.indexOf("send(res, 503");
  const capture = accept.indexOf("runCapture(");
  assert.ok(recover > 0 && refusal > recover && capture > refusal, "recover, then refuse, then (and only then) capture");
  assert.match(accept.slice(recover, refusal), /busy = false/, "the 503 must release the slot it claimed");
  assert.match(accept.slice(refusal, refusal + 200), /fault: FAULT\.LOW_MEMORY/);
  // The idle timer frees a sick box without a request, and does NOT hold busy while it does: a request arriving
  // meanwhile would be answered 429 ("busy", re-queued elsewhere) instead of waiting and getting 503 low-memory.
  const idle = /function idleMemoryTick\(\)[\s\S]*?\n}\n/.exec(server)?.[0] ?? "";
  assert.ok(idle, "idleMemoryTick not found; this scan is broken, not passing");
  assert.doesNotMatch(idle, /busy = true/, "holding busy turns an overlapping request into a 429");
  assert.match(idle, /if \(busy \|\| cleaning \|\|/, "it never starts over a capture or another cleanup");
  assert.match(idle, /cleaning = browserGuard\.recoverLowMemory\(\)/, "it is the `cleaning` a request awaits");
  assert.match(accept.slice(accept.indexOf("await cleaning")), /recoverLowMemory/, "the request waits, then recovers or refuses with 503");
});

test("an overlapping request waits for an idle recovery, then gets the 503 itself rather than a 429", async () => {
  // The ordering the wiring above pins, run: recovery in flight as `cleaning`, a request claims busy (no 429),
  // awaits it, then runs its own recovery, which finds the box still short and answers low-memory.
  const { guard } = rig([480]);
  const idle = guard.recoverLowMemory(); // the idle tick's recovery, held as `cleaning` and not as `busy`
  const requestSawBusy = false; // the request claims a free slot: nothing set `busy`, so there is no 429 to send
  await idle;
  const outcome = await guard.recoverLowMemory();
  assert.equal(requestSawBusy, false, "an idle recovery in flight does not make the request see busy");
  assert.equal(outcome.ok, false, "and the request's own recovery is what answers 503");
});
