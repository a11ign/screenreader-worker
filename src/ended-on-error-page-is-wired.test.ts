/**
 * THE END CHECK IS ONLY A CHECK IF THE CAPTURE RUNS IT (A11-750). Read from the source, like
 * `structure-self-check-is-wired.test.ts`: `capture-core.ts` imports guidepup, so no test can run the capture.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { WORKER_FILES } from "./worker-files.ts";

const CORE = readFileSync(resolve(import.meta.dirname, "capture-core.ts"), "utf8");
const CALL = "await failIfEndedOnErrorPage(url, diag)";

test("capture-core runs the end check once, after the probes, before the structure check and the done mark", () => {
  const navigate = CORE.indexOf("await navigateByStructureThenAudit(");
  const check = CORE.indexOf(CALL);
  const structure = CORE.indexOf("failIfStructureSweepsSkipped(structure, diag)");
  const done = CORE.indexOf('diag.mark("done"');
  assert.ok(navigate > 0 && check > navigate && structure > check && done > structure,
    `order: navigate ${navigate}, end check ${check}, structure check ${structure}, done ${done}`);
  assert.equal(CORE.split(CALL).length - 1, 1, "exactly one call site");
});

test("the worker deploys the end check", () => {
  assert.ok((WORKER_FILES as readonly string[]).includes("ended-on-error-page.ts"));
});
