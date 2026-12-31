/**
 * THE REQUEST FIELD `ownPace` (A11-1126), through the real request handler over HTTP: what reaches the capture, and each 400.
 * `captureWithNvda` and the warm-up are the stubs: both would drive a screen reader.
 */
import { afterAll, beforeAll, beforeEach, expect, rs, test } from "@rstest/core";
import type { AddressInfo } from "node:net";
import * as captureCore from "../capture-core.ts" with { rstest: "importActual" };
import * as captureSetup from "../capture-setup.ts" with { rstest: "importActual" };
import * as desktopPrepare from "../desktop-prepare.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => ({ paces: [] as unknown[] }));

rs.mock("../capture-core.ts", () => ({
  ...captureCore,
  endCaptureBrowser: async () => undefined,
  runningBrowserApp: () => captureSetup.runningBrowserApp(),
  prepareNextStart: async () => undefined,
  endPreparedStart: async () => undefined,
  captureWithNvda: async (_url: string, opts: { ownPace?: unknown }) => {
    world.paces.push(opts.ownPace);
    return { transcript: ["a heading"], diagnostics: [] };
  },
}));
rs.mock("../capture-setup.ts", () => ({ ...captureSetup, warmUpScreenReader: async () => ({ ok: false, error: "not warmed in a test" }) }));
rs.mock("../desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { server } from "../server.ts";

let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });
beforeEach(() => { world.paces = []; });

async function capture(fields: Record<string, unknown>) {
  const response = await fetch(`${base}/capture`, { method: "POST", body: JSON.stringify({ url: "http://127.0.0.1/page", ...fields }) });
  return { status: response.status, body: await response.json() as { error?: string } };
}

const checkpoint = { event: "sweep", type: "heading", nth: 1, ageMs: 720_000, spanMs: 0, keys: 5_000 };
const own = (ownPace: unknown, more: Record<string, unknown> = {}) => ({ screenReaderBackend: "own", ownPace, ...more });

test.each([
  ["a pace", own({ checkpoints: [checkpoint] }), { checkpoints: [checkpoint] }],
  ["500 checkpoints", own({ checkpoints: Array(500).fill(checkpoint) }), { checkpoints: Array(500).fill(checkpoint) }],
  ["a frozen page whose timers run", own({ checkpoints: [checkpoint] }, { frozenPage: {} }), { checkpoints: [checkpoint] }],
  ["no field", { screenReaderBackend: "own" }, undefined],
  ["null", own(null), undefined],
])("%s reaches the capture", async (_name, fields, pace) => {
  const { status, body } = await capture(fields);
  expect(body.error).toBeUndefined();
  expect(status).toBe(200);
  expect(world.paces).toEqual([pace]);
});

const one = (changed: Record<string, unknown>) => own({ checkpoints: [{ ...checkpoint, ...changed }] });

test.each([
  ["without our NVDA", { screenReaderBackend: "guidepup", ownPace: { checkpoints: [checkpoint] } }],
  ["with guidepup", { screenReaderBackend: "guidepup", ownPace: { checkpoints: [checkpoint] } }],
  ["on a page whose timers are held", own({ checkpoints: [checkpoint] }, { frozenPage: { holdTimers: true } })],
  ["a list", own([checkpoint])],
  ["another field beside the list", own({ checkpoints: [checkpoint], until: "done" })],
  ["no checkpoints", own({})],
  ["an empty list", own({ checkpoints: [] })],
  ["501 checkpoints", own({ checkpoints: Array(501).fill(checkpoint) })],
  ["a checkpoint that is not an object", own({ checkpoints: ["sweep"] })],
  ["an unknown field", one({ text: "words" })],
  ["no event", one({ event: "" })],
  ["an event that is a number", one({ event: 3 })],
  ["an empty type", one({ type: "" })],
  ["the zeroth", one({ nth: 0 })],
  ["half a mark", one({ nth: 1.5 })],
  ["a negative age", one({ ageMs: -1 })],
  ["a fraction of a millisecond", one({ ageMs: 1.5 })],
  ["too old a page", one({ ageMs: 720_001 })],
  ["too long a span", one({ spanMs: 720_001 })],
  ["a span as text", one({ spanMs: "5" })],
  ["too many keys", one({ keys: 5_001 })],
  ["no keys", one({ keys: undefined })],
])("%s is a 400, and no capture starts", async (_name, fields) => {
  const { status, body } = await capture(fields);
  expect(status).toBe(400);
  expect(body.error).toContain("ownPace");
  expect(world.paces).toEqual([]);
});
