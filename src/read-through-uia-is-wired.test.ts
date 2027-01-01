/** The check is only a check if the capture runs it. Read from the source, as `structure-self-check-is-wired.test.ts` does. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const CORE = readFileSync(resolve(import.meta.dirname, "capture-core.ts"), "utf8");

test("capture-core checks the frames' answer and our NVDA's after the sweeps and before the done mark", () => {
  const call = "failIfReadThroughUia({ frames: structure.frames, documentApis: documentApisRead() }, diag);";
  const navigate = CORE.indexOf("await navigateByStructureThenAudit(");
  const check = CORE.indexOf(call);
  const done = CORE.indexOf('diag.mark("done"');
  assert.ok(navigate > 0 && check > navigate && done > check, `order: navigate ${navigate}, check ${check}, done ${done}`);
  assert.equal(CORE.split(call).length - 1, 1, "exactly one call site");
});
