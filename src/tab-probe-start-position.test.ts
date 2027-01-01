/**
 * `probeFocusOrder` and `probeFocusContext` both Tab-walk relative to whatever DOM focus an earlier probe
 * left behind — the same exposure `§43` fixed in `probeFocusReveal`, found by `docs/probe-side-effects.md`'s
 * audit. `anchorToTop` (which both already called) resets NVDA's caret and mode and never DOM focus, so
 * without this fix each probe's first Tab moves relative to whatever the sweep's own disclosure activation
 * (unconditional, not gated on an opt-in flag) left focused — and `probeFocusOrder` is the channel 2.1.1,
 * 2.1.2, 2.4.1 and 2.4.3 all read.
 *
 * THIS FILE READS THE SOURCE BECAUSE OF WHAT IT ASSERTS, NOT BECAUSE IMPORTING IS IMPOSSIBLE — corrected
 * 2026-09-23 (#2121). The paragraph here used to read "Neither probe can be driven without real NVDA —
 * `capture-core.ts` imports guidepup, which throws at module load with no screen reader present — so
 * nothing here can import and call them." That was true when it was written and is now false: **#1772 made
 * the guidepup binding lazy**, `capture-probes.ts` takes `nvda`/`ensureGuidepup` from `capture-setup.ts`,
 * and the file imports clean on a Linux host with no screen reader. `focus-reveal-walk-depth.test.ts` next
 * door imports it and CALLS `walkToReveal`, which is the demonstration.
 *
 * What survives the correction is the reason this particular guard still reads text: every assertion below
 * is about WHERE A CALL SITS — that `resetFocusToDocumentStart` runs BEFORE a walk begins, in every probe
 * that walks. An import cannot observe an ordering inside a function body; only the source can. The stale
 * sentence made that look like a limitation to route around rather than the right tool for this claim, and
 * a test file arguing the opposite sat beside it.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SOURCE = readFileSync(resolve(import.meta.dirname, "./capture-probes.ts"), "utf8");

/**
 * Comments out, so a source-read guard cannot be satisfied by PROSE.
 *
 * #1205, found by `worker-capture`: `functionBody` did not strip and five tests read it, so replacing
 * `probeFocusReveal`'s reset with a COMMENT naming the call left the suite 7/0 green with the reset
 * gone -- defeating the direct clause and the caller-side clause together, because both read the same
 * unstripped text. It is #1197's defect (a guard reading its own paragraph) in the half of this file
 * nobody had touched, and it is this row's own shape one level up: the function that got stripping is
 * guarded against prose, and the five that did not, were not.
 */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/**
 * Every TOP-LEVEL declaration in the file, in source order — the boundaries a body runs between.
 *
 * NOT JUST FUNCTIONS, AND #2121 IS WHY. This scan used to end a function's body at the next `function`,
 * so anything else declared between two functions was charged to the EARLIER one. That is silent while
 * nothing sits there and wrong the moment something does: `LIVE_WALK_IO`, the object `walkToReveal` takes
 * its Tab press from, sits between `probeDialogEscape` and `walkToReveal`, and the old boundary read its
 * `nvda.press("Tab")` as `probeDialogEscape`'s — reporting a probe that does not walk the tab order as an
 * unaccounted Tab walker. A misattributed body fails in both directions, so the fix is the boundary rather
 * than an exemption for the one case that exposed it.
 *
 * `export` is matched too: `walkToReveal` is exported since #2121 so a test can drive it, and a scan blind
 * to that spelling loses the declaration entirely.
 */
const DECLARATION = /\n(?:export )?(?:async )?(?:function|const|let|class) ([A-Za-z0-9_]+)/g;

function topLevelDeclarations(): { name: string; at: number; isFunction: boolean }[] {
  return [...SOURCE.matchAll(DECLARATION)]
    .map((m) => ({ name: m[1], at: m.index ?? 0, isFunction: m[0].includes("function") }));
}

/** Source from `at` up to the next top-level declaration, comments stripped. */
function bodyFrom(declarations: { at: number }[], index: number): string {
  const start = declarations[index].at;
  const end = index + 1 < declarations.length ? declarations[index + 1].at : SOURCE.length;
  return stripComments(SOURCE.slice(start, end));
}

/** The body of one top-level `function <name>(...) {...}`, up to the next top-level declaration. */
function functionBody(name: string): string {
  const declarations = topLevelDeclarations();
  const index = declarations.findIndex((d) => d.isFunction && d.name === name);
  assert.ok(index >= 0, `${name} not found in capture-probes.ts -- this test examines nothing until it is`);
  return bodyFrom(declarations, index);
}

test("probeFocusOrder's walk resets DOM focus itself, immediately before the first Tab, with nothing awaited between (A11-724)", () => {
  const walk = functionBody("walkTabOrder");
  assert.match(walk, /startAtDocument:\s*async[\s\S]*resetFocusToDocumentStart\(\)/, "the walk's startAtDocument seam must run the reset");
  const tabWalk = stripComments(readFileSync(resolve(import.meta.dirname, "tab-walk.ts"), "utf8"));
  const first = tabWalk.slice(tabWalk.indexOf("async function firstTab"));
  const call = "await seams.startAtDocument()";
  const startAt = first.indexOf(call);
  const pressAt = first.indexOf("await seams.press(state)");
  assert.ok(startAt >= 0 && pressAt > startAt, "firstTab must reset before its first press");
  assert.doesNotMatch(first.slice(startAt + call.length, pressAt), /await/, "no await between the final reset and the first press");
  assert.doesNotMatch(first.slice(0, pressAt), /\bif\s*\(/, "the final reset is not behind a condition (a dialog, say)");
  assert.doesNotMatch(functionBody("probeFocusOrder"), /resetFocusToDocumentStart\(\)/, "probeFocusOrder keeps no earlier reset: the walk's is the one");
});

test("probeFocusContext resets DOM focus before its Tab walk, not just its own caret", () => {
  const body = functionBody("probeFocusContext");
  const resetAt = body.indexOf("resetFocusToDocumentStart()");
  const loopAt = body.indexOf("walkToContextChange(");
  assert.ok(resetAt >= 0, "probeFocusContext must call resetFocusToDocumentStart -- the same §43 fix");
  assert.ok(loopAt >= 0, "the Tab-walk loop marker moved -- update this test to find the walk, not to pass");
  assert.ok(resetAt < loopAt,
    "the reset must run BEFORE the walk begins, or it cannot protect the walk's first stop");
});

test("both probes record startedFrom and focusReset on their own mark, not just call the reset blindly", () => {
  // A reset that runs but is never recorded is the same silence this repo has already paid for once:
  // "did not need to" and "never ran" must stay distinguishable, and that needs the mark to carry both
  // fields -- not just the call to exist somewhere in the function body.
  for (const name of ["probeFocusOrder", "probeFocusContext"]) {
    const body = functionBody(name);
    assert.match(body, /startedFrom/, `${name} must record where the walk started, on its diagnostic mark`);
    assert.match(body, /focusReset/, `${name} must record whether the reset applied, on its diagnostic mark`);
  }
});

/**
 * #1205 (#31's code half): THE GUARD REACHED THE SIBLINGS AND NOT THE ORIGINAL.
 *
 * §43 is about `probeFocusReveal` — 1.4.13's probe, the one whose two captures of the same URL
 * disagreed because one path left focus on `Security question` (panel one Tab away) and the other on
 * `Daytime telephone` (eight Tabs never reached it). **Its fix is merged and nothing held it there.**
 * The two tests above guard `probeFocusOrder` and `probeFocusContext`, which INHERITED the fix from it;
 * `probeFocusReveal` appeared in this file exactly once, in a comment. Deleting its reset failed nothing.
 *
 * That is this repository's "a fix applied at one call site when the behaviour reaches several",
 * inverted: the guard reached the copies and not the original.
 *
 * SO THIS PINS THE CLASS RATHER THAN A THIRD INSTANCE. The population is DERIVED — every function in
 * `capture-probes.ts` that presses Tab — because a hand-typed list of three is how the first two came
 * to be guarded and the third did not. Five functions press Tab today and only two were named here.
 *
 * EVERY MEMBER IS CLASSIFIED AND THE EXEMPTIONS CARRY THEIR REASON, because a walk that resets is not
 * the only correct answer: two of the five must NOT reset, and a guard that demanded it of them would
 * fire on correct code — the mistake this repo has paid for most often.
 */

/**
 * What "this function walks the tab order" looks like in source.
 *
 * TWO SPELLINGS SINCE #2121, and the second is not a loophole. `walkToReveal` no longer names
 * `nvda.press("Tab")` in its own body: its press comes from the `io` seam that lets a test drive the walk
 * to stop 7 without a screen reader. The press did not go away — it moved one line, into `LIVE_WALK_IO` —
 * and a guard that only knew the old spelling would have quietly stopped covering the one probe §43 is
 * actually ABOUT. Matching `io.press()` keeps the population derived rather than shrinking it to whatever
 * the current syntax happens to be.
 */
const PRESSES_TAB = /nvda\.press\("Tab"\)|\bio\.press\(\)/;

/** Every function in `capture-probes.ts` whose own body presses Tab, with that body. */
function tabWalkers(): { name: string; body: string }[] {
  const declarations = topLevelDeclarations();
  return declarations
    .map((d, i) => ({ name: d.name, isFunction: d.isFunction, body: bodyFrom(declarations, i) }))
    .filter((d) => d.isFunction && PRESSES_TAB.test(d.body))
    .map(({ name, body }) => ({ name, body }));
}

/**
 * Why a Tab-walker may legitimately start from wherever focus already is.
 *
 * Each entry is a claim about the probe's PURPOSE, not a note that it currently lacks a reset — an
 * exemption that only says "this one does not do it" is the defect wearing a table.
 */
const MAY_START_ANYWHERE: Record<string, string> = {
  focusedAfterTab:
    "one-shot, and RELATIVE BY DESIGN: its single caller asks `routeChangeFocusAfter` -- where did focus "
    + "go after the route change -- so 'the next stop from here' IS the measurement. A reset would "
    + "destroy the question rather than protect it.",
  pressTabAndObserve:
    "ONE Tab of `walkTabOrder`, which only `probeFocusOrder` calls, after its own reset (the first test above "
    + "pins that order) -- the helper is a step of the walk, and the start position is the walk's, not its.",
  probeElementsListCounts:
    "its Tab moves focus INSIDE NVDA's elements-list dialog (from the radio group to the tree, so Home "
    + "reaches the first row), not along the page's tab order. The page's starting position is not an "
    + "input to it.",
};

/** A walk whose reset is performed by its caller, named with the caller that performs it. */
const RESET_BY_CALLER: Record<string, string> = {
  walkToReveal: "probeFocusReveal",
  walkToContextChange: "probeFocusContext",
};

test("#1205: every Tab-walking probe is accounted for -- the population is derived, not typed", () => {
  const walkers = tabWalkers();
  // Guard the guard: a regex that stops matching makes every assertion below vacuous, and the walk
  // would still be "finding functions".
  assert.ok(walkers.length >= 5,
    `only ${walkers.length} Tab-walking function(s) found in capture-probes.ts; the scan is broken and `
    + "every check below would pass having examined nothing");
  const unaccounted = walkers
    .map((w) => w.name)
    .filter((n) => !(n in MAY_START_ANYWHERE) && !(n in RESET_BY_CALLER)
      && !/resetFocusToDocumentStart\(\)/.test(walkers.find((w) => w.name === n)?.body ?? ""));
  assert.deepEqual(unaccounted, [],
    `${unaccounted.length} function(s) walk the tab order and neither reset DOM focus first nor carry a `
    + "stated reason for starting wherever focus already is. Add the reset, or add an entry to "
    + `MAY_START_ANYWHERE saying what the probe MEASURES that makes the start position part of it:\n  `
    + unaccounted.join("\n  "));
});

test("#1205: probeFocusReveal resets before walkToReveal -- §43's own probe, guarded at last", () => {
  const body = functionBody("probeFocusReveal");
  const resetAt = body.indexOf("resetFocusToDocumentStart()");
  const walkAt = body.indexOf("walkToReveal(");
  assert.ok(resetAt >= 0,
    "probeFocusReveal must call resetFocusToDocumentStart -- §43 is ABOUT this probe, and until #1205 "
    + "nothing here held the fix in place while both probes that copied it were guarded");
  assert.ok(walkAt >= 0, "the walk moved or was renamed -- update this test to find it, not to pass");
  assert.ok(resetAt < walkAt,
    "the reset must run BEFORE walkToReveal, or the walk's first Tab still moves from wherever the "
    + "previous probe left focus -- the exact difference between §43's two captures of one URL");
  assert.match(body, /startedFrom/,
    "and it must record where the walk started: `revealed: false` and `revealed: false FROM HERE` are "
    + "different evidence, which is what §43 says the fix has to make distinguishable");
  assert.match(body, /focusReset/,
    "and whether the reset applied -- 'did not need to' and 'never ran' must stay apart");
});

test("#1205: every exemption names a function that still exists, so the table cannot rot", () => {
  const present = new Set(tabWalkers().map((w) => w.name));
  const phantom = [...Object.keys(MAY_START_ANYWHERE), ...Object.keys(RESET_BY_CALLER)]
    .filter((name) => !present.has(name));
  assert.deepEqual(phantom, [],
    `${phantom.length} exemption(s) name a function that no longer presses Tab. An exemption whose `
    + "subject is gone is debris, and it makes the table look like it covers more than it does:\n  "
    + phantom.join("\n  "));
});

test("#1205: a caller-side reset is REAL -- the named caller does it before the call", () => {
  for (const [walk, caller] of Object.entries(RESET_BY_CALLER)) {
    const body = functionBody(caller);
    const resetAt = body.indexOf("resetFocusToDocumentStart()");
    const callAt = body.indexOf(`${walk}(`);
    assert.ok(resetAt >= 0 && callAt >= 0 && resetAt < callAt,
      `${walk} is exempted as "reset by ${caller}", but ${caller} does not reset before calling it. `
      + "An exemption that points at a caller which does not do the thing is worse than no exemption");
  }
});
