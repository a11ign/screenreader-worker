/**
 * A census that FAILED is not a reading of the page.
 *
 * `waitForPageToSettle` (the rule: `page-settle.ts`) is the only non-speech wait in the capture path, and it exists because speech
 * settles just as happily on a shell as on a rendered page. Measured 2026-08-26 on the Met Office
 * warnings page: captured as `"blank"`, 27 announcements of navigation, a census of `heading=0` while
 * its published HTML carries FORTY headings — and two WCAG findings against a page with neither fault.
 *
 * The wait compared consecutive census shapes. `structuralCensus()` answers `{ error }` when CDP does not
 * reply, which is TRUTHY, so a guard testing only for a missing value let it through and reading four
 * absent counts off it produced the literal string `"undefined/undefined/undefined/undefined"`. Two
 * consecutive failures therefore compared EQUAL and the wait returned "settled" having learnt nothing,
 * putting back exactly the shell-capture it was written to prevent.
 *
 * Found by typechecking `capture-core.ts`, not by a failing capture — the outcome of the bug is "we
 * stopped waiting", which looks like success from every angle this project measures.
 */
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";

import * as browserSession from "./browser-session.ts" with { rstest: "importActual" };
import { censusShape, createDiagnostics } from "./capture-pure.ts";
import { waitForPageToSettle } from "./capture-setup.ts";
import { SETTLE_BUDGET_MS, waitForStillPage } from "./page-settle.ts";
import type { Page, PageAt } from "./page-settle.types.ts";

rs.mock("./browser-session.ts", () => ({
  ...browserSession,
  structuralCensus: async () => ({ heading: 2, link: 0, graphic: 0, landmark: 0 }),
  tabbableCount: async () => 7,
}));

test("the capture's settle wait marks `pageSettled` with what the rule saw", async () => {
  const diag = createDiagnostics();
  await waitForPageToSettle(diag);
  const mark = diag.entries.find((entry) => entry.event === "pageSettled");
  assert.deepEqual([mark?.shape, mark?.tabbable], ["2/0/0/0", 7]);
});

test("an errored census is not comparable, so two failures never agree", () => {
  assert.equal(censusShape({ error: "CDP /json/list returned HTTP 500" }), null,
    "an errored census must not be comparable, or two failures agree with each other");
  assert.equal(censusShape(null), null, "and a missing one is the same non-answer");
  assert.equal(censusShape(undefined), null);
});

test("THE CONTROL: a real census IS comparable, and a changing page reads as changing", () => {
  // Without this, every assertion above is satisfied by a function that returns null always — which
  // would make the settle wait run its full budget on every capture instead.
  assert.equal(censusShape({ heading: 3, link: 9, graphic: 1, landmark: 2 }), "3/9/1/2");
  assert.equal(censusShape({ heading: 3, link: 9, graphic: 1, landmark: 2 }),
    censusShape({ heading: 3, link: 9, graphic: 1, landmark: 2 }),
    "two identical readings must agree, or a settled page never settles");
  assert.notEqual(censusShape({ heading: 3, link: 9, graphic: 1, landmark: 2 }),
    censusShape({ heading: 4, link: 9, graphic: 1, landmark: 2 }),
    "a page still growing headings must read as still moving");
});

test("a page with genuinely nothing on it still counts as a reading", () => {
  // `1.3.1:no-headings` exists precisely to catch a page with no headings, and this repo's most expensive
  // rule is that a check must never reject evidence whose absence is the finding. An all-zero census is
  // an ANSWER — the page is settled and empty — and must not be confused with the error case above.
  assert.equal(censusShape({ heading: 0, link: 0, graphic: 0, landmark: 0 }), "0/0/0/0");
});

/**
 * A11-1243: the rule itself, over the page `at` reads as at each time of a stand-in clock: a `[headings, tab stops]` pair,
 * or `null` for a read that failed. No browser, no real waiting.
 */
async function settle(at: PageAt) {
  let clock = 0;
  const page = () => at(clock);
  return waitForStillPage({
    census: async () => censusOf(page()),
    tabbable: async () => page()?.[1] ?? null,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      assert.ok(clock < 10 * SETTLE_BUDGET_MS, "the wait went on far past its ceiling");
    },
  });
}

const censusOf = (page: ReturnType<PageAt>) => (page ? { heading: page[0], link: 0, graphic: 0, landmark: 0 } : { error: "CDP did not answer" });

const resting: Page = [3, 9];

test("a still page settles at the first read past 1,500 ms", async () => {
  assert.deepEqual(await settle(() => resting), { reads: 5, waitedMs: 1600, stillMs: 1600, tabbable: 9, shape: "3/0/0/0" });
});

for (const gap of [431, 473, 1009]) {
  test(`structure that arrives ${gap} ms after the last, a gap measured on 18140, 18662 or 18112, is waited for`, async () => {
    const mark = await settle((ms) => (ms < gap ? resting : [34, 115]));
    assert.equal("shape" in mark && mark.shape, "34/0/0/0");
    assert.equal(mark.tabbable, 115);
  });
}

test("a change of the tab-stop count alone starts the still time again", async () => {
  const mark = await settle((ms) => (ms < 1200 ? resting : [3, 10]));
  assert.equal(mark.tabbable, 10);
  assert.equal(mark.waitedMs, 2800);
});

for (const [what, failed] of [["census", null], ["tab-stop count", [3, null]]] as const) {
  test(`a read whose ${what} failed does not count as still`, async () => {
    const mark = await settle((ms) => (ms === 800 ? failed : resting));
    assert.equal(mark.waitedMs, 2800, "1,500 ms counted again from the read after the failed one");
    assert.equal(mark.stillMs, 1600);
  });
}

test("a shape that never rests ends at the ceiling, marked unsettled", async () => {
  const mark = await settle((ms) => [ms, 9]);
  assert.equal(mark.waitedMs, SETTLE_BUDGET_MS);
  assert.deepEqual("settled" in mark && [mark.settled, mark.sawCensus], [false, true]);
  assert.equal(SETTLE_BUDGET_MS, 12_000);
});

test("a census that never answers ends at the ceiling and says nothing was seen", async () => {
  const mark = await settle(() => null);
  assert.deepEqual("settled" in mark && [mark.settled, mark.sawCensus, mark.tabbable, mark.stillMs], [false, false, null, 0]);
});

test("reads that all fail after a first good one leave what that one saw on the unsettled mark", async () => {
  const mark = await settle((ms) => (ms === 0 ? resting : null));
  assert.deepEqual("settled" in mark && [mark.settled, mark.sawCensus, mark.tabbable], [false, true, 9]);
});

test("a tab-stop count that is never readable says no shape was seen, not that the page kept changing", async () => {
  const mark = await settle(() => [3, null]);
  assert.deepEqual("settled" in mark && [mark.settled, mark.sawCensus], [false, false]);
});

test("a page with nothing on it settles, and is not waited for to grow something", async () => {
  const mark = await settle(() => [0, 0]);
  assert.equal("shape" in mark && mark.shape, "0/0/0/0");
  assert.equal(mark.waitedMs, 1600);
});
