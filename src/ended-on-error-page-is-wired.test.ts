/**
 * THE END CHECK IS ONLY A CHECK IF THE CAPTURE RUNS IT, AND WHERE (A11-750, moved by A11-760). Read from the source, like
 * `structure-self-check-is-wired.test.ts`: `capture-core.ts` imports guidepup, so no test can run the capture.
 *
 * It sits right before the route probe: that probe leaves the page on purpose, and judging the document it left refused 17
 * captures of worker 0.23.5 whose channels had all read the served page.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { WORKER_FILES } from "./worker-files.ts";

const CORE = readFileSync(resolve(import.meta.dirname, "capture-core.ts"), "utf8");
const PROBES = readFileSync(resolve(import.meta.dirname, "capture-probes.ts"), "utf8");
const CALLBACK = "checkReadDocument: () => failIfEndedOnErrorPage(url, diag)";
const AWAIT = "await checkReadDocument()";

test("capture-core hands the probes the end check, and no longer awaits it after them", () => {
  assert.equal(CORE.split(CALLBACK).length - 1, 1, "exactly one callback");
  assert.ok(CORE.indexOf(CALLBACK) > CORE.indexOf("await navigateByStructureThenAudit("), "passed as an option of the probes call");
  assert.equal(CORE.includes("await failIfEndedOnErrorPage("), false, "no await of it in capture-core");
});

test("the probes await the end check once, after the foreign-window check and before the route probe", () => {
  assert.equal(PROBES.split(AWAIT).length - 1, 1, "exactly one call site");
  const foreign = PROBES.indexOf("await refuseForeignWindow(diag)");
  const check = PROBES.indexOf(AWAIT);
  const route = PROBES.indexOf("await probeRouteChange({");
  assert.ok(foreign > 0 && check > foreign && route > check, `order: foreign ${foreign}, check ${check}, route ${route}`);
});

test("the end check is not conditional on probeNavigation or on the site being intact", () => {
  const line = PROBES.slice(PROBES.lastIndexOf("\n", PROBES.indexOf(AWAIT)), PROBES.indexOf(AWAIT) + AWAIT.length + 2);
  assert.equal(/\bif\b|&&|\?/.test(line), false, `unconditional: ${JSON.stringify(line)}`);
});

test("the worker deploys the end check", () => {
  assert.ok((WORKER_FILES as readonly string[]).includes("ended-on-error-page.ts"));
});
