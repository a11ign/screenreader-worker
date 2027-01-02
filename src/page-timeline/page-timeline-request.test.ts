/**
 * A11-1138: `pageTimeline` from the request to the capture, and the one log line after it. The real server over HTTP;
 * `captureWithNvda` is the only stub of the capture.
 */
import { afterAll, beforeAll, beforeEach, expect, rs, test } from "@rstest/core";
import { readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import * as captureCore from "../capture-core.ts" with { rstest: "importActual" };
import * as desktopPrepare from "../desktop-prepare.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => {
  // `server.ts` reads these as it is imported, so they are set before any import of it.
  const log = `${process.env.TMPDIR || "/tmp"}/a11-1138-request-${process.pid}-${Date.now()}.log`;
  process.env.A11Y_SERVER_LOG = log;
  process.env.APP_USER = "somebody";
  process.env.APP_PASSWORD = "stand-in";
  return { asked: [] as unknown[], diagnostics: [] as object[], log };
});

rs.mock("../capture-core.ts", () => ({
  ...captureCore,
  endCaptureBrowser: async () => undefined,
  prepareNextStart: async () => undefined,
  endPreparedStart: async () => undefined,
  captureWithNvda: async (_url: string, opts: { pageTimeline?: unknown }) => {
    world.asked.push(opts.pageTimeline);
    return { transcript: ["a heading"], diagnostics: world.diagnostics };
  },
}));
rs.mock("../desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { server } from "../server.ts";

let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  rmSync(world.log, { force: true });
});
beforeEach(() => { world.asked = []; world.diagnostics = []; });

async function capture(fields: Record<string, unknown>) {
  const response = await fetch(`${base}/capture`, { method: "POST", body: JSON.stringify({ url: "http://127.0.0.1/page", ...fields }) });
  return { status: response.status, body: await response.json() as { error?: string } };
}

const AUTH = {
  login: [
    { goto: "/login" },
    { fill: { field: "Email address", fromEnv: "APP_USER" } },
    { fill: { field: "Password", fromEnv: "APP_PASSWORD" } },
    { press: { control: "Sign in" } },
    { expect: { kind: "heading", name: "Dashboard" } },
  ],
};

const WINDOW = { from: "pageState=sweep:formField", to: "sweep=formField" };

test.each<[Record<string, unknown>, unknown]>([
  [{}, undefined],
  [{ pageTimeline: false }, undefined],
  [{ pageTimeline: true }, true],
  [{ pageTimeline: WINDOW }, WINDOW],
  [{ pageTimeline: { from: "headingFromTop=before" } }, { from: "headingFromTop=before" }],
])("%o reaches the capture", async (fields, reached) => {
  expect((await capture(fields)).status).toBe(200);
  expect(world.asked).toEqual([reached]);
});

test.each<[Record<string, unknown>, string]>([
  [{ pageTimeline: "true" }, "pageTimeline is true or false"],
  [{ pageTimeline: 1 }, "pageTimeline is true or false"],
  [{ pageTimeline: null }, "pageTimeline is true or false"],
  [{ pageTimeline: true, auth: AUTH }, "pageTimeline cannot be combined with auth"],
  [{ pageTimeline: WINDOW, auth: AUTH }, "pageTimeline cannot be combined with auth"],
  [{ pageTimeline: [] }, "pageTimeline is true or false"],
  [{ pageTimeline: {} }, "pageTimeline.from names a capture mark"],
  [{ pageTimeline: { to: "done" } }, "pageTimeline.from names a capture mark"],
  [{ pageTimeline: { from: "" } }, "pageTimeline.from names a capture mark"],
  [{ pageTimeline: { from: 3 } }, "pageTimeline.from names a capture mark"],
  [{ pageTimeline: { from: "done", to: "" } }, "pageTimeline.to names a capture mark"],
  [{ pageTimeline: { from: "done", to: null } }, "pageTimeline.to names a capture mark"],
  [{ pageTimeline: { from: "done", until: "done" } }, "a pageTimeline window has from and to, not until"],
])("%o is a 400, no capture starts, and the worker takes the next one", async (fields, said) => {
  const { status, body } = await capture(fields);
  expect(status).toBe(400);
  expect(body.error).toContain(said);
  expect(world.asked).toEqual([]);
  expect((await capture({})).status).toBe(200);
});

test("a capture with a timeline logs its numbers in one line, and nothing of an entry", async () => {
  world.diagnostics = [{
    event: "pageTimeline", entries: [{ kind: "key", node: { id: "MARKER-NODE" }, place: { url: "http://marker.invalid/" } }],
    dropped: { entries: { change: 2 }, bytes: {} }, cost: { startMs: 1, listMs: 2, readMs: 3 },
  }];
  expect((await capture({ pageTimeline: true })).status).toBe(200);
  const log = readFileSync(world.log, "utf8");
  expect(log).toContain("pageTimeline: 1 entries, 2 dropped, 6 ms");
  expect(log).not.toContain("MARKER-NODE");
  expect(log).not.toContain("marker.invalid");
});
