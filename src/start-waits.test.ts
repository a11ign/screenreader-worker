// A11-1046, step 1, at the capture path: what `nvda.start` is given, what is marked around a start and a stop, the
// retry that waits for the failed NVDA to go, and the browser closed by request whose exit frees the profile.
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
beforeEach(() => standInTimers.useStandInClock());
afterEach(() => standInTimers.useRealClock());
import { afterAll, afterEach, beforeEach, describe, expect, rs, test } from "@rstest/core";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const world = rs.hoisted(() => ({
  startOptions: [] as unknown[], startFailures: 0, stopFails: false, writesLog: null as null | (() => void),
  tasklist: [] as string[], quits: 0, onQuit: null as null | (() => void), powershell: 0, spawned: 0,
}));

rs.mock("@guidepup/guidepup", () => ({
  nvda: {
    keyboardCommands: { readLine: {} },
    perform: async () => undefined,
    lastSpokenPhrase: async () => "a line",
    clearSpokenPhraseLog: async () => undefined,
    spokenPhraseLog: async () => ["a line"],
    start: async (options: unknown) => {
      world.startOptions.push(options);
      world.writesLog?.();
      if (world.startFailures > 0) { world.startFailures -= 1; throw new Error("Timed out waiting for NVDA to be running"); }
    },
    stop: async () => { if (world.stopFails) throw new Error("quit timed out"); },
  },
  windowsActivate: async () => undefined,
  windowsQuit: async () => { world.quits += 1; world.onQuit?.(); },
}));
rs.mock("node:child_process", () => ({
  spawn: () => { world.spawned += 1; return { pid: 9, on() { return this; }, unref() {} }; },
  execFile: (_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) =>
    done(null, world.tasklist.shift() ?? "INFO: No tasks are running which match the specified criteria."),
  execFileSync: () => "",
  spawnSync: () => ({ status: 1 }),
}));
rs.mock("./powershell.ts", () => ({ powershell: async () => { world.powershell += 1; return { ok: true, stdout: "" }; } }));

import { createDiagnostics } from "./capture-pure.ts";
import {
  ensureSpeechChannel, focusBrowserWindow, forgetScreenReader, launchBrowser, shutdownScreenReader, startBrowser, startScreenReader, stopAndCleanup, warmUpScreenReader,
} from "./capture-setup.ts";
import { browserFor } from "./browsers.ts";
import { closeBrowserOverCdp } from "./browser-session.ts";

const folder = mkdtempSync(join(tmpdir(), "start-waits-"));
const saved = { TMPDIR: process.env.TMPDIR, profile: process.env.A11Y_BROWSER_PROFILE };
process.env.TMPDIR = folder; // where `os.tmpdir()` puts guidepup's NVDA log
process.env.A11Y_BROWSER_PROFILE = join(folder, "profile");
afterAll(() => {
  if (saved.TMPDIR === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved.TMPDIR;
  if (saved.profile === undefined) delete process.env.A11Y_BROWSER_PROFILE; else process.env.A11Y_BROWSER_PROFILE = saved.profile;
  rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => {
  Object.assign(world, { startOptions: [], startFailures: 0, stopFails: false, writesLog: null, tasklist: [], quits: 0, onQuit: null, powershell: 0, spawned: 0 });
});
afterEach(async () => {
  await shutdownScreenReader();
  forgetScreenReader();
});

const events = (diag: ReturnType<typeof createDiagnostics>) => diag.entries.map((e) => e.event);
const found = (diag: ReturnType<typeof createDiagnostics>, event: string) => diag.entries.find((e) => e.event === event) as Record<string, unknown> | undefined;
const start = (diag: ReturnType<typeof createDiagnostics>, timeStart = false) => startScreenReader(diag, { backend: "guidepup", timeStart });
/** The capture's next step after a start: NVDA speaks, and only then is its log read. */
const firstSpeech = (diag: ReturnType<typeof createDiagnostics>) => ensureSpeechChannel(diag);

const PLAIN = { restoreUserScreenReader: false, captureOptions: { initialTimeout: 500 } };
const LOG = "INFO - __main__ (10:00:00.000) - MainThread (1):\nStarting NVDA version 2026.3.2\nINFO - core.main (10:00:02.000) - MainThread (1):\nNVDA initialized\n";
const nvdaLog = () => join(folder, "nvda.log");

describe("starting NVDA", () => {
  test("without timeStart it is started exactly as before, and the ask is marked", async () => {
    const diag = createDiagnostics();
    await start(diag);
    expect(world.startOptions).toStrictEqual([PLAIN]);
    expect(events(diag)).toEqual(["nvdaStartAsked", "nvdaStart"]);
    await firstSpeech(diag);
    expect(found(diag, "nvdaStartStages")).toBeUndefined();
  });

  test("with timeStart NVDA logs at DEBUG, and this start's stages are read once", async () => {
    world.writesLog = () => writeFileSync(nvdaLog(), LOG);
    const diag = createDiagnostics();
    await start(diag, true);
    expect(world.startOptions).toStrictEqual([{ ...PLAIN, settings: { general: { loggingLevel: "DEBUG" } } }]);
    await firstSpeech(diag);
    await firstSpeech(diag);
    expect(diag.entries.filter((e) => e.event === "nvdaStartStages")).toHaveLength(1);
    expect(found(diag, "nvdaStartStages")?.stages).toEqual([{ stage: "Starting NVDA version 2026.3.2", atMs: 0 }, { stage: "NVDA initialized", atMs: 2000 }]);
  });

  test("an earlier start's log is never read as this one's", async () => {
    writeFileSync(nvdaLog(), LOG);
    const diag = createDiagnostics();
    await start(diag, true);
    await firstSpeech(diag);
    expect(found(diag, "nvdaStartStages")?.stages).toBeNull();
  });

  test("a failed start waits only until the failed NVDA has gone, not a set 8 s", async () => {
    world.startFailures = 1;
    world.tasklist = [`"nvda.exe","42","Console","1","1 K"`];
    const diag = createDiagnostics();
    const began = Date.now();
    await start(diag);
    expect(Date.now() - began).toBeLessThan(4_000);
    expect(found(diag, "nvdaGoneWait")?.gone).toBe(true);
    expect(world.tasklist).toEqual([]); // the running row was read, and the next read said gone
    expect(world.startOptions).toHaveLength(2);
  });

  test("a start that fails both times still says how long NVDA's parts took, and fails", async () => {
    world.startFailures = 2;
    world.writesLog = () => writeFileSync(nvdaLog(), LOG);
    const diag = createDiagnostics();
    await expect(start(diag, true)).rejects.toThrow("nvda.start failed");
    expect(found(diag, "nvdaStart")?.ok).toBe(false);
    expect(found(diag, "nvdaStartStages")?.stages).toHaveLength(2);
  });
});

test("a warm-up after a timed capture starts NVDA without the debug log", async () => {
  await start(createDiagnostics(), true);
  await stopAndCleanup(createDiagnostics(), null);
  await warmUpScreenReader();
  expect(world.startOptions.at(-1)).toStrictEqual(PLAIN);
});

describe("stopping NVDA", () => {
  test.each([[false, true], [true, false]])("marks the ask and the end (quit fails: %s)", async (stopFails, ok) => {
    await start(createDiagnostics());
    world.stopFails = stopFails;
    const stopped = await shutdownScreenReader();
    expect(stopped.map((e) => e.event)).toEqual(stopFails ? ["nvdaQuitAsked", "nvdaGone", "nvdaStop"] : ["nvdaQuitAsked", "nvdaGone"]);
    expect((stopped[1] as Record<string, unknown>).ok).toBe(ok);
  });
});

class FakeBrowser extends EventEmitter {
  exitCode: number | null = null;
  signalCode: string | null = null;
  kills = 0;
  kill() { this.kills += 1; return true; }
  leave() { this.exitCode = 0; this.emit("exit", 0, null); }
}

/** A DevTools endpoint that takes `Browser.close`, after which `browser` exits; or none at all. */
function devTools(browser: FakeBrowser | null) {
  const sent: string[] = [];
  rs.stubGlobal("fetch", async () => {
    if (!browser) throw new Error("ECONNREFUSED");
    return { json: async () => ({ webSocketDebuggerUrl: "ws://127.0.0.1/devtools/browser/x" }) };
  });
  rs.stubGlobal("WebSocket", class extends EventTarget {
    constructor() { super(); setImmediate(() => this.dispatchEvent(new Event("open"))); }
    send(text: string) {
      sent.push((JSON.parse(text) as { method: string }).method);
      this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify({ id: 1, result: {} }) }));
      setImmediate(() => browser!.leave());
    }
    close() {}
  });
  return sent;
}

const app = browserFor();
const close = async (browser: FakeBrowser) => {
  const diag = createDiagnostics();
  await stopAndCleanup(diag, browser);
  return diag;
};
const cleanStart = async () => {
  const diag = createDiagnostics();
  await startBrowser(diag, app, []);
  return found(diag, "profileProcessesEnded")!;
};

describe("the close request on a socket that goes wrong", () => {
  afterEach(() => { rs.unstubAllGlobals(); });

  /** A socket that says `events` when `Browser.close` is sent (or on connecting), and never a reply. */
  function droppingSocket(when: "connect" | "send") {
    rs.stubGlobal("fetch", async () => ({ json: async () => ({ webSocketDebuggerUrl: "ws://127.0.0.1/x" }) }));
    rs.stubGlobal("WebSocket", class extends EventTarget {
      constructor() { super(); setImmediate(() => (when === "connect" ? this.drop() : this.dispatchEvent(new Event("open")))); }
      send() { this.drop(); }
      drop() { this.dispatchEvent(new Event("error")); this.dispatchEvent(new Event("close")); }
      close() {}
    });
  }

  test.each([["send", true], ["connect", false]] as const)("a socket that fails on %s: the request was taken is %s", async (when, taken) => {
    droppingSocket(when);
    await expect(closeBrowserOverCdp(1_000)).resolves.toBe(taken);
  });

  test("a reply that is not JSON is a request not taken, not a crash", async () => {
    rs.stubGlobal("fetch", async () => ({ json: async () => ({ webSocketDebuggerUrl: "ws://127.0.0.1/x" }) }));
    rs.stubGlobal("WebSocket", class extends EventTarget {
      constructor() { super(); setImmediate(() => this.dispatchEvent(new Event("open"))); }
      send() { this.dispatchEvent(Object.assign(new Event("message"), { data: "<html>" })); }
      close() {}
    });
    await expect(closeBrowserOverCdp(1_000)).resolves.toBe(false);
  });
});

describe("closing the browser", () => {
  afterEach(() => { rs.unstubAllGlobals(); });

  // Keep this the file's first close: the flag it reads is the worker's own, set at boot.
  test("the first close of a worker also closes by image name, for a browser an earlier one left", async () => {
    const first = new FakeBrowser();
    devTools(first);
    await close(first);
    expect(world.quits).toBe(1);
    const second = new FakeBrowser();
    devTools(second);
    await close(second);
    expect(world.quits).toBe(1);
  });

  test("it is asked to close over DevTools, and its exit means no process search at the next clean start", async () => {
    const browser = new FakeBrowser();
    const sent = devTools(browser);
    const diag = await close(browser);
    expect(sent).toEqual(["Browser.close"]);
    expect(world.quits).toBe(0);
    expect(browser.kills).toBe(0);
    expect(events(diag)).toEqual(["browserCloseAsked", "browserClosed"]);
    expect(found(diag, "browserClosed")).toMatchObject({ forced: false, by: "Browser.close" });

    expect(await cleanStart()).toMatchObject({ ownedBrowserExited: true, waitedMs: 0 });
    expect(world.powershell).toBe(0);
    await cleanStart(); // the signal is used once
    expect(world.powershell).toBeGreaterThan(0);
  });

  test("a launch after the exit makes the next clean start look again", async () => {
    const browser = new FakeBrowser();
    devTools(browser);
    await close(browser);
    launchBrowser("about:blank", createDiagnostics(), app);
    await cleanStart();
    expect(world.powershell).toBeGreaterThan(0);
  });

  test("a browser that cannot be asked is closed by image name, and the next clean start looks", async () => {
    const browser = new FakeBrowser();
    devTools(null);
    world.onQuit = () => setImmediate(() => browser.leave());
    const diag = await close(browser);
    expect(world.quits).toBe(1);
    expect(found(diag, "browserCloseRequestFailed")).toMatchObject({ asked: false });
    expect(found(diag, "browserClosed")).toMatchObject({ forced: false });
    await cleanStart();
    expect(world.powershell).toBeGreaterThan(0);
  });

  // A11-1086: the 8 s exit bound at its value, once for the request and once for the close by image name.
  test("a browser that takes the close and never exits is waited for 8 s each way, then killed", async () => {
    const browser = new FakeBrowser();
    devTools(browser);
    browser.leave = () => {};
    const began = Date.now();
    const diag = await close(browser);
    expect(Date.now() - began).toBeGreaterThanOrEqual(16_000);
    expect(Date.now() - began).toBeLessThan(17_000);
    expect(found(diag, "browserClosed")).toMatchObject({ forced: true });
    expect(browser.kills).toBe(1);
  });

  test("a browser whose process had already gone is not waited for", async () => {
    const browser = new FakeBrowser();
    browser.exitCode = 0;
    const sent = devTools(browser);
    const began = Date.now();
    const diag = await close(browser);
    expect(Date.now() - began).toBeLessThan(4_000);
    expect(sent).toEqual([]);
    expect(found(diag, "browserClosed")).toMatchObject({ alreadyExited: true });
    // What it left or handed off to is looked for at once, since no exit will say it has gone.
    expect(found(diag, "profileProcessesEnded")).toMatchObject({ why: "browser had already exited" });
    expect(world.powershell).toBeGreaterThan(0);
  });
});

test("after guidepup's activate, which can start a browser on another profile, a close also goes by image name", async () => {
  const before = new FakeBrowser();
  devTools(before);
  await close(before); // the worker's first close, which goes by image name anyway
  rs.stubGlobal("fetch", async () => { throw new Error("ECONNREFUSED"); });
  // Long enough for the DevTools route to fail, so the fallback that launches is reached.
  await focusBrowserWindow(5_000, createDiagnostics());
  const after = new FakeBrowser();
  devTools(after);
  world.quits = 0;
  await close(after);
  expect(world.quits).toBe(1);
  rs.unstubAllGlobals();
}, 20_000);
