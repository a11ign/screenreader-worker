/**
 * The REAL `runCapture` over a capture whose first attempt fails recoverably (A11-801): the answer carries `earlierAttempts` on success
 * and on failure, and `diagnostics` holds the retry's marks only. `captureWithNvda` is the only stub of the capture; it makes marks the way the
 * real one does.
 *
 * The answer is not the end of the capture: `runCapture` then ends its browser. Each capture here waits for that too (A11-900), or a fault
 * there ends the test worker after the file has finished, in a failure that names no test. `endCaptureBrowser` is the real one, wrapped only
 * to record its marks, which otherwise go to the worker log.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };
import { FAULT } from "./capture-faults.ts";

const script = rs.hoisted(() => ({ attempt: 0, retryFails: false, first: null as string | null, cleanUpMarks: [] as { event: string; error?: unknown }[] }));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  captureWithNvda: async (_url: string, opts: { diagnosticsSink: { event: string; title?: string }[] }) => {
    script.attempt += 1;
    if (script.attempt === 1) {
      opts.diagnosticsSink.push({ event: "documentReady", title: "Taskbar" });
      const { captureFault: fault, FAULT: codes } = await import("./capture-faults.ts");
      throw fault(script.first ?? codes.SCREEN_READER_MUTE, "NVDA read Taskbar");
    }
    opts.diagnosticsSink.push({ event: "documentReady", title: "The page" });
    if (script.retryFails && script.first) {
      const { captureFault: fault } = await import("./capture-faults.ts");
      throw fault(script.first, "again");
    }
    if (script.retryFails) throw new Error("the retry failed too");
    return { transcript: ["a"], diagnostics: opts.diagnosticsSink };
  },
  endCaptureBrowser: (mark: (event: string, info?: Record<string, unknown>) => void) =>
    captureCore.endCaptureBrowser((event, info) => {
      script.cleanUpMarks.push({ event, ...info });
      mark(event, info);
    }),
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { runCapture } from "./server.ts";

/** Off Windows there is no `cmd`: the `taskkill` spawn's `error` event is a mark, and it arrives after `browserClosed`. */
const cleanedUp = () => script.cleanUpMarks.some((m) => m.event === "browserClosed")
  && (process.platform === "win32" || script.cleanUpMarks.some((m) => m.event === "browserQuit" && m.error === "spawn cmd ENOENT"));

async function until(done: () => boolean, limitMs: number) {
  for (let waited = 0; !done() && waited < limitMs; waited += 10) await new Promise((r) => setTimeout(r, 10));
}

async function answer() {
  script.cleanUpMarks.length = 0;
  const out: { code?: number; body?: Record<string, unknown> } = {};
  const res = { writeHead: (code: number) => { out.code = code; }, end: (text: string) => { out.body = JSON.parse(text); }, once: () => undefined };
  void runCapture(res, { url: "http://127.0.0.1/", opts: {}, captureId: undefined }).catch(() => undefined);
  await until(() => out.code !== undefined, 5_000);
  await until(cleanedUp, 20_000);
  assert.ok(cleanedUp(), `the capture's clean-up closed the browser: ${JSON.stringify(script.cleanUpMarks)}`);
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

for (const code of [FAULT.PAGE_NOT_READ, FAULT.PAGE_NEVER_DREW]) {
  test(`a first try that ends ${code} is tried again: 200 when the second is good, the fault when it is not`, async () => {
    Object.assign(script, { attempt: 0, retryFails: false, first: code });
    const good = await answer();
    assert.equal(good.code, 200);
    assert.equal((good.body?.earlierAttempts as { fault: string }[])[0]?.fault, code);
    Object.assign(script, { attempt: 0, retryFails: true, first: code });
    const bad = await answer();
    assert.equal(bad.code, 500);
    assert.equal(bad.body?.fault, code);
    script.first = null;
  });
}
