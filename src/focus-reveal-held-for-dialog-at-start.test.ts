/**
 * `focusReveal` DECIDES ABOUT A START DIALOG BEFORE IT LOOKS AT THE CLOCK (A11-760). Read from the source: the probe drives NVDA.
 * Were the hold checked after the deadline, two passes of one build would choose differently by timing alone (18114).
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const PROBES = readFileSync(resolve(import.meta.dirname, "capture-probes.ts"), "utf8");
const start = PROBES.indexOf("export async function probeFocusReveal(");
const body = PROBES.slice(start, PROBES.indexOf("\n}\n", start));

test("probeFocusReveal asks for the start dialog first: before its deadline check and before anchorToTop", () => {
  const held = body.indexOf("focusRevealHeldForDialogAtStart(");
  const deadline = body.indexOf("Date.now() > deadline");
  const anchor = body.indexOf("anchorToTop(");
  assert.ok(start > 0 && held > 0 && deadline > held && anchor > deadline, `order: held ${held}, deadline ${deadline}, anchor ${anchor}`);
});

test("the hold marks focusReveal as skipped for the dialog and presses nothing", () => {
  const held = body.indexOf("focusRevealHeldForDialogAtStart(");
  const line = body.slice(held, body.indexOf("\n", body.indexOf("skipped: \"dialogAtStart\"")));
  assert.match(line, /skipped: "dialogAtStart", dialog: heldFor \}\); return null;/);
});
