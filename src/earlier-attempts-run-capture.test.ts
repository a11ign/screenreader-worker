/**
 * The REAL `runCapture` over a capture whose first attempt fails recoverably (A11-801): the answer carries `earlierAttempts` on success
 * and on failure, and `diagnostics` holds the retry's marks only. `captureWithNvda` is the only stub; it makes marks the way the real one does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };
import { FAULT } from "./capture-faults.ts";

const script = rs.hoisted(() => ({ attempt: 0, retryFails: false }));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  captureWithNvda: async (_url: string, opts: { diagnosticsSink: { event: string; title?: string }[] }) => {
    script.attempt += 1;
    if (script.attempt === 1) {
      opts.diagnosticsSink.push({ event: "documentReady", title: "Taskbar" });
      const { captureFault: fault, FAULT: codes } = await import("./capture-faults.ts");
      throw fault(codes.SCREEN_READER_MUTE, "NVDA read Taskbar");
    }
    opts.diagnosticsSink.push({ event: "documentReady", title: "The page" });
    if (script.retryFails) throw new Error("the retry failed too");
    return { transcript: ["a"], diagnostics: opts.diagnosticsSink };
  },
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { runCapture } from "./server.ts";

async function answer() {
  const out: { code?: number; body?: Record<string, unknown> } = {};
  const res = { writeHead: (code: number) => { out.code = code; }, end: (text: string) => { out.body = JSON.parse(text); }, once: () => undefined };
  void runCapture(res, { url: "http://127.0.0.1/", opts: {}, captureId: undefined }).catch(() => undefined);
  for (let waited = 0; out.code === undefined && waited < 5_000; waited += 10) await new Promise((r) => setTimeout(r, 10));
  return out;
}
const titles = (body: Record<string, unknown> | undefined) =>
  (body?.diagnostics as { event: string; title?: string }[]).filter((m) => m.event === "documentReady").map((m) => m.title);

test("a recovered capture answers 200 with its own first documentReady and the failed attempt under earlierAttempts", async () => {
  script.attempt = 0; script.retryFails = false;
  const out = await answer();
  assert.equal(out.code, 200);
  assert.deepEqual(titles(out.body), ["The page"]);
  const earlier = out.body?.earlierAttempts as { fault: string; diagnostics: { title?: string }[] }[];
  assert.equal(earlier.length, 1);
  assert.equal(earlier[0]?.fault, FAULT.SCREEN_READER_MUTE);
  assert.equal(earlier[0]?.diagnostics[0]?.title, "Taskbar");
});

test("a capture whose retry fails answers 500 with the retry's marks and the first attempt under earlierAttempts", async () => {
  script.attempt = 0; script.retryFails = true;
  const out = await answer();
  assert.equal(out.code, 500);
  assert.deepEqual(titles(out.body), ["The page"]);
  assert.equal((out.body?.earlierAttempts as unknown[]).length, 1);
});
