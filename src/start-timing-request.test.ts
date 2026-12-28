// A11-1046, THE REAL REQUEST HANDLER: `timeStart` reaches the capture only when a request says `true`, and each capture
// after the first says how long the worker had between the last answer and it.
import { afterAll, beforeAll, expect, rs, test } from "@rstest/core";
import type { AddressInfo } from "node:net";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as captureSetup from "./capture-setup.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => ({ asked: [] as { timeStart?: boolean; loadBeforeEveryProbe?: boolean; marks: { event: string; ms?: number }[] }[] }));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  // What the worker calls after an answer. `capture-core.ts` re-exports these from `capture-setup.ts`, which is a
  // stand-in here too, and through the two they arrive undefined.
  endCaptureBrowser: async () => undefined,
  runningBrowserApp: () => captureSetup.runningBrowserApp(),
  prepareNextStart: async () => undefined,
  endPreparedStart: async () => undefined,
  captureWithNvda: async (_url: string, opts: { timeStart?: boolean; loadBeforeEveryProbe?: boolean; diagnosticsSink: { event: string; ms?: number }[] }) => {
    world.asked.push({ timeStart: opts.timeStart, loadBeforeEveryProbe: opts.loadBeforeEveryProbe, marks: [...opts.diagnosticsSink] });
    return { transcript: ["a heading"], diagnostics: [] };
  },
}));
rs.mock("./capture-setup.ts", () => ({ ...captureSetup, warmUpScreenReader: async () => ({ ok: false, error: "not warmed in a test" }) }));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { server } from "./server.ts";

let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

async function capture(fields: Record<string, unknown>) {
  const response = await fetch(`${base}/capture`, { method: "POST", body: JSON.stringify({ url: "http://127.0.0.1/page", ...fields }) });
  expect(response.status).toBe(200);
  await response.json();
  return world.asked.at(-1)!;
}

test("timeStart is on only for `true`, and the gap since the last answer is marked from the second capture", async () => {
  const first = await capture({ timeStart: true });
  expect(first.timeStart).toBe(true);
  expect(first.marks.filter((m) => m.event === "sinceLastAnswer")).toEqual([]);

  const second = await capture({ timeStart: "yes" });
  expect(second.timeStart).toBe(false);
  const gap = second.marks.find((m) => m.event === "sinceLastAnswer");
  expect(gap?.ms).toBeGreaterThanOrEqual(0);

  expect((await capture({})).timeStart).toBe(false);
});

test("loadBeforeEveryProbe reaches the capture only for `true` (A11-1046)", async () => {
  expect((await capture({ loadBeforeEveryProbe: true })).loadBeforeEveryProbe).toBe(true);
  expect((await capture({ loadBeforeEveryProbe: "yes" })).loadBeforeEveryProbe).toBe(false);
});
