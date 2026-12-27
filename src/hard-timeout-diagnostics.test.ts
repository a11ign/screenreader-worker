/**
 * The REAL `runCapture` over a capture that hangs past a short hard timeout answers 500 `hard-timeout` with the marks the capture made before it
 * (A11-724). `captureWithNvda` is the only stub: it makes its marks the way the real one does (into the sink it is given) and never returns.
 *
 * What check B's 18114 records lacked was NOT these marks: their error is the FLEET's own wait ("did not finish within 620000 ms",
 * `CAPTURE_CLIENT_TIMEOUT_MS` in screenreader-fleet), longer than this worker's hard timeout, so no answer reached the fleet at all.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };

rs.hoisted(() => { process.env.A11Y_CAPTURE_HARD_TIMEOUT_MS = "40"; });

const seen = rs.hoisted(() => ({ opts: null as { diagnosticsSink?: { event: string }[]; abandonsAtMs?: number } | null, attempts: 0 }));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  captureWithNvda: (_url: string, opts: { diagnosticsSink: { event: string; atMs: number }[] }) => {
    seen.attempts += 1;
    seen.opts = opts;
    opts.diagnosticsSink.push({ event: "dialogAtStart", atMs: 10 }, { event: "sweepReserve", atMs: 20 });
    return new Promise(() => {}); // waiting on NVDA, forever
  },
}));
rs.mock("./desktop-prepare.ts", () => ({
  ...desktopPrepare,
  prepareDesktop: async () => undefined,
}));

import { runCapture } from "./server.ts";

function fakeResponse() {
  const out: { code?: number; body?: Record<string, unknown> } = {};
  return {
    out,
    res: {
      writeHead: (code: number) => { out.code = code; },
      end: (text: string) => { out.body = JSON.parse(text); },
      once: () => undefined,
    },
  };
}

test("a capture held past the hard timeout answers hard-timeout, with the marks made before it", async () => {
  const { out, res } = fakeResponse();
  // Not awaited to its end: after it has answered, the handler stops NVDA and holds the worker for the orphan, which has no NVDA to stop here.
  const before = Date.now();
  void runCapture(res, { url: "http://127.0.0.1/", opts: {}, captureId: undefined }).catch(() => undefined);
  for (let waited = 0; out.code === undefined && waited < 5_000; waited += 10) await new Promise((r) => setTimeout(r, 10));
  assert.equal(out.code, 500);
  assert.equal(out.body?.fault, "hard-timeout");
  assert.match(String(out.body?.error), /hard timeout of 40 ms/);
  const events = (out.body?.diagnostics as { event: string }[]).map((m) => m.event);
  assert.ok(events.includes("dialogAtStart") && events.includes("sweepReserve"), `marks in the answer: ${events.join(",")}`);
  assert.equal(out.body?.reachedPhase, events[events.length - 1]);
  // A11-1071: the attempt is told when it will be abandoned, 40 ms after it began, so its Tab walk can stop before that.
  const abandonsAt = seen.opts!.abandonsAtMs!;
  assert.ok(abandonsAt >= before + 40 && abandonsAt <= Date.now() + 40, String(abandonsAt - before));
});
