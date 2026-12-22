/**
 * THE REAL REQUEST HANDLER, over HTTP (A11-814, step 6): the field a caller sends reaches the capture and the answer,
 * and `/health` starts no warm-up while a capture has the screen reader.
 *
 * `captureWithNvda` and the warm-up are the stubs: both would drive a screen reader.
 */
import { afterAll, beforeAll, beforeEach, expect, rs, test } from "@rstest/core";
import type { AddressInfo } from "node:net";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as captureSetup from "./capture-setup.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => ({ asked: [] as unknown[], warmUps: 0, held: null as Promise<void> | null }));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  captureWithNvda: async (_url: string, opts: { screenReaderBackend?: string }) => {
    world.asked.push(opts.screenReaderBackend);
    await world.held;
    return { transcript: ["a heading"], diagnostics: [] };
  },
}));
rs.mock("./capture-setup.ts", () => ({
  ...captureSetup,
  warmUpScreenReader: async () => { world.warmUps += 1; return { ok: false, error: "not warmed in a test" }; },
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { server } from "./server.ts";

let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });
beforeEach(() => { Object.assign(world, { asked: [], warmUps: 0, held: null }); });

async function capture(fields: Record<string, unknown>) {
  const response = await fetch(`${base}/capture`, {
    method: "POST", body: JSON.stringify({ url: "http://127.0.0.1/page", ...fields }),
  });
  return { status: response.status, body: await response.json() as { error?: string; environment?: Record<string, unknown> } };
}

test.each([
  ["own", { screenReaderBackend: "own" }, "own"],
  ["no field", {}, "guidepup"],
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
