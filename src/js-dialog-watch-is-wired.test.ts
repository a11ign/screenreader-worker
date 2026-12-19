/**
 * THE DIALOG WATCH IS ONLY A WATCH IF THE CAPTURE RUNS WITH IT (A11-737).
 *
 * `runCapture` must race `dialogWatch.failure` and end the watch in `finally`; `openFrozenPage` and `openPage` must
 * attach it before they navigate. Unwiring any of them fails nothing at run time: a dialog page would run to the hard
 * timeout again, which is the defect. READ FROM THE SOURCE because `server.ts` and `capture-setup.ts` import guidepup
 * and throw at module load where no screen reader exists, as `activation-budget-is-wired.test.ts` does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");
/** The text of one top-level function, from its declaration to the next top-level closing brace. */
const body = (source: string, declaration: string) => {
  const from = source.indexOf(declaration);
  assert.notEqual(from, -1, `${declaration} not found`);
  return source.slice(from, source.indexOf("\n}\n", from));
};

// The ORDER and the race are run for real in `js-dialog-watch.test.ts` (`navigateWatched`, `launchWatched`,
// `raceWithDialogWatch`). What only the source can show is that the call sites use them.
test("runCapture runs the capture through raceWithDialogWatch with the watchdog's failure, and ends the watch in finally", () => {
  const run = body(read("server.ts"), "async function runCapture");
  assert.match(run, /createJsDialogWatch\(/);
  assert.match(run, /raceWithDialogWatch\(dialogWatch,[\s\S]*?captureWithLocalRecovery\([^\n]*jsDialogWatch[^\n]*watchdog\.failure\)/);
  assert.match(run.slice(run.lastIndexOf("} finally {")), /dialogWatch\.end\(\)/);
});

test("openFrozenPage and the reused-window path navigate through navigateWatched; every cold launch through launchWatched", () => {
  const frozen = body(read("capture-setup.ts"), "export async function openFrozenPage");
  assert.match(frozen, /navigateWatched\(jsDialogWatch, CDP_PORT, \(\) => navigateExisting\(url\)\)/);
  assert.doesNotMatch(frozen, /await navigateExisting\(url\)/);
  const open = body(read("capture-setup.ts"), "export async function openPage");
  assert.match(open, /navigateWatched\(jsDialogWatch, CDP_PORT, \(\) => navigateExisting\(url\)\)/);
  assert.equal((open.match(/launchWatchedBrowser\(url, diag, app\)/g) ?? []).length, 3, "every cold launch goes through launchWatched");
  assert.doesNotMatch(open, /return launchBrowser\(/);
});

test("captureWithNvda passes the watch to both openers", () => {
  const core = read("capture-core.ts");
  assert.match(core, /openFrozenPage\(url, diag, \{[^}]*jsDialogWatch: opts\.jsDialogWatch/);
  assert.match(core, /openPage\(url, diag, \{[^}]*jsDialogWatch: opts\.jsDialogWatch/);
});
