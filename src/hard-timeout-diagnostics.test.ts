/**
 * A capture the worker abandons at its hard timeout answers with the marks it had made (A11-724).
 * Source text, with the anti-vacuity guard: `runCapture` needs a live NVDA, so there is nothing to import and call.
 *
 * What check B's 18114 records lacked was NOT these marks. Their error is the FLEET's own wait ("did not finish within 620000 ms",
 * `CAPTURE_CLIENT_TIMEOUT_MS` in screenreader-fleet), which is longer than this worker's hard timeout: no answer reached the fleet at all,
 * so the marks the worker would have sent were never read.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SERVER = readFileSync(resolve(import.meta.dirname, "server.ts"), "utf8");

test("the abandonment's answer carries the marks gathered so far, and the capture writes its marks into that same array", () => {
  assert.ok(SERVER.includes("FAULT.HARD_TIMEOUT") && SERVER.includes("const marks: Untyped[] = [];"), "anti-vacuity: the hard timeout or the marks array moved");
  assert.match(SERVER, /captureWithLocalRecovery\(url, \{ \.\.\.opts, diagnosticsSink: marks \}, orphan\.signal\)/, "the capture's marks go into the worker's own array");
  assert.match(SERVER, /answer\(500, \{\n\s+error: String\([^\n]*\),\n\s+fault: faultCode\(e\),\n\s+diagnostics: marks,\n\s+reachedPhase: reached && reached\.event,/, "the failure answer holds them");
  assert.match(SERVER, /reject\(captureFault\(FAULT\.HARD_TIMEOUT,/, "and the hard timeout is one of the failures that reaches it");
});
