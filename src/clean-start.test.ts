// A11-1046: every capture gets its own screen reader and its own profile, and says how. The screen readers, the browser
// processes and the DevTools side are stubs; the profiles are real folders.
import { afterAll, beforeAll, beforeEach, expect, rs, test } from "@rstest/core";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as browserSession from "./browser-session.ts" with { rstest: "importActual" };
import { cleanStartRecord, requestedCleanStartMode } from "./clean-start.ts";
import { createDiagnostics } from "./capture-pure.ts";
import {
  endPreparedStart, finishLater, openPage, prepareNextStart, startScreenReader, startTaken,
} from "./capture-setup.ts";

type Child = EventEmitter & { exitCode: number | null; signalCode: string | null; kill: () => boolean; profile: string };
const world = rs.hoisted(() => ({ readers: [] as string[], nvdaRunning: false, processes: "", alreadyRunning: false, children: [] as unknown[] }));
const children = () => world.children as Child[];

rs.mock("@guidepup/guidepup", () => ({
  nvda: {
    keyboardCommands: {},
    start: async () => {
      if (world.alreadyRunning) throw new Error("NVDA is already running");
      world.readers.push("guidepup"); world.nvdaRunning = true;
    },
    spokenPhraseLog: async () => [],
    stop: async () => { world.nvdaRunning = false; },
  },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));
rs.mock("./own-nvda/session.ts", () => ({
  ownNvdaSession: () => ({
    start: async () => { world.readers.push("own"); world.nvdaRunning = true; },
    stop: async () => { world.nvdaRunning = false; },
    beginCapture: () => {},
    keyboardCommands: {},
  }),
}));
rs.mock("node:child_process", () => ({
  spawn: (_exe: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      exitCode: null, signalCode: null, pid: 9, unref() {}, kill: () => true,
      profile: args.join(" ").match(/--user-data-dir=(\S+)/)?.[1] ?? "",
    });
    if (child.profile.includes("captures")) world.children.push(child); // not the seed's own
    else setImmediate(() => { (child as { exitCode: number | null }).exitCode = 0; child.emit("exit", 0, null); });
    return child;
  },
  execFile: (_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) =>
    done(null, world.nvdaRunning ? `"nvda.exe","42","Console","1","1 K"` : "INFO: No tasks are running which match the specified criteria."),
  execFileSync: () => "",
  spawnSync: () => ({ status: 1 }),
}));
rs.mock("./powershell.ts", () => ({ powershell: async () => ({ ok: true, stdout: world.processes }) }));
rs.mock("./browser-session.ts", () => ({
  ...browserSession,
  waitForPageTarget: async () => true,
  forgetLaunchPage: async () => true,
  navigateExisting: async () => ({ loadedBy: "load" }),
  closeBrowserOverCdp: async () => {
    const open = (world.children as Child[]).filter((child) => child.exitCode === null);
    setImmediate(() => open.forEach((child) => { child.exitCode = 0; child.emit("exit", 0, null); }));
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
  world.children.length = 0;
});

type Backend = "guidepup" | "own";

/** The start of one capture, as `captureWithNvda` makes it, ended as after its answer. */
async function capture(backend: Backend) {
  const diag = createDiagnostics();
  const browser = await openPage("http://127.0.0.1/page", diag, { backend });
  const taken = startTaken();
  const reader = await startScreenReader(diag, { backend });
  finishLater(browser);
  return { taken, reader };
}
const open = () => children().filter((child) => child.exitCode === null);

test.each(["guidepup", "own"] as const)("two captures in a row get two screen readers and two profiles (%s)", async (backend) => {
  const first = await capture(backend);
  await prepareNextStart("both-ahead");
  const second = await capture(backend);
  expect([first.reader, second.reader]).toEqual(["new", "new"]);
  expect(world.readers).toEqual([backend, backend]);
  expect(new Set(children().map((child) => child.profile)).size).toBe(2);
  expect(second.taken).toMatchObject({ notPreparedBecause: null, partsMs: { browser: expect.any(Number), screenReader: expect.any(Number) } });
});

test.each([["browser-ahead", 2, 1], ["in-capture", 1, 1]] as const)("%s: what is made between the captures", async (mode, browsers, readers) => {
  await capture("guidepup");
  await prepareNextStart(mode);
  expect([children().length, world.readers.length]).toEqual([browsers, readers]);
  expect(open()).toHaveLength(browsers - 1);
});

test("another backend's request ends what was prepared and starts new", async () => {
  await capture("guidepup");
  await prepareNextStart("both-ahead");
  const own = await capture("own");
  expect(own.taken.notPreparedBecause).toBe("it was made for another backend or browser launch line");
  expect(world.readers).toEqual(["guidepup", "guidepup", "own"]);
});

test.each([
  ["the browser", () => { open()[0]!.exitCode = 1; }],
  ["NVDA", () => { world.nvdaRunning = false; }],
])("a prepared start whose %s has gone is not used", async (_name, lose) => {
  await capture("guidepup");
  await prepareNextStart("both-ahead");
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

test("the trial field takes three values, and none means both ahead", () => {
  expect(requestedCleanStartMode(undefined)).toBe("both-ahead");
  expect(requestedCleanStartMode("in-capture")).toBe("in-capture");
  expect(() => requestedCleanStartMode("both")).toThrow("cleanStartMode is one of");
});

test("a browser of an earlier capture that will not end fails the capture: it cannot start clean", { timeout: 30_000 }, async () => {
  world.processes = JSON.stringify([{ ProcessId: 4312, CommandLine: `msedge.exe --user-data-dir=${join(folder, "profile")}`, WorkingSetSize: 1 }]);
  await expect(capture("guidepup")).rejects.toMatchObject({ code: "browser-state-not-cleared" });
  expect(children()).toHaveLength(0);
});

test("an NVDA that would not stop is not made ready as a new one", async () => {
  await capture("guidepup");
  world.alreadyRunning = true;
  await prepareNextStart("both-ahead");
  world.alreadyRunning = false;
  const next = await capture("guidepup");
  expect(next.taken.notPreparedBecause).toContain("would not stop");
  expect(next.reader).toBe("new");
});
