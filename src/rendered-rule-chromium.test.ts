// A11-892: THE ONE RENDERED RULE AGAINST A REAL CHROMIUM. What the tree holds and where Tab lands are the browser's to say,
// so each answer is compared with `Accessibility.getFullAXTree` and with a real Tab press. An empty structure stands in for
// what NVDA finds on a page with nothing to find; this test makes no speech claim. Skips, with its reason, where no
// Chromium can start.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { DOM_CENSUS_EXPRESSION, PAGE_EXTENT_EXPRESSION, RENDERED_SOURCE, TAB_STOP_COUNT_EXPRESSION } from "./browser-session.ts";
import { FAULT, faultCode } from "./capture-faults.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { connect, fixturePage, launch, SKIP, until, type Cdp, type Json } from "./js-dialog-chromium-harness.ts";
import { failIfStructureSweepsSkipped } from "./structure-self-check.ts";

async function withPage(file: string, body: (cdp: Cdp) => Promise<void>) {
  const page = await fixturePage("rendered-rule", file);
  const browser = await launch();
  try {
    const cdp = await connect(browser.port);
    await cdp.send("Page.navigate", { url: page.url });
    await until("the page to load", 10_000, async () => (await cdp.evaluate("location.href !== 'about:blank' && document.readyState === 'complete'")) === true);
    await body(cdp);
    cdp.close();
  } finally {
    await browser.stop();
    await page.close();
  }
}

/** The self-check over this census and sweeps that found nothing. */
function checkEmptyStructure(census: Json): void {
  const diag = createDiagnostics([{ event: "pageState", ...census }, { event: "sweep", type: "link", found: 0, prevStop: "exhausted" }]);
  failIfStructureSweepsSkipped({ headings: [], links: [] }, diag);
}

const skipped = (error: unknown) => faultCode(error) === FAULT.STRUCTURE_SWEEPS_SKIPPED;

async function censusAndExtent(cdp: Cdp) {
  const census = await cdp.evaluate(DOM_CENSUS_EXPRESSION);
  assert.equal((await cdp.evaluate(PAGE_EXTENT_EXPRESSION)).link, census.link, "the page extent counts what the census does");
  return census;
}

test.skipIf(Boolean(SKIP))("a page whose only links are display: contents counts them, and an empty structure fails the self-check", { timeout: 60_000 }, async () => {
  await withPage("only-contents-links.html", async (cdp) => {
    const census = await censusAndExtent(cdp);
    assert.deepEqual([census.link, census.linkHidden], [2, 0]);
    assert.throws(() => checkEmptyStructure(census), skipped);
  });
});

test.skipIf(Boolean(SKIP))("a page whose only headings are display: contents counts them, and an empty structure fails the self-check", { timeout: 60_000 }, async () => {
  await withPage("only-contents-headings.html", async (cdp) => {
    const census = await censusAndExtent(cdp);
    assert.deepEqual([census.heading, census.headingHidden], [2, 0]);
    assert.throws(() => checkEmptyStructure(census), skipped);
  });
});

test.skipIf(Boolean(SKIP))("a page whose only headings and links are visibility: hidden counts none, and its empty structure passes", { timeout: 60_000 }, async () => {
  await withPage("only-visibility-hidden.html", async (cdp) => {
    const census = await censusAndExtent(cdp);
    assert.deepEqual([census.heading, census.headingHidden, census.link, census.linkHidden], [0, 2, 0, 3]);
    assert.doesNotThrow(() => checkEmptyStructure(census));
  });
});

test.skipIf(Boolean(SKIP))("for each styling of a link, the rule answers what Chromium's accessibility tree holds", { timeout: 60_000 }, async () => {
  await withPage("link-rows.html", async (cdp) => {
    const rule: [string, boolean][] = await cdp.evaluate(
      `[...document.querySelectorAll("[data-row]")].map((el) => [el.dataset.row, (${RENDERED_SOURCE})(el)])`);
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const held = new Set(nodes.filter((node: Json) => !node.ignored && node.role?.value === "link").map((node: Json) => node.name?.value));
    assert.equal(rule.length, 35);
    assert.deepEqual(rule, rule.map(([row]) => [row, held.has(row)]));
    // Both answers occur, so a tree read that found nothing could not agree with the rule.
    assert.deepEqual(rule.filter(([, counted]) => counted).map(([row]) => row), [
      "plain", "contents", "contents-empty", "contents-in-contents", "contents-in-summary", "contents-in-open-details",
      "contents-slotted", "canvas-fallback", "canvas-contents", "visible-in-hidden", "contents-visible-in-hidden", "opacity-zero", "opacity-zero-parent",
    ]);
  });
});

/** The ids Tab lands on, pressed from the top of the page until it leaves the page or comes round. */
async function tabbedTo(cdp: Cdp): Promise<string[]> {
  const stops: string[] = [];
  for (let press = 0; press < 30; press += 1) {
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    const id: string = await cdp.evaluate("document.activeElement === document.body ? '' : document.activeElement.id");
    if (!id || stops.includes(id)) return stops;
    stops.push(id);
  }
  throw new Error("Tab never left the page");
}

test.skipIf(Boolean(SKIP))("tabbable counts where Tab lands: not display: contents or visibility: hidden controls, and opacity: 0 ones", { timeout: 60_000 }, async () => {
  await withPage("tab-stops.html", async (cdp) => {
    const census = await cdp.evaluate(DOM_CENSUS_EXPRESSION);
    const stopCount = await cdp.evaluate(TAB_STOP_COUNT_EXPRESSION);
    const stops = await tabbedTo(cdp);
    assert.deepEqual(stops, ["plain", "opacity-link", "opacity-button", "opacity-checkbox", "visible-in-hidden", "area", "canvas-button"]);
    // The census counts neither: its selector has no `area`, and canvas fallback content has no box.
    assert.equal(census.tabbable, stops.length - 2);
    assert.equal(stopCount, stops.length);
  });
});
