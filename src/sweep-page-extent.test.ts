/**
 * A11-661: the page's extent either side of the structure sweep.
 * The page-side expression is run against a stub document; `runSweep` is read from source because capture-probes.ts
 * imports guidepup and throws at module load where no screen reader exists (the `sweep-scope.test.ts` exemption).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DOM_CENSUS_EXPRESSION, PAGE_EXTENT_EXPRESSION } from "./browser-session.ts";
import { sweepPageExtentMark } from "./sweep-page-extent.ts";

const reading = (documentHeight: number, scrollY: number, link: number) =>
  ({ documentHeight, scrollY, link, targetMatch: true, targetUrl: "https://example.test/" });
const at = (startedAtMs: number, tookMs: number) => ({ startedAtMs, tookMs });

test("the mark carries the earlier reading as before and the later one as after", () => {
  const mark = sweepPageExtentMark({
    before: reading(2000, 0, 70), after: reading(9000, 7000, 167), beforeAt: at(10, 2), afterAt: at(900, 3), leftSite: false,
  });
  assert.deepEqual(mark.before, { ...reading(2000, 0, 70), readAt: at(10, 2) });
  assert.deepEqual(mark.after, { ...reading(9000, 7000, 167), readAt: at(900, 3) });
});

test("a read that failed is 'not measured' on that side only", () => {
  const mark = sweepPageExtentMark({
    before: null, after: reading(1, 0, 2), beforeAt: at(1, 1), afterAt: at(5, 1), leftSite: false,
  });
  assert.deepEqual(mark.before, { error: "not measured", readAt: at(1, 1) });
  assert.equal((mark.after as { link: number }).link, 2);
});

test("once the site was left, after is 'left the site' whatever was read", () => {
  const mark = sweepPageExtentMark({
    before: reading(1, 0, 2), after: reading(5, 5, 5), beforeAt: at(1, 1), afterAt: at(5, 1), leftSite: true,
  });
  assert.deepEqual(mark.after, { error: "left the site" });
});

test("the mark holds readings only: no verdict, and readAt is nested", () => {
  const mark = sweepPageExtentMark({
    before: reading(1, 0, 2), after: reading(5, 5, 5), beforeAt: at(1, 1), afterAt: at(5, 1), leftSite: false,
  });
  assert.deepEqual(Object.keys(mark).sort(), ["after", "before"]);
  assert.ok(!("grew" in mark));
  for (const side of [mark.before, mark.after]) assert.equal(typeof (side as { readAt: unknown }).readAt, "object");
});

// The census also walks this selector for its tab-stop count, so a link needs the attribute API it reads.
type El = Record<string, unknown>;
const linkEl = (hidden = false): El => ({
  tagName: "A", getAttribute: () => null, hasAttribute: () => false, matches: () => false, checkVisibility: () => true,
  closest: (s: string) => (hidden && s === "[aria-hidden='true']" ? {} : null),
});

function stubPage({ links, height, scrollY }: { links: El[]; height: number; scrollY: number }) {
  const documentElement = { scrollHeight: height, getAttribute: () => null, closest: () => null };
  return {
    document: {
      scrollingElement: documentElement, documentElement,
      querySelectorAll: (selector: string) => (selector.startsWith("a[href]") ? links : []),
      querySelector: () => null,
    },
    window: { scrollY },
  };
}
const run = (expression: string, page: ReturnType<typeof stubPage>) =>
  new Function("document", "window", `return ${expression}`)(page.document, page.window);

test("PAGE_EXTENT_EXPRESSION reads height, scroll position and visible link count", () => {
  const page = stubPage({ links: [linkEl(), linkEl(), linkEl(true)], height: 4321, scrollY: 1200 });
  assert.deepEqual(run(PAGE_EXTENT_EXPRESSION, page), { documentHeight: 4321, scrollY: 1200, link: 2 });
});

test("it reads a later, taller page as later numbers", () => {
  const before = run(PAGE_EXTENT_EXPRESSION, stubPage({ links: [linkEl()], height: 800, scrollY: 0 }));
  const after = run(PAGE_EXTENT_EXPRESSION, stubPage({ links: [linkEl(), linkEl(), linkEl()], height: 3000, scrollY: 2200 }));
  assert.ok(after.documentHeight > before.documentHeight && after.link > before.link && after.scrollY > 0);
});

test("the link count is ONE definition: the DOM census and the extent read agree on the same page", () => {
  const page = stubPage({ links: [linkEl(), linkEl(true), linkEl(), linkEl()], height: 10, scrollY: 0 });
  const census = run(DOM_CENSUS_EXPRESSION, page);
  assert.equal(census.link, 3);
  assert.equal(run(PAGE_EXTENT_EXPRESSION, page).link, census.link);
});

const PROBES = readFileSync(resolve(import.meta.dirname, "capture-probes.ts"), "utf8");
const runSweepBody = (() => {
  const from = PROBES.indexOf("const runSweep = async () => {");
  assert.notEqual(from, -1, "runSweep no longer exists");
  return PROBES.slice(from, PROBES.indexOf("\n  };\n", from));
})();

test("runSweep reads before the sweep, after it, and before the post-submit rescan; one mark", () => {
  const before = runSweepBody.indexOf("await pageExtent()");
  const sweep = runSweepBody.indexOf("sweepEveryStructuralType(");
  const after = runSweepBody.lastIndexOf("await pageExtent()");
  const rescan = runSweepBody.indexOf("rescanFormFieldsAfterSubmit(");
  assert.ok(before >= 0 && before < sweep, "the before-read comes first");
  assert.ok(after > sweep && after < rescan, "the after-read follows the sweep and precedes the rescan");
  assert.equal(runSweepBody.split('diag.mark("sweepPageExtent"').length - 1, 1);
  assert.equal(PROBES.split('diag.mark("sweepPageExtent"').length - 1, 1);
});

test("no after-read is made once the site was left", () => {
  assert.match(runSweepBody, /leftSite \? null : await pageExtent\(\)/);
});
