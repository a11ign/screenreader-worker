// A11-679: the clean-state step ends the profile's browser first, and a capture on the wrong page ends it too.
// Every test runs on Linux with a fake process table over a REAL temporary profile, whose held stores are
// locked with chmod, so a delete genuinely fails until the fake process is ended.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endAfterPreReadFailure } from "./clean-capture.ts";
import {
  releaseProfile,
  PROFILE_RELEASE_MAX_MS, type ProfileSeams, type ProfileProcess,
} from "./profile-release.ts";
import { captureFault, FAULT } from "./capture-faults.ts";

const canLock = process.platform !== "win32" && process.getuid?.() !== 0;

function profileWithStores() {
  const root = mkdtempSync(join(tmpdir(), "a11-679-profile-"));
  for (const relative of ["Default/History", "Default/Sessions", "Default/Local Storage", "Local State", "Default/Preferences"]) {
    const path = join(root, ...relative.split("/"));
    mkdirSync(join(path, ".."), { recursive: true });
    if (/Storage$|IndexedDB|Service Worker|Cache$/.test(relative)) { mkdirSync(path, { recursive: true }); writeFileSync(join(path, "entry"), "x"); }
    else writeFileSync(path, "x");
  }
  return root;
}

type FakeProcess = ProfileProcess & { profile: string; holds: string[]; respawns?: number };

/** A fake process table over a real profile. `holds` are stores locked (parent dir read-only) while it lives. */
function fakeMachine(root: string, processes: FakeProcess[]) {
  let clock = 0;
  const log: string[] = [];
  const dirFor = (store: string) => join(root, ...store.split("/"), "..");
  const lock = (p: FakeProcess) => p.holds.forEach((s) => chmodSync(dirFor(s), 0o500));
  const unlock = (p: FakeProcess) => p.holds.forEach((s) => chmodSync(dirFor(s), 0o700));
  if (canLock) processes.filter((p) => p.profile === root).forEach(lock);
  const seams: ProfileSeams & { ended: number[][]; imageEnds: number } = {
    ended: [], imageEnds: 0,
    list: async () => ({ ok: true, processes: processes.filter((p) => p.profile === root).map(({ pid, type }) => ({ pid, type })) }),
    end: async (pids) => {
      seams.ended.push(pids); log.push("end");
      for (const pid of pids) {
        const p = processes.find((x) => x.pid === pid)!;
        if (p.respawns && p.respawns > 0) { p.respawns -= 1; continue; } // survives this end
        if (canLock) unlock(p);
        processes.splice(processes.indexOf(p), 1);
      }
    },
    endImage: async () => { seams.imageEnds += 1; processes.splice(0, processes.length, ...processes.filter((p) => p.profile !== root)); },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
  };
  const cleanup = () => { processes.forEach((p) => { if (canLock) try { unlock(p); } catch { /* gone */ } }); rmSync(root, { recursive: true, force: true }); };
  return { seams, log, cleanup, processes };
}

test("a browser on ANOTHER profile is never ended", async () => {
  const root = profileWithStores();
  const machine = fakeMachine(root, [
    { pid: 1, type: "browser", profile: "/other/profile", holds: [] },
    { pid: 2, type: "renderer", profile: root, holds: [] },
  ]);
  try {
    await releaseProfile(machine.seams);
    assert.deepEqual(machine.seams.ended, [[2]]);
    assert.deepEqual(machine.processes.map((p) => p.pid), [1]);
  } finally { machine.cleanup(); }
});

test("the wait for exit is bounded at 10 s on a fake clock, and the stuck process is listed under remaining", async () => {
  const root = profileWithStores();
  const machine = fakeMachine(root, [{ pid: 5, type: "browser", profile: root, holds: [], respawns: 99 }]);
  try {
    const ended = await releaseProfile(machine.seams);
    assert.equal(PROFILE_RELEASE_MAX_MS, 10_000);
    assert.deepEqual(ended.remaining, [5]);
    assert.ok(ended.waitedMs >= 10_000 && ended.waitedMs <= 10_250, `waited ${ended.waitedMs} ms`);
  } finally { machine.cleanup(); }
});

test("an unreadable process list is never read as gone: the wait keeps going to its bound", async () => {
  const root = profileWithStores();
  const machine = fakeMachine(root, [{ pid: 5, type: "browser", profile: root, holds: [] }]);
  let calls = 0;
  const seams = { ...machine.seams, list: async () => (++calls === 1 ? { ok: true as const, processes: [{ pid: 5, type: "browser" }] } : { ok: false as const, reason: "powershell timed out" }) };
  try {
    const ended = await releaseProfile(seams);
    assert.ok(ended.waitedMs >= 10_000);
    assert.deepEqual(ended.remaining, [5]);
  } finally { machine.cleanup(); }
});

test("when the list cannot be read the image-wide taskkill is awaited, and the mark carries listError", async () => {
  const root = profileWithStores();
  const machine = fakeMachine(root, [{ pid: 5, type: "browser", profile: root, holds: [] }]);
  let finished = false;
  const seams = {
    ...machine.seams,
    list: async () => ({ ok: false as const, reason: "powershell unavailable" }),
    endImage: async () => { await Promise.resolve(); await Promise.resolve(); finished = true; },
  };
  try {
    const ended = await releaseProfile(seams);
    assert.equal(finished, true, "releaseProfile returns only after the fallback has finished");
    assert.equal(ended.listError, "powershell unavailable");
    assert.deepEqual(ended.found, []);
  } finally { machine.cleanup(); }
});


test("a wrong-page failure also ends the whole profile; every pre-read failure stops the browser and the screen reader", async () => {
  const run = async (error: unknown, authenticated: boolean) => {
    const calls: string[] = [];
    await endAfterPreReadFailure(error, {
      authenticated,
      abandonAuthenticated: async () => { calls.push("abandon"); },
      endProfile: async (why) => { calls.push(`endProfile:${why}`); },
      stopBrowser: async () => { calls.push("stop"); },
    });
    return calls;
  };
  const wrong = captureFault(FAULT.WRONG_PAGE, "the browser is showing a, not b");
  assert.deepEqual(await run(wrong, false), ["stop", "endProfile:wrong page"], "NVDA is stopped too, then the whole profile ends");
  assert.deepEqual(await run(captureFault(FAULT.PAGE_NOT_CALMED, "x"), false), ["stop"]);
  assert.deepEqual(await run(new Error("boom"), false), ["stop"]);
  assert.deepEqual(await run(captureFault(FAULT.PAGE_NOT_CALMED, "x"), true), ["abandon"], "the authenticated path is unchanged");
  assert.deepEqual(await run(wrong, true), ["abandon", "endProfile:wrong page"]);
});

test("captureWithNvda's pre-read steps call the real collaborators with this capture's browser, and a failing cleanup is marked, not thrown", async () => {
  const { preReadFailureSteps } = await import("./capture-core.ts");
  const calls: unknown[][] = [];
  const marks: string[] = [];
  const diag = { mark: (event: string) => { marks.push(event); } };
  const browser = { id: "launched" };
  const authentication = { end: async () => undefined };
  const steps = preReadFailureSteps(
    { authentication, diag: diag as never, browser, app: { id: "edge" } as never },
    {
      endCaptureProfile: async (...args: unknown[]) => { calls.push(["endCaptureProfile", ...args.slice(1)]); throw new Error("taskkill failed"); },
      stopAndCleanup: async (_d: unknown, b: unknown) => { calls.push(["stopAndCleanup", b]); },
      abandonAuthenticated: async (c: unknown) => { calls.push(["abandon", c]); },
    } as never,
  );
  assert.equal(steps.authenticated, true);
  await steps.endProfile("wrong page");
  await steps.stopBrowser();
  await steps.abandonAuthenticated();
  assert.deepEqual(calls[0], ["endCaptureProfile", "wrong page", { id: "edge" }]);
  assert.deepEqual(calls[1], ["stopAndCleanup", browser]);
  assert.deepEqual(calls[2], ["abandon", { authentication, diag, browser, }]);
  assert.deepEqual(marks, ["cleanupFailed"], "the failed profile end is marked and does not replace the capture's own error");
  assert.equal(preReadFailureSteps({ authentication: null, diag: diag as never, browser, app: {} as never }).authenticated, false);
});
