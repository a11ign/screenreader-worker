/**
 * THE SELF-CHECK IS ONLY A CHECK IF THE CAPTURE RUNS IT (A11-711). Read from the source, like
 * `activation-budget-is-wired.test.ts`: `capture-core.ts` imports guidepup, so no test can run the capture.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { WORKER_FILES } from "./worker-files.ts";

const CORE = readFileSync(resolve(import.meta.dirname, "capture-core.ts"), "utf8");

test("capture-core calls the self-check after the sweeps and before the done mark", () => {
  const navigate = CORE.indexOf("await navigateByStructureThenAudit(");
  const check = CORE.indexOf("failIfStructureSweepsSkipped(structure, diag)");
  const done = CORE.indexOf('diag.mark("done"');
  assert.ok(navigate > 0 && check > navigate && done > check, `order: navigate ${navigate}, check ${check}, done ${done}`);
  assert.equal(CORE.split("failIfStructureSweepsSkipped(structure, diag)").length - 1, 1, "exactly one call site");
});

test("the worker deploys the self-check", () => {
  assert.ok((WORKER_FILES as readonly string[]).includes("structure-self-check.ts"));
});
