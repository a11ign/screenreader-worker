/** A11-1061: what a capture and a browser launch say of the box, through the REAL `runCapture`, `launchBrowser` and `/health`. */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { rs } from "@rstest/core";
// First: the actual capture-core imports the mocked module while it loads.
import * as edgeFreeze from "./edge-freeze.ts" with { rstest: "importActual" };
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };

const script = rs.hoisted(() => ({
  attempts: [] as string[], hold: null as Promise<void> | null, made: 0,
  /** A11-1161: what a frozen attempt and the worker did, in order; and what ends the frozen attempt, which closing its browser does. */
  order: [] as string[], endFrozenAttempt: null as (() => void) | null, portSilent: false,
  /** Whether the worker believes an NVDA runs, which is all a stop goes by. */
  readerRunning: false,
}));

// The real watch, over a stand-in port and look, with short times.
rs.mock("./edge-freeze.ts", () => ({
  ...edgeFreeze,
  createEdgeWatch: () => edgeFreeze.createEdgeWatch({
    askList: () => (script.portSilent ? new Promise<never>(() => undefined) : Promise.resolve("answered" as const)),
    look: async () => ({ ok: true, ms: 1, hung: true, chain: [], cycle: false, endsAt: null }),
    askEveryMs: 5, silenceMs: 20,
  }),
}));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  captureWithNvda: async () => {
    await script.hold;
    script.made += 1;
    const next = script.attempts.shift();
    script.readerRunning = true;
    script.order.push(`attempt ${script.made} starts`);
    if (next === "frozen") {
      // The port answers once, then nothing does, and the attempt hangs until its browser is closed.
      edgeFreeze.armEdgeWatch(null, () => undefined);
      await new Promise((done) => setTimeout(done, 1));
      script.portSilent = true;
      await new Promise<void>((done) => { script.endFrozenAttempt = done; });
      await new Promise((done) => setTimeout(done, 50));
      script.order.push("frozen attempt ends");
      script.portSilent = false;
      throw new Error("its browser was closed under it");
    }
    if (next) {
      const { captureFault, FAULT } = await import("./capture-faults.ts");
      if (next === "dialog") throw captureFault(FAULT.PAGE_JS_DIALOG, "a dialog");
      throw captureFault(next === "browser" ? FAULT.BROWSER_LOST : FAULT.OWN_NVDA_SOCKET_CLOSED, "lost");
    }
    return { transcript: [`words of attempt ${script.made}`], diagnostics: [] };
  },
  endCaptureBrowser: async () => { script.endFrozenAttempt?.(); script.endFrozenAttempt = null; },
  forgetScreenReader: () => { script.readerRunning = false; },
  shutdownScreenReader: async () => {
    if (script.readerRunning) script.order.push("NVDA stopped");
    script.readerRunning = false;
    return [];
  },
  prepareNextStart: async () => undefined,
  endPreparedStart: async () => undefined,
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { runCapture, server } from "./server.ts";
import { browserOfferedNoPage, endCaptureBrowser, launchBrowser } from "./capture-setup.ts";
import { boxErrors } from "./box-errors.ts";

const since = (count: number) => boxErrors.recent().slice(count).map((e) => [e.kind, e.reader]);

async function answered(attempts: string[], opts: Record<string, unknown> = {}) {
  script.attempts = [...attempts];
  let code = 0;
  let body = "";
  const res = { writeHead: (status: number) => { code = status; }, end: (text: string) => { body = text; }, once: () => undefined };
  await runCapture(res, { url: "http://127.0.0.1/", opts, captureId: undefined });
  return { code, body: JSON.parse(body) as { transcript?: string[]; earlierAttempts?: { fault?: string }[] } };
}
const capture = async (attempts: string[], opts: Record<string, unknown> = {}) => (await answered(attempts, opts)).code;

test("a fault the worker's own retry clears is still recorded, with the reader that was asked for", async () => {
  const before = boxErrors.recent().length;
  assert.equal(await capture(["browser"]), 200);
  assert.deepEqual(since(before), [["browser-crashed", "guidepup"]]);
});

test("each failed attempt is recorded once, the retry's too", async () => {
  const before = boxErrors.recent().length;
  assert.equal(await capture(["socket", "socket"], { screenReaderBackend: "own" }), 500);
  assert.deepEqual(since(before), [["reader-crashed", "own"], ["reader-crashed", "own"]]);
});

test("/health tells the errors while a capture runs", async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  let release = () => {};
  script.hold = new Promise<void>((done) => { release = done; });
  try {
    const running = capture([]);
    boxErrors.record("disk-low", "none", "while-running");
    const { port } = server.address() as AddressInfo;
    const body = await (await fetch(`http://127.0.0.1:${port}/health`)).json() as { recentErrors: { id: string }[] };
    assert.equal(body.recentErrors.at(-1)!.id, "while-running");
    release();
    await running;
  } finally {
    release();
    script.hold = null;
    server.close();
  }
});

const preset = (exe: string) => ({ id: "fake", name: "fake", image: "fake.exe", suppressedFeatures: [], extraArgs: [], exes: () => [exe] }) as unknown as Parameters<typeof launchBrowser>[2];
const diag = () => ({ mark: () => undefined, entries: [] }) as unknown as Parameters<typeof launchBrowser>[1];
const settle = () => new Promise((done) => setTimeout(done, 300));

test("a launched browser that dies of an exception is a crash, and one that cannot be spawned did not start", async () => {
  let before = boxErrors.recent().length;
  // A real child of our own: node refuses the browser's switches and ends with a small code, which is no crash.
  const child = launchBrowser("about:blank", diag(), preset(process.execPath), { profileDir: "unused" })!;
  await settle();
  assert.deepEqual(since(before), []);
  child.emit("exit", 0xc0000005, null);
  // A11-1183: the entry is made once the dump has been looked for.
  while (since(before).length === 0) await settle();
  assert.deepEqual(since(before), [["browser-crashed", "none"]]);

  before = boxErrors.recent().length;
  launchBrowser("about:blank", diag(), preset(import.meta.filename), { profileDir: "unused" })?.on("error", () => undefined);
  await settle();
  assert.deepEqual(since(before), [["browser-start-failed", "none"]]);
  browserOfferedNoPage();
  assert.deepEqual(since(before), [["browser-start-failed", "none"]], "the page it then offers none of is the same failed start");
});

test("a browser with no known executable, started through a shell that cannot be spawned, did not start", async () => {
  const before = boxErrors.recent().length;
  launchBrowser("about:blank", diag(), preset("/no/such/browser"), { profileDir: "unused" });
  await settle();
  // Off Windows there is no `cmd`, so the spawn's error event is the failed start.
  assert.deepEqual(since(before), process.platform === "win32" ? [] : [["browser-start-failed", "none"]]);
});

test("a browser the memory guard ends is not a crashed one", async () => {
  launchBrowser("about:blank", diag(), preset(import.meta.filename), { profileDir: "unused" });
  await settle();
  const before = boxErrors.recent().length;
  await endCaptureBrowser(() => undefined);
  boxErrors.browser().lost("guidepup");
  assert.deepEqual(since(before), []);
});

test("a capture that lost its browser is answered with the second attempt's words, and the first is set aside", async () => {
  script.made = 0;
  script.order = [];
  const { code, body } = await answered(["browser"]);
  assert.equal(code, 200);
  assert.deepEqual(body.transcript, ["words of attempt 2"]);
  assert.deepEqual(body.earlierAttempts?.map((attempt) => attempt.fault), ["browser-lost"]);
  // Only a frozen attempt is still running, and needs its NVDA stopped before the retry.
  assert.deepEqual(script.order, ["attempt 1 starts", "attempt 2 starts"]);
});

test("a frozen Edge is its own error, and is taken again only once the frozen attempt has ended", async () => {
  script.made = 0;
  script.order = [];
  const before = boxErrors.recent().length;
  const { code, body } = await answered(["frozen"], { screenReaderBackend: "own" });
  assert.equal(code, 200);
  assert.deepEqual(body.transcript, ["words of attempt 2"]);
  assert.deepEqual(body.earlierAttempts?.map((attempt) => attempt.fault), ["edge-frozen"]);
  assert.deepEqual(script.order, ["attempt 1 starts", "NVDA stopped", "frozen attempt ends", "attempt 2 starts"]);
  assert.deepEqual(since(before), [["edge-frozen", "own"]]);
});

test("an abandoned capture's NVDA is stopped, not only forgotten", async () => {
  script.made = 0;
  script.order = [];
  assert.equal(await capture(["dialog"]), 500);
  assert.deepEqual(script.order, ["attempt 1 starts", "NVDA stopped"]);
});
