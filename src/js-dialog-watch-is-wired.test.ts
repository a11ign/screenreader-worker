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

test("runCapture races the dialog watch's failure, hands the watch to the capture and ends it in finally", () => {
  const run = body(read("server.ts"), "async function runCapture");
  assert.match(run, /createJsDialogWatch\(/);
  assert.match(run, /Promise\.race\(\[[^\]]*dialogWatch\.failure[^\]]*\]\)/);
  assert.match(run, /jsDialogWatch: dialogWatch/);
  const finallyBlock = run.slice(run.lastIndexOf("} finally {"));
  assert.match(finallyBlock, /dialogWatch\.end\(\)/);
});

test("openFrozenPage attaches the watch before it navigates", () => {
  const open = body(read("capture-setup.ts"), "export async function openFrozenPage");
  const attach = open.indexOf("jsDialogWatch?.attach(");
  assert.notEqual(attach, -1);
  assert.ok(attach < open.indexOf("navigateExisting(url)"), "attach comes before navigateExisting");
});

test("openPage attaches before a reused window navigates, and after every launch", () => {
  const open = body(read("capture-setup.ts"), "export async function openPage");
  assert.ok(open.indexOf("await watch();") < open.indexOf("navigateExisting(url)"));
  assert.match(open, /const watch = async \(\) => \{ await jsDialogWatch\?\.attach\(CDP_PORT\); \};/);
  assert.equal((open.match(/launchWatched\(url, diag, app\)/g) ?? []).length, 3, "every cold launch goes through launchWatched");
  assert.doesNotMatch(open.replace(/const launchWatched[\s\S]*?\n {2}};/, ""), /return launchBrowser\(/);
});

test("captureWithNvda passes the watch to both openers", () => {
  const core = read("capture-core.ts");
  assert.match(core, /openFrozenPage\(url, diag, \{[^}]*jsDialogWatch: opts\.jsDialogWatch/);
  assert.match(core, /openPage\(url, diag, \{[^}]*jsDialogWatch: opts\.jsDialogWatch/);
});
