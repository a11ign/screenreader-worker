/**
 * THE REAL REQUEST HANDLER, over HTTP (A11-814, step 6): the field a caller sends reaches the capture and the answer,
 * and `/health` starts no warm-up while a capture has the screen reader.
 *
 * `captureWithNvda` and the warm-up are the stubs: both would drive a screen reader.
 */
import { afterAll, beforeAll, beforeEach, expect, rs, test } from "@rstest/core";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as captureSetup from "./capture-setup.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => ({ pauses: [] as unknown[], atOnce: [] as unknown[], catchUp: [] as unknown[], focusPlace: [] as unknown[], tree: [] as unknown[], asked: [] as unknown[], warmUps: 0, held: null as Promise<void> | null, diagnostics: [] as object[], timeline: [] as unknown[] }));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  // What the worker calls after an answer. `capture-core.ts` re-exports these from `capture-setup.ts`, which is a
  // stand-in here too, and through the two they arrive undefined.
  endCaptureBrowser: async () => undefined,
  runningBrowserApp: () => captureSetup.runningBrowserApp(),
  prepareNextStart: async () => undefined,
  endPreparedStart: async () => undefined,
  captureWithNvda: async (_url: string, opts: { screenReaderBackend?: string; ownStepPauseMs?: number; ownPressAtOnce?: boolean; ownCatchUp?: boolean; ownFocusPlace?: string; ownTreeRecording?: boolean; pageTimeline?: boolean }) => {
    world.tree.push(opts.ownTreeRecording);
    world.timeline.push(opts.pageTimeline);
    world.asked.push(opts.screenReaderBackend);
    world.pauses.push(opts.ownStepPauseMs);
    world.atOnce.push(opts.ownPressAtOnce);
    world.catchUp.push(opts.ownCatchUp);
    world.focusPlace.push(opts.ownFocusPlace);
    await world.held;
    return { transcript: ["a heading"], diagnostics: world.diagnostics };
  },
}));
rs.mock("./capture-setup.ts", () => ({
  ...captureSetup,
  warmUpScreenReader: async () => { world.warmUps += 1; return { ok: false, error: "not warmed in a test" }; },
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { requestedTreeRecording } from "./screen-reader-backend.ts";
import { server } from "./server.ts";

let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });
beforeEach(() => { Object.assign(world, { pauses: [], atOnce: [], catchUp: [], focusPlace: [], tree: [], asked: [], warmUps: 0, held: null, diagnostics: [], timeline: [] }); });

async function capture(fields: Record<string, unknown>) {
  const response = await fetch(`${base}/capture`, {
    method: "POST", body: JSON.stringify({ url: "http://127.0.0.1/page", ...fields }),
  });
  return { status: response.status, body: await response.json() as { error?: string; environment?: Record<string, unknown> } };
}

test.each([
  ["own", { screenReaderBackend: "own" }, "own"],
  ["no field", {}, "own"],
  ["guidepup", { screenReaderBackend: "guidepup" }, "guidepup"],
])("a request with %s reaches the capture and the environment as that backend", async (_name, fields, backend) => {
  const { status, body } = await capture(fields);
  expect(status).toBe(200);
  expect(world.asked).toEqual([backend]);
  expect(body.environment?.screenReaderBackend).toBe(backend);
  expect(body.environment?.guidepupVersion === "none").toBe(backend === "own");
});

test("a backend that is neither is a 400, and no capture starts", async () => {
  const { status, body } = await capture({ screenReaderBackend: "jaws" });
  expect(status).toBe(400);
  expect(body.error).toContain("screenReaderBackend");
  expect(world.asked).toEqual([]);
});

test.each([[undefined, 0], [0, 0], [500, 500], [1000, 1000]])("ownStepPauseMs %s reaches our NVDA's capture as %s", async (sent, pause) => {
  const { status } = await capture({ screenReaderBackend: "own", ownStepPauseMs: sent });
  expect(status).toBe(200);
  expect(world.pauses).toEqual([pause]);
});

test.each([
  ["without our NVDA", { screenReaderBackend: "guidepup", ownStepPauseMs: 500 }],
  ["with guidepup", { screenReaderBackend: "guidepup", ownStepPauseMs: 0 }],
  ["past the limit", { screenReaderBackend: "own", ownStepPauseMs: 1001 }],
  ["negative", { screenReaderBackend: "own", ownStepPauseMs: -1 }],
  ["not whole", { screenReaderBackend: "own", ownStepPauseMs: 1.5 }],
  ["a string", { screenReaderBackend: "own", ownStepPauseMs: "500" }],
])("ownStepPauseMs %s is a 400, and no capture starts", async (_name, fields) => {
  const { status, body } = await capture(fields);
  expect(status).toBe(400);
  expect(body.error).toContain("ownStepPauseMs");
  expect(world.asked).toEqual([]);
});

test.each([[undefined, false], [false, false], [true, true]])("ownPressAtOnce %s reaches our NVDA's capture as %s", async (sent, atOnce) => {
  const { status } = await capture({ screenReaderBackend: "own", ownPressAtOnce: sent });
  expect(status).toBe(200);
  expect(world.atOnce).toEqual([atOnce]);
});

test.each([
  ["without our NVDA", { screenReaderBackend: "guidepup", ownPressAtOnce: true }],
  ["with guidepup", { screenReaderBackend: "guidepup", ownPressAtOnce: false }],
  ["a string", { screenReaderBackend: "own", ownPressAtOnce: "true" }],
  ["a number", { screenReaderBackend: "own", ownPressAtOnce: 1 }],
])("ownPressAtOnce %s is a 400, and no capture starts", async (_name, fields) => {
  const { status, body } = await capture(fields);
  expect(status).toBe(400);
  expect(body.error).toContain("ownPressAtOnce");
  expect(world.asked).toEqual([]);
});

test.each([[undefined, true], [true, true], [false, false]])("ownCatchUp %s reaches our NVDA's capture as %s", async (sent, waits) => {
  const { status } = await capture({ screenReaderBackend: "own", ownCatchUp: sent });
  expect(status).toBe(200);
  expect(world.catchUp).toEqual([waits]);
});

test.each([
  ["without our NVDA", { screenReaderBackend: "guidepup", ownCatchUp: false }],
  ["with guidepup", { screenReaderBackend: "guidepup", ownCatchUp: false }],
  ["a string", { screenReaderBackend: "own", ownCatchUp: "false" }],
])("ownCatchUp %s is a 400, and no capture starts", async (_name, fields) => {
  const { status, body } = await capture(fields);
  expect(status).toBe(400);
  expect(body.error).toContain("ownCatchUp");
  expect(world.asked).toEqual([]);
});

test.each([[undefined, "off"], [null, "off"], ["off", "off"], ["record", "record"]])("ownFocusPlace %s reaches our NVDA's capture as %s", async (sent, mode) => {
  const { status } = await capture({ screenReaderBackend: "own", ownFocusPlace: sent });
  expect(status).toBe(200);
  expect(world.focusPlace).toEqual([mode]);
});

test.each([
  ["without our NVDA", { screenReaderBackend: "guidepup", ownFocusPlace: "record" }],
  ["the wait that was taken out", { screenReaderBackend: "own", ownFocusPlace: "wait" }],
  ["with guidepup", { screenReaderBackend: "guidepup", ownFocusPlace: "off" }],
  ["no mode", { screenReaderBackend: "own", ownFocusPlace: "on" }],
  ["a boolean", { screenReaderBackend: "own", ownFocusPlace: true }],
])("ownFocusPlace %s is a 400, and no capture starts", async (_name, fields) => {
  const { status, body } = await capture(fields);
  expect(status).toBe(400);
  expect(body.error).toContain("ownFocusPlace");
  expect(world.asked).toEqual([]);
});

test("/health starts a warm-up only once the capture has let go of the screen reader", async () => {
  let release = () => {};
  world.held = new Promise<void>((resolve) => { release = resolve; });
  const running = capture({});
  await expect.poll(() => world.asked.length).toBe(1);
  await fetch(`${base}/health`);
  expect(world.warmUps).toBe(0);
  release();
  expect((await running).status).toBe(200);
  await fetch(`${base}/health`);
  expect(world.warmUps).toBe(1);
});

test.each([[{ ownTreeRecording: true }, true], [{ ownTreeRecording: false }, false], [{}, false], [{ ownTreeRecording: null }, false]])(
  "%o reaches the capture as the tree record being %s (A11-1258)", async (fields, told) => {
    const { status } = await capture(fields);
    expect(status).toBe(200);
    expect(world.tree).toEqual([told]);
  });

test.each([
  [{ ownTreeRecording: "true" }, /ownTreeRecording is true or false/],
  [{ ownTreeRecording: true, screenReaderBackend: "guidepup" }, /ownTreeRecording needs screenReaderBackend "own"/],
  [{ ownTreeRecording: true, auth: { login: [{ goto: "http://127.0.0.1/login" }, { expect: { kind: "heading", name: "Sign in", timeoutSeconds: 5 } }] } }, /ownTreeRecording cannot be combined with auth/],
])("%o is a 400, and nothing is captured (A11-1258)", async (fields, why) => {
  const answer = await capture(fields);
  expect(answer.status).toBe(400);
  expect(answer.body.error).toMatch(why);
  expect(world.asked).toEqual([]);
});

test("the tree record is allowed beside an auth that is unset (A11-1258)", () => {
  expect([undefined, null].map((auth) => requestedTreeRecording(true, "own", auth))).toEqual([true, true]);
});

test("the tree record and the page's timeline are asked for together (A11-1296)", async () => {
  await capture({ ownTreeRecording: true, pageTimeline: true });
  expect([world.tree, world.timeline]).toEqual([[true], [true]]);
});

test("the answer of a recorded capture says whether its record is whole, and no other answer does (A11-1296)", async () => {
  const plain = await capture({});
  expect(plain.body).not.toHaveProperty("treeRecording");
  const summary = { complete: false, buffers: { sent: 1, dropped: 0, cut: 2, bytes: 3 }, keysWithNoBuffer: { count: 1, of: 2 }, readsCut: 0, eventsLost: 0, missing: [] };
  world.diagnostics = [{ event: "treeRecording", atMs: 1, ...summary }];
  const recorded = await capture({ ownTreeRecording: true });
  expect(recorded.body).toMatchObject({ treeRecording: summary });
  expect(readFileSync(String(process.env.A11Y_SERVER_LOG), "utf8")).toContain("treeRecording: INCOMPLETE, 1 buffers (3 bytes)");
});
