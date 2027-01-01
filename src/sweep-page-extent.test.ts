/**
 * A11-661: the page's extent either side of the structure sweep.
 * The page-side expression is run against a stub document; `runSweep` is read from source because capture-probes.ts
 * imports guidepup and throws at module load where no screen reader exists (the `sweep-scope.test.ts` exemption).
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DOM_CENSUS_EXPRESSION, PAGE_EXTENT_EXPRESSION } from "./browser-session.ts";
import { sweepPageExtentMark, sweepWithPageExtent, type SweepPageExtentDetail } from "./sweep-page-extent.ts";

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
const linkEl = (hidden = false, { rendered = true, inert = false } = {}): El => ({
  tagName: "A", getAttribute: () => null, hasAttribute: () => false, matches: () => false, checkVisibility: () => rendered,
  closest: (s: string) => ((hidden && s === "[aria-hidden='true']") || (inert && s === "[inert]") ? {} : null),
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
  const links = [linkEl(), linkEl(true), linkEl(), linkEl(), linkEl(false, { rendered: false }), linkEl(false, { inert: true })];
  const page = stubPage({ links, height: 10, scrollY: 0 });
  const census = run(DOM_CENSUS_EXPRESSION, page);
  assert.equal(census.link, 3);
  assert.equal(run(PAGE_EXTENT_EXPRESSION, page).link, census.link);
});

/** Collaborators that log the order they were called in, so the orchestration runs for real. */
function harness({ reads, endedAfterSweep = false }: { reads: Array<ReturnType<typeof reading> | null>; endedAfterSweep?: boolean }) {
  const log: string[] = [];
  const marks: Array<{ event: string; detail: SweepPageExtentDetail }> = [];
  let clock = 0;
  let sweepDone = false;
  const next = [...reads];
  return {
    log, marks,
    args: {
      read: async () => { log.push("read"); clock += 5; return next.shift() ?? null; },
      now: () => clock,
      ended: () => sweepDone && endedAfterSweep,
      mark: (event: "sweepPageExtent", detail: SweepPageExtentDetail) => { log.push("mark"); marks.push({ event, detail }); },
      sweep: async () => { log.push("sweep"); clock += 100; sweepDone = true; },
    },
  };
}

test("sweepWithPageExtent reads, sweeps, reads, then writes ONE mark with the two readings", async () => {
  const h = harness({ reads: [reading(2000, 0, 70), reading(9000, 7000, 167)] });
  await sweepWithPageExtent(h.args);
  assert.deepEqual(h.log, ["read", "sweep", "read", "mark"]);
  assert.equal(h.marks.length, 1);
  assert.equal(h.marks[0].event, "sweepPageExtent");
  assert.deepEqual(h.marks[0].detail, {
    before: { ...reading(2000, 0, 70), readAt: { startedAtMs: 0, tookMs: 5 } },
    after: { ...reading(9000, 7000, 167), readAt: { startedAtMs: 105, tookMs: 5 } },
  });
});

test("sweepWithPageExtent makes NO after-read once the site was left", async () => {
  const h = harness({ reads: [reading(1, 0, 2), reading(5, 5, 5)], endedAfterSweep: true });
  await sweepWithPageExtent(h.args);
  assert.deepEqual(h.log, ["read", "sweep", "mark"]);
  assert.deepEqual(h.marks[0].detail.after, { error: "left the site" });
});

test("sweepWithPageExtent: a failed read is 'not measured' and the sweep still runs", async () => {
  const h = harness({ reads: [null, null] });
  await sweepWithPageExtent(h.args);
  assert.deepEqual(h.log, ["read", "sweep", "read", "mark"]);
  assert.deepEqual(h.marks[0].detail, {
    before: { error: "not measured", readAt: { startedAtMs: 0, tookMs: 5 } },
    after: { error: "not measured", readAt: { startedAtMs: 105, tookMs: 5 } },
  });
});

test("sweepWithPageExtent: a throwing sweep propagates and writes no mark", async () => {
  const h = harness({ reads: [reading(1, 0, 2)] });
  await assert.rejects(sweepWithPageExtent({ ...h.args, sweep: async () => { throw new Error("boom"); } }), /boom/);
  assert.equal(h.marks.length, 0);
});

// capture-probes.ts imports guidepup, so the CALL SITE is read from source (the sweep-scope.test.ts exemption); the
// behaviour behind it is exercised above.
const PROBES = readFileSync(resolve(import.meta.dirname, "capture-probes.ts"), "utf8");
const runSweepBody = (() => {
  const from = PROBES.indexOf("const runSweep = async () => {");
  assert.notEqual(from, -1, "runSweep no longer exists");
  return PROBES.slice(from, PROBES.indexOf("\n  };\n", from));
})();

test("runSweep wraps the sweep in sweepWithPageExtent, leaves the post-submit rescan to the press step, and writes no mark itself", () => {
  const wrap = runSweepBody.indexOf("sweepWithPageExtent(");
  const sweep = runSweepBody.indexOf("sweepEveryStructuralType(");
  const rescan = runSweepBody.indexOf("rescanFormFieldsAfterSubmit(");
  assert.ok(wrap >= 0 && wrap < sweep);
  assert.equal(rescan, -1, "A11-808: nothing has been pressed when the sweep ends");
  assert.match(runSweepBody, /read: pageExtent/);
  assert.match(runSweepBody, /ended: site\.ended/);
  assert.equal(PROBES.split('diag.mark("sweepPageExtent"').length - 1, 0);
});
