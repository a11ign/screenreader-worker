// A11-679: the clean-state step ends the profile's browser first, and a capture on the wrong page ends it too.
// Every test runs on Linux with a fake process table over a REAL temporary profile, whose held stores are
// locked with chmod, so a delete genuinely fails until the fake process is ended.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearPageState, writeCleanExit } from "./browser-profile.ts";
import { PAGE_STATE_STORES, startCleanCapture, endAfterPreReadFailure, type CleanStartSteps } from "./clean-capture.ts";
import {
  releaseProfile, parseHolders, describeHolders, holdersCommand, readHolders, RESTART_MANAGER_TYPE,
  PROFILE_RELEASE_MAX_MS, type ProfileSeams, type ProfileProcess,
} from "./profile-release.ts";
import { captureFault, FAULT } from "./capture-faults.ts";

const canLock = process.platform !== "win32" && process.getuid?.() !== 0;

function profileWithStores() {
  const root = mkdtempSync(join(tmpdir(), "a11-679-profile-"));
  for (const relative of [...PAGE_STATE_STORES, "Local State", "Default/Preferences"]) {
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

/** `startCleanCapture` wired to the fake machine and the real `clearPageState`. */
function wire(root: string, machine: ReturnType<typeof fakeMachine>, holders: CleanStartSteps["holders"]) {
  const events: string[] = [];
  const marks: { event: string; detail: Record<string, unknown> }[] = [];
  const steps: CleanStartSteps = {
    closeReusable: async () => { events.push("close"); },
    endProfile: async () => { events.push("end"); return releaseProfile(machine.seams); },
    clear: () => { events.push("clear"); return clearPageState(root); },
    recordCleanExit: () => { events.push("cleanExit"); return writeCleanExit(root); },
    holders: async (failed) => { events.push("holders"); return holders(failed); },
    mark: (event, detail) => { events.push(`mark:${event}`); marks.push({ event, detail }); },
    refuse: (failed, who) => captureFault(FAULT.BROWSER_STATE_NOT_CLEARED, `could not delete ${failed.join(", ")} from the browser profile: ${who}`),
  };
  return { steps, events, marks };
}
const none = async () => ({ ok: true as const, holders: [] });

test("a leftover browser holding History and Sessions is ended, the stores go, and the launch goes ahead", { skip: !canLock }, async () => {
  const root = profileWithStores();
  const machine = fakeMachine(root, [{ pid: 4312, type: "browser", profile: root, holds: ["Default/History", "Default/Sessions"] }]);
  const { steps, events, marks } = wire(root, machine, none);
  try {
    await startCleanCapture(steps); // resolves = the launch goes ahead
    assert.deepEqual(events, 
      ["close", "end", "mark:profileProcessesEnded", "clear", "mark:browserStateCleared", "cleanExit", "mark:browserExitState"]);
    assert.deepEqual((marks[0]!.detail as { found: unknown }).found, [{ pid: 4312, type: "browser" }]);
    assert.deepEqual((marks[1]!.detail as { failed: string[] }).failed, []);
    assert.equal(existsSync(join(root, "Default", "History")), false);
    assert.equal(existsSync(join(root, "Default", "Sessions")), false);
    assert.equal(existsSync(join(root, "Local State")), true);
  } finally { machine.cleanup(); }
});

test("the profileProcessesEnded mark is written even when nothing was found", async () => {
  const root = profileWithStores();
  const machine = fakeMachine(root, []);
  const { steps, marks } = wire(root, machine, none);
  try {
    await startCleanCapture(steps);
    assert.equal(marks[0]!.event, "profileProcessesEnded");
    assert.deepEqual(marks[0]!.detail, { found: [], remaining: [], waitedMs: 0 });
  } finally { machine.cleanup(); }
});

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

test("a process that survives the first end is ended again, the one retry clears the store, and attempts is 2", { skip: !canLock }, async () => {
  const root = profileWithStores();
  // Survives the first end AND the poll: the first release gives up on it after 10 s of fake time.
  const machine = fakeMachine(root, [{ pid: 7, type: "browser", profile: root, holds: ["Default/History"], respawns: 1 }]);
  const { steps, events, marks } = wire(root, machine, none);
  try {
    await startCleanCapture(steps);
    assert.deepEqual(events.filter((e) => e === "end" || e === "clear"), ["end", "clear", "end", "clear"]);
    const cleared = marks.find((m) => m.event === "browserStateCleared")!.detail as { attempts: number; failed: string[] };
    assert.equal(cleared.attempts, 2);
    assert.deepEqual(cleared.failed, []);
    assert.equal(existsSync(join(root, "Default", "History")), false);
  } finally { machine.cleanup(); }
});

test("a holder that never lets go refuses the capture, names it, and takes exactly one retry", { skip: !canLock }, async () => {
  const root = profileWithStores();
  const machine = fakeMachine(root, [{ pid: 4312, type: "browser", profile: root, holds: ["Default/History"], respawns: 99 }]);
  const asked: string[][] = [];
  const { steps, events } = wire(root, machine, async (failed) => {
    asked.push(failed);
    return { ok: true, holders: [{ pid: 4312, name: "msedge.exe" }] };
  });
  try {
    await assert.rejects(() => startCleanCapture(steps), (error: Error & { code?: string }) =>
      error.code === "browser-state-not-cleared" && /Default\/History/.test(error.message) && /held by msedge\.exe \(pid 4312\)/.test(error.message));
    assert.equal(asked.length, 1);
    assert.ok(asked[0]!.includes("Default/History"), "the locked store is what the holders are asked about");
    assert.equal(events.filter((e) => e === "clear").length, 2, "one try and one retry, no more");
    assert.equal(events.filter((e) => e === "end").length, 2);
  } finally { machine.cleanup(); }
});

test("holders that find nothing, or fail, are said so and no process is invented", () => {
  assert.equal(describeHolders({ ok: true, holders: [] }), "no process was found holding them");
  assert.equal(describeHolders({ ok: false, reason: "timed out after 15000ms" }), "the holder could not be read: timed out after 15000ms");
  assert.equal(describeHolders({ ok: true, holders: [{ pid: 4312, name: "msedge.exe" }, { pid: 9, name: "unknown" }] }),
    "held by msedge.exe (pid 4312), unknown (pid 9)");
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

test("the holders are asked only when a store is still locked after the retry", async () => {
  const root = profileWithStores();
  const machine = fakeMachine(root, []);
  let asked = 0;
  const { steps } = wire(root, machine, async () => { asked += 1; return { ok: true, holders: [] }; });
  try {
    await startCleanCapture(steps);
    assert.equal(asked, 0);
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
    { authentication, diag: diag as never, browser, reuseBrowser: false, app: { id: "edge" } as never },
    {
      endCaptureProfile: async (...args: unknown[]) => { calls.push(["endCaptureProfile", ...args.slice(1)]); throw new Error("taskkill failed"); },
      stopAndCleanup: async (_d: unknown, b: unknown, o: unknown) => { calls.push(["stopAndCleanup", b, o]); },
      abandonAuthenticated: async (c: unknown) => { calls.push(["abandon", c]); },
    } as never,
  );
  assert.equal(steps.authenticated, true);
  await steps.endProfile("wrong page");
  await steps.stopBrowser();
  await steps.abandonAuthenticated();
  assert.deepEqual(calls[0], ["endCaptureProfile", "wrong page", { id: "edge" }]);
  assert.deepEqual(calls[1], ["stopAndCleanup", browser, { keepScreenReader: false, reuseBrowser: false }]);
  assert.deepEqual(calls[2], ["abandon", { authentication, diag, browser, reuseBrowser: false }]);
  assert.deepEqual(marks, ["cleanupFailed"], "the failed profile end is marked and does not replace the capture's own error");
  assert.equal(preReadFailureSteps({ authentication: null, diag: diag as never, browser, reuseBrowser: false, app: {} as never }).authenticated, false);
});

test("Restart Manager: the script names the API, and one object, an array and nothing are all read", async () => {
  for (const name of ["RmStartSession", "RmRegisterResources", "RmGetList", "RmEndSession", "rstrtmgr.dll"]) {
    assert.ok(RESTART_MANAGER_TYPE.includes(name), name);
  }
  assert.deepEqual(parseHolders('{"pid":4312,"name":"msedge.exe"}'), [{ pid: 4312, name: "msedge.exe" }]);
  assert.deepEqual(parseHolders('[{"pid":4312,"name":"msedge.exe"},{"pid":9,"name":"explorer.exe"}]').map((h) => h.pid), [4312, 9]);
  assert.deepEqual(parseHolders(""), []);
  assert.deepEqual(parseHolders("  \n"), []);
  const command = holdersCommand(["C:\\p\\it's\\History"]);
  assert.ok(command.includes("'C:\\p\\it''s\\History'"), "a quote in a path is doubled, not left to end the string");
  assert.deepEqual(await readHolders(["x"], async () => ({ ok: true, stdout: '{"pid":3,"name":"a.exe"}' })), { ok: true, holders: [{ pid: 3, name: "a.exe" }] });
  const failed = await readHolders(["x"], async () => ({ ok: false, reason: "no powershell" }));
  assert.deepEqual(failed, { ok: false, reason: "no powershell" });
  const garbled = await readHolders(["x"], async () => ({ ok: true, stdout: "not json" }));
  assert.equal(garbled.ok, false);
});
