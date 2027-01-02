// A11-1046: every capture gets its own screen reader and its own profile, and says how. The screen readers, the browser
// processes and the DevTools side are stubs; the profiles are real folders.
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { afterAll, beforeAll, beforeEach, expect, rs, test } from "@rstest/core";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as browserSession from "./browser-session.ts" with { rstest: "importActual" };
import { cleanStartRecord } from "./clean-start.ts";
import type { StartRequest } from "./prepared-start.ts";
import { createDiagnostics } from "./capture-pure.ts";
import * as frozenPage from "./frozen-page.ts" with { rstest: "importActual" };
import * as captureWindow from "./capture-window.ts" with { rstest: "importActual" };
import {
  endPreparedStart, finishLater, openFrozenPage, openPage, prepareNextStart, startScreenReader, startTaken, stopAndCleanup,
  endCaptureBrowser, failIfBrowserLost,
} from "./capture-setup.ts";
import { createEdgeWatch, watchAttempt } from "./edge-freeze.ts";
import { boxErrors } from "./box-errors.ts";
import { captureFault, FAULT } from "./capture-faults.ts";
import { setAsideFailedAttempt, type EarlierAttempt } from "./earlier-attempts.ts";
import { dumpFolder, NO_DUMP, readEdgeDump } from "./edge-crash-dump.ts";
import { STAND_IN_FACTS, standInDump } from "./edge-crash-dump-stand-in.ts";
import * as edgeDump from "./edge-crash-dump.ts" with { rstest: "importActual" };

type Child = EventEmitter & { exitCode: number | null; signalCode: string | null; kill: () => boolean; profile: string; args: string[] };
const world = rs.hoisted(() => ({ readers: [] as string[], nvdaRunning: false, processes: "", alreadyRunning: false, closeExitCode: 0, children: [] as unknown[], order: [] as string[], ownStarts: [] as Record<string, unknown>[] }));
const children = () => world.children as Child[];

rs.mock("@guidepup/guidepup", () => ({
  nvda: {
    keyboardCommands: {},
    start: async () => {
      if (world.alreadyRunning) throw new Error("NVDA is already running");
      world.readers.push("guidepup"); world.order.push("reader"); world.nvdaRunning = true;
    },
    spokenPhraseLog: async () => [],
    stop: async () => { world.nvdaRunning = false; },
  },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));
rs.mock("./own-nvda/session.ts", () => ({
  ownNvdaSession: () => ({
    start: async (options: Record<string, unknown>) => { world.ownStarts.push(options); world.readers.push("own"); world.order.push("reader"); world.nvdaRunning = true; },
    stop: async () => { world.nvdaRunning = false; },
    beginCapture: () => {},
    keyboardCommands: {},
  }),
}));
rs.mock("node:child_process", () => ({
  spawn: (_exe: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      exitCode: null, signalCode: null, pid: 9, unref() {}, kill: () => true,
      profile: args.join(" ").match(/--user-data-dir=(\S+)/)?.[1] ?? "", args,
    });
    if (child.profile.includes("captures")) { world.children.push(child); world.order.push("browser"); } // not the seed's own
    else setImmediate(() => { (child as { exitCode: number | null }).exitCode = 0; child.emit("exit", 0, null); });
    return child;
  },
  execFile: (_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) =>
    done(null, world.nvdaRunning ? `"nvda.exe","42","Console","1","1 K"` : "INFO: No tasks are running which match the specified criteria."),
  execFileSync: () => "",
  spawnSync: () => ({ status: 1 }),
}));
rs.mock("./capture-window.ts", () => ({ ...captureWindow, sizeCaptureWindow: async () => { world.order.push("size"); } }));
rs.mock("./frozen-page.ts", () => ({ ...frozenPage, openFrozenGuard: async () => { throw new Error("no guard here"); } }));
rs.mock("./edge-crash-dump.ts", () => ({ ...edgeDump, readEdgeDump: rs.fn(edgeDump.readEdgeDump) }));
rs.mock("./powershell.ts", () => ({ powershell: async () => ({ ok: true, stdout: world.processes }) }));
rs.mock("./browser-session.ts", () => ({
  ...browserSession,
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  waitForPageTarget: async () => true,
  forgetLaunchPage: async () => true,
  navigateExisting: async () => ({ loadedBy: "load" }),
  closeBrowserOverCdp: async () => {
    const open = (world.children as Child[]).filter((child) => child.exitCode === null);
    setImmediate(() => open.forEach((child) => { child.exitCode = world.closeExitCode; child.emit("exit", child.exitCode, null); }));
    return true;
  },
}));

const folder = mkdtempSync(join(tmpdir(), "clean-start-"));
beforeAll(() => {
  writeFileSync(join(folder, "nvda.exe"), "");
  // Where the edge preset looks, as one file name on this OS: a browser with no executable has no process to hold.
  writeFileSync(`${folder}/\\Microsoft\\Edge\\Application\\msedge.exe`, "");
  rs.stubEnv("ProgramFiles", `${folder}/`);
  rs.stubEnv("ProgramFiles(x86)", `${folder}/`);
  rs.stubEnv("A11Y_OWN_NVDA_DIR", folder);
  rs.stubEnv("A11Y_EDGE_PROFILE", join(folder, "profile"));
});
afterAll(() => {
  rs.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});
beforeEach(async () => {
  await endPreparedStart("test");
  world.readers.length = 0;
  world.processes = "";
  world.alreadyRunning = false;
  world.closeExitCode = 0;
  world.children.length = 0;
  world.order.length = 0;
  world.ownStarts.length = 0;
});

type Backend = "guidepup" | "own";

/** The start of one capture, as `captureWithNvda` makes it, ended as after its answer. */
async function capture(backend: Backend, diag = createDiagnostics()) {
  let reader: Awaited<ReturnType<typeof startScreenReader>> | undefined;
  const beforeBrowser = async () => { reader = await startScreenReader(diag, { backend }); };
  const browser = await openPage("http://127.0.0.1/page", diag, { backend, beforeBrowser });
  const taken = startTaken();
  finishLater(browser);
  return { taken, reader };
}
const open = () => children().filter((child) => child.exitCode === null);

test.each(["guidepup", "own"] as const)("two captures in a row get two screen readers and two profiles (%s)", async (backend) => {
  const first = await capture(backend);
  await prepareNextStart();
  const second = await capture(backend);
  expect([first.reader, second.reader]).toEqual(["new", "new"]);
  expect(world.readers).toEqual([backend, backend]);
  expect(new Set(children().map((child) => child.profile)).size).toBe(2);
  expect(second.taken).toMatchObject({ notPreparedBecause: null, partsMs: { browser: expect.any(Number), screenReader: expect.any(Number) } });
});

test.each(["guidepup", "own"] as const)("NVDA starts before Edge, made inside the capture and made ahead (%s)", async (backend) => {
  await capture(backend);
  expect(world.order).toEqual(["reader", "browser", "size"]);
  world.order.length = 0;
  await prepareNextStart();
  expect(world.order).toEqual(["reader", "browser", "size"]);
});

test("a frozen capture's pair made ahead keeps its one-host launch line, or its Edge could reach any host", async () => {
  const frozen = { frozenPage: { clock: "2026-01-01T00:00:00.000Z" } };
  await expect(openFrozenPage("http://127.0.0.1/page", createDiagnostics(), frozen)).rejects.toThrow("no guard here");
  await prepareNextStart();
  expect(open().map((child) => child.args.join(" "))).toEqual([expect.stringContaining(frozenPage.resolverRuleSwitch("127.0.0.1"))]);
});

test("another backend's request ends what was prepared and starts new", async () => {
  await capture("guidepup");
  await prepareNextStart();
  const own = await capture("own");
  expect(own.taken.notPreparedBecause).toBe("it was made for another backend, browser launch line or tree recording");
  expect(world.readers).toEqual(["guidepup", "guidepup", "own"]);
});

test.each([
  ["the browser", () => { open()[0]!.exitCode = 1; }],
  ["NVDA", () => { world.nvdaRunning = false; }],
])("a prepared start whose %s has gone is not used", async (_name, lose) => {
  await capture("guidepup");
  await prepareNextStart();
  lose();
  const next = await capture("guidepup");
  expect(next.taken.notPreparedBecause).toBe("a process of it had gone");
  expect(next.reader).toBe("new");
});

test("the record says what happened: not prepared and why, or prepared and how old", () => {
  const facts = { waitedMs: 3, partsMs: { browser: 1_500 }, marks: [{ event: "browseBufferFresh" }] };
  expect(cleanStartRecord({ ...facts, notPreparedBecause: "none was made", preparedAgeMs: null })).toEqual({
    screenReader: "new", browserProfile: "new", prepared: false, notPreparedBecause: "none was made", startedOn: "about:blank",
    bufferRefreshed: false, preparedAgeMs: null, waitedMs: 3, seconds: { browser: 1.5 },
  });
  const prepared = cleanStartRecord({ ...facts, notPreparedBecause: null, preparedAgeMs: 4_000, marks: [{ event: "browseBufferRefreshed" }] });
  expect(prepared).toMatchObject({ prepared: true, preparedAgeMs: 4_000, bufferRefreshed: true });
  expect(prepared).not.toHaveProperty("notPreparedBecause");
});

test("a browser of an earlier capture that will not end fails the capture: it cannot start clean", { timeout: 30_000 }, async () => {
  world.processes = JSON.stringify([{ ProcessId: 4312, Name: "msedge.exe", CommandLine: `msedge.exe --user-data-dir=${join(folder, "profile")}`, WorkingSetSize: 1 }]);
  const diag = createDiagnostics();
  await expect(capture("guidepup", diag)).rejects.toMatchObject({ code: "browser-state-not-cleared" });
  // A11-1086: the 10 s profile release, at its value.
  const { waitedMs } = diag.entries.find((entry) => entry.event === "profileProcessesEnded") as unknown as { waitedMs: number };
  expect(waitedMs).toBeGreaterThanOrEqual(10_000);
  expect(waitedMs).toBeLessThan(11_000);
  expect(children()).toHaveLength(0);
  expect(world.nvdaRunning).toBe(false); // started before Edge, and ended with the capture that could not have one
});

test("a capture whose NVDA will not start as new keeps no NVDA", async () => {
  const beforeBrowser = async () => { world.nvdaRunning = true; throw new Error("adopted"); };
  await expect(openPage("http://127.0.0.1/page", createDiagnostics(), { beforeBrowser })).rejects.toThrow("adopted");
  await startScreenReader(createDiagnostics()); // the next one starts, over whatever the failure left
  expect(children()).toHaveLength(0);
});

test("an NVDA that would not stop is not made ready as a new one", async () => {
  await capture("guidepup");
  world.alreadyRunning = true;
  await prepareNextStart();
  world.alreadyRunning = false;
  const next = await capture("guidepup");
  expect(next.taken.notPreparedBecause).toContain("would not stop");
  expect(next.reader).toBe("new");
});

/** A11-1151: the moment of the crash entries made while `run` crashes a launched browser. */
async function momentsOf(run: () => Promise<unknown>) {
  const before = boxErrors.recent().length;
  await run();
  // A11-1183: the entry is made once the dump has been looked for, a wait on the stand-in clock between real reads of the folder.
  while (boxErrors.recent().length === before) await rs.advanceTimersByTimeAsync(100);
  return boxErrors.recent().slice(before).map((entry) => [entry.kind, entry.during]);
}
const crashNow = (child: Child) => { child.exitCode = 0xc0000005; child.emit("exit", child.exitCode, null); };

test("a crash says whether no capture had the browser yet, one had it, or it was being closed", async () => {
  await capture("guidepup");
  await prepareNextStart();
  expect(await momentsOf(async () => crashNow(open()[0]!))).toEqual([["browser-crashed", "waiting"]]);

  await endPreparedStart("test");
  await prepareNextStart();
  expect(await momentsOf(async () => {
    await openPage("http://127.0.0.1/page", createDiagnostics(), { beforeBrowser: async () => startScreenReader(createDiagnostics()) });
    expect(startTaken().notPreparedBecause).toBeNull();
    crashNow(open()[0]!);
  })).toEqual([["browser-crashed", "capture"]]);

  await endPreparedStart("test");
  expect(await momentsOf(async () => {
    await capture("own");
    expect(startTaken().notPreparedBecause).not.toBeNull();
    crashNow(open().at(-1)!);
  })).toEqual([["browser-crashed", "capture"]]);

  world.closeExitCode = 0xc0000005;
  const browser = await openPage("http://127.0.0.1/page", createDiagnostics(), {});
  expect(await momentsOf(() => stopAndCleanup(createDiagnostics(), browser))).toEqual([["browser-crashed", "closing"]]);
});

// A11-1151: the memory guard's end is this worker's own, so the check before the answer says nothing of that browser.
test("a browser the memory guard ended is not judged lost", async () => {
  const browser = await openPage("http://127.0.0.1/page", createDiagnostics(), {});
  await endCaptureBrowser(() => undefined);
  expect(browser!.exitCode).toBe(0);
  await expect(failIfBrowserLost(browser, createDiagnostics(), async () => false)).resolves.toBeUndefined();
});

/** A11-1161: a watch that says in `world.order` what is asked of it, over the attempt that runs `during`. */
async function underWatch(during: () => Promise<unknown>) {
  const watch = createEdgeWatch({ askList: async () => "answered" });
  await watchAttempt({
    ...watch,
    arm: () => { world.order.push("armed"); },
    settle: async () => { world.order.push(`look, with ${open().length} browser open and NVDA ${world.nvdaRunning ? "up" : "stopped"}`); return false; },
  }, during().then(() => undefined));
}

test("a capture's watch starts on its browser, and speaks before NVDA is stopped or Edge closed", async () => {
  await underWatch(async () => {
    const browser = await openPage("http://127.0.0.1/page", createDiagnostics(), { beforeBrowser: async () => startScreenReader(createDiagnostics()) });
    await stopAndCleanup(createDiagnostics(), browser);
  });
  const seen = world.order.filter((step) => step === "armed" || step.startsWith("look"));
  expect(seen.slice(0, 2)).toEqual(["armed", "look, with 1 browser open and NVDA up"]);
});

test("the memory guard and the hard timeout let the watch speak before they close Edge", async () => {
  await underWatch(async () => {
    await openPage("http://127.0.0.1/page", createDiagnostics(), {});
    await endCaptureBrowser(() => undefined);
  });
  expect(world.order.find((step) => step.startsWith("look"))).toMatch(/^look, with 1 browser open/);
});

/** A11-1161: an attempt under a real watch whose port never answers, and how often its thread was looked at. */
async function withSilentPort(during: () => Promise<unknown>) {
  let looks = 0;
  const watch = createEdgeWatch({
    askList: () => new Promise<never>(() => undefined),
    look: async () => { looks += 1; return { ok: true, ms: 0, hung: true, chain: [], cycle: false, endsAt: null }; },
    silenceMs: 1_000,
  });
  let fault: unknown = null;
  const attempt = watchAttempt(watch, during().then(() => new Promise<void>(() => undefined)));
  attempt.catch((error: { code?: string }) => { fault = error.code; });
  await rs.advanceTimersByTimeAsync(5_000);
  return { fault, looks };
}

test("a prepared Edge that stops answering before the capture takes it ends as edge-frozen, with one look", async () => {
  await capture("guidepup");
  await prepareNextStart();
  const seen = await withSilentPort(() => openPage("http://127.0.0.1/page", createDiagnostics(), {
    backend: "guidepup", beforeBrowser: async () => startScreenReader(createDiagnostics(), { backend: "guidepup" }),
  }));
  expect(startTaken().notPreparedBecause).toBeNull();
  expect(seen).toEqual({ fault: "edge-frozen", looks: 1 });
});

test("an Edge the attempt launched itself is not called frozen before its port has answered", async () => {
  await endPreparedStart("this test launches its own");
  const seen = await withSilentPort(() => openPage("http://127.0.0.1/page", createDiagnostics(), {}));
  expect(startTaken().notPreparedBecause).not.toBeNull();
  expect(seen).toEqual({ fault: null, looks: 0 });
});

test("a frozen Edge the worker ends is recorded as ended for that, not by the memory guard", async () => {
  await openPage("http://127.0.0.1/page", createDiagnostics(), {});
  const marks: unknown[] = [];
  await endCaptureBrowser((event, info) => { if (event === "browserDiscarded") marks.push(info); }, "edge frozen");
  expect(marks).toEqual([{ why: "edge frozen" }]);
});

test.each(["openPage", "openFrozenPage"] as const)("a freeze under %s leaves its mark, with what was seen, in the capture's diagnostics", async (how) => {
  await endPreparedStart("this test launches its own");
  let asked = 0;
  const watch = createEdgeWatch({
    askList: () => (asked++ === 0 ? Promise.resolve("answered" as const) : new Promise<never>(() => undefined)),
    look: async () => ({ ok: true, ms: 0, hung: true, chain: [], cycle: false, endsAt: null }),
    askEveryMs: 1, silenceMs: 1_000,
  });
  const diag = createDiagnostics();
  const attempt = watchAttempt(watch, (async () => {
    const browser = how === "openPage"
      ? await openPage("http://127.0.0.1/page", diag, {})
      : await openFrozenPage("http://127.0.0.1/page", diag, { frozenPage: { clock: "2026-01-01T00:00:00.000Z" } });
    await stopAndCleanup(diag, browser as Parameters<typeof stopAndCleanup>[1]);
  })());
  attempt.catch(() => undefined);
  const mark = () => (diag.entries as { event?: string; look?: { hung?: boolean } }[]).find((entry) => entry.event === "edgeFrozen");
  // The start writes real profile folders between its waits, so the clock is moved in steps.
  for (let step = 0; step < 500 && !mark(); step += 1) {
    await rs.advanceTimersByTimeAsync(100);
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(mark()?.look?.hung).toBe(true);
});

/** A11-1183: a capture whose browser ends with a crash, with what `dump` leaves under its profile, ended as a failed capture is. */
async function crashedCapture(dump: Buffer | null) {
  const diag = createDiagnostics();
  const browser = await openPage("http://127.0.0.1/page", diag, {});
  const child = open()[0]!;
  if (dump) {
    mkdirSync(dumpFolder(child.profile), { recursive: true });
    writeFileSync(join(dumpFolder(child.profile), "a.dmp"), dump);
  }
  const before = boxErrors.recent().length;
  const exitedAt = Date.now();
  crashNow(child);
  let done = false;
  const ended = stopAndCleanup(diag, browser).then(() => { done = true; });
  // The wait for a dump that never comes is on the stand-in clock, between real reads of the folder.
  while (!done) await rs.advanceTimersByTimeAsync(100);
  await ended;
  const earlier: EarlierAttempt[] = [];
  setAsideFailedAttempt(diag.entries, { from: 0, to: diag.entries.length }, captureFault(FAULT.BROWSER_LOST, "lost"), earlier);
  return { crash: earlier[0]!.crash, entries: boxErrors.recent().slice(before), exitedAt, profile: child.profile };
}

test.each([["a dump", standInDump(), STAND_IN_FACTS], ["no dump", null, NO_DUMP]] as const)(
  "A11-1183: with %s, the attempt and the box's one entry hold the same values, and the profile is removed", async (_name, dump, expected) => {
    const { crash, entries, exitedAt, profile } = await crashedCapture(dump);
    expect(crash).toEqual(expected);
    expect(entries).toEqual([expect.objectContaining({ kind: "browser-crashed", exitCode: "0xc0000005", ...expected })]);
    expect(Math.abs(Date.parse(entries[0]!.at) - exitedAt)).toBeLessThan(100);
    expect(existsSync(profile)).toBe(false);
  });

test("A11-1183: a capture that goes well starts no dump read", async () => {
  rs.mocked(readEdgeDump).mockClear();
  const diag = createDiagnostics();
  const browser = await openPage("http://127.0.0.1/page", diag, {});
  await stopAndCleanup(diag, browser);
  expect(rs.mocked(readEdgeDump)).not.toHaveBeenCalled();
  expect(diag.entries.filter((entry) => entry.event === "browserCrash")).toEqual([]);
});

test("A11-1183: a browser that stopped answering without ending has no dump to read, and the attempt says so", async () => {
  const diag = createDiagnostics();
  const browser = await openPage("http://127.0.0.1/page", diag, {});
  await expect(failIfBrowserLost(browser, diag, async () => false)).rejects.toMatchObject({ code: FAULT.BROWSER_LOST });
  expect(diag.entries.find((entry) => entry.event === "browserCrash")).toMatchObject(NO_DUMP);
  await stopAndCleanup(diag, browser);
});

/** One of our NVDA's captures, started as `captureWithNvda` asks for it: what is `asked` says whether with the tree record. */
async function captureByOwn(asked: Pick<StartRequest, "treeRecording">) {
  const diag = createDiagnostics();
  const { treeRecording } = asked;
  const beforeBrowser = async () => { await startScreenReader(diag, { backend: "own", treeRecording }); };
  const browser = await openPage("http://127.0.0.1/page", diag, { backend: "own", treeRecording, beforeBrowser });
  return { taken: startTaken(), browser, diag };
}
const recorded = () => world.ownStarts.map((options) => options.treeRecording === true);

test("the next NVDA is made ready without the tree record, and a capture asking for the record starts its own (A11-1258)", async () => {
  const first = await captureByOwn({ treeRecording: true });
  finishLater(first.browser);
  await prepareNextStart();
  const next = await captureByOwn({ treeRecording: true });
  expect(next.taken.notPreparedBecause).toBe("it was made for another backend, browser launch line or tree recording");
  expect(recorded()).toEqual([true, false, true]);
});

test("a capture without the tree record takes the NVDA made ready after one with it (A11-1258)", async () => {
  const first = await captureByOwn({ treeRecording: true });
  finishLater(first.browser);
  await prepareNextStart();
  const next = await captureByOwn({ treeRecording: false });
  expect(next.taken.notPreparedBecause).toBeNull();
  expect(recorded()).toEqual([true, false]);
});

test("a restart in the middle of a capture keeps the tree record, and no start after the capture has it (A11-1258)", async () => {
  const { browser, diag } = await captureByOwn({ treeRecording: true });
  await stopAndCleanup(diag, browser as Parameters<typeof stopAndCleanup>[1]);
  await startScreenReader(createDiagnostics(), { backend: "own" });
  expect(recorded()).toEqual([true, false]);
  await captureByOwn({ treeRecording: true });
  world.nvdaRunning = false;
  await startScreenReader(createDiagnostics(), { backend: "guidepup" });
  await startScreenReader(createDiagnostics(), { backend: "own", treeRecording: true });
  await startScreenReader(createDiagnostics());
  expect(recorded().slice(-2)).toEqual([true, true]);
});

test("a frozen capture's NVDA is made with the tree record too (A11-1258)", async () => {
  const clock = "2026-01-01T00:00:00.000Z";
  const launch = (asked: Pick<StartRequest, "treeRecording">) =>
    expect(openFrozenPage("http://127.0.0.1/page", createDiagnostics(), { ...asked, backend: "own", frozenPage: { clock } })).rejects.toThrow("no guard here");
  await launch({ treeRecording: false });
  await prepareNextStart();
  await launch({ treeRecording: true });
  expect(startTaken().notPreparedBecause).toBe("it was made for another backend, browser launch line or tree recording");
});
