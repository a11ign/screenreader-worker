/**
 * THE ELEMENTS LIST CROSS-CHECK SETS BROWSE MODE ITSELF (A11-747).
 *
 * The focus pass's walk can end on an editable, leaving NVDA in focus mode. With `probeDialog`, `probeArrows`
 * and `probeTyping` all off, nothing between the walk and `probeElementsListCounts` gives the mode back, and
 * NVDA+F7 may not open. The consumer, `crossCheckAgainstElementsList`, therefore calls `restoreBrowseMode`
 * before it uses NVDA.
 *
 * The walk must NOT restore: `probeDialogEscape` runs next and relies on the focus mode and DOM focus the
 * walk leaves behind, and an anchor there would dismiss the dialog it observes. The second test keeps that
 * precondition from being "fixed" away later. `probe-browse-mode-restore.test.ts` covers probes giving the
 * mode back; this file covers a consumer setting its own.
 *
 * SOURCE TEXT, as there: `capture-probes.ts` cannot be imported without guidepup. Markers are call syntax.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SOURCE = readFileSync(resolve(import.meta.dirname, "./capture-probes.ts"), "utf8");

function functionBody(name: string): string {
  const start = SOURCE.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `${name} not found in capture-probes.ts -- this test examines nothing until it is`);
  const rest = SOURCE.slice(start + 1);
  const nextFn = rest.search(/\n(?:async )?function /);
  return rest.slice(0, nextFn >= 0 ? nextFn : rest.length);
}

test("crossCheckAgainstElementsList restores browse mode before it opens the Elements List", () => {
  const body = functionBody("crossCheckAgainstElementsList");
  const restoreAt = body.indexOf("restoreBrowseMode(");
  const countsAt = body.indexOf("probeElementsListCounts(");
  assert.ok(countsAt >= 0, "crossCheckAgainstElementsList no longer calls probeElementsListCounts -- update this test");
  assert.ok(restoreAt >= 0,
    "crossCheckAgainstElementsList must CALL restoreBrowseMode: the walk can leave NVDA in focus mode, and NVDA+F7 opens the list from browse mode");
  assert.ok(restoreAt < countsAt, "restoreBrowseMode must run BEFORE probeElementsListCounts, not after it");
});

test("probeFocusOrder does not restore browse mode after its walk, which probeDialogEscape relies on", () => {
  const body = functionBody("probeFocusOrder");
  const walkAt = body.indexOf("walkTabOrder(");
  assert.ok(walkAt >= 0, "probeFocusOrder no longer calls walkTabOrder -- update this test");
  const afterWalk = body.slice(walkAt);
  assert.doesNotMatch(afterWalk, /restoreBrowseMode\(/,
    "a restore after the walk would dismiss the dialog probeDialogEscape observes");
  assert.doesNotMatch(afterWalk, /anchorToTop\(/,
    "an anchor after the walk would dismiss the dialog probeDialogEscape observes");
});
