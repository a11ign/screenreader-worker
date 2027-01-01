// A11-848: THE CENSUS'S LINK COUNT AGAINST A REAL CHROMIUM. What `checkVisibility` and `[inert]` answer for hidden markup is
// the browser's to say, so the two census programs run on a real page. The empty structure stands in for what NVDA finds on a
// page with nothing to find; this test makes no speech claim. Skips, with its reason, where no Chromium can start.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { DOM_CENSUS_EXPRESSION, PAGE_EXTENT_EXPRESSION } from "./browser-session.ts";
import { FAULT, faultCode } from "./capture-faults.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { connect, fixturePage, launch, SKIP, until, type Cdp, type Json } from "./js-dialog-chromium-harness.ts";
import { failIfStructureSweepsSkipped } from "./structure-self-check.ts";

async function withPage(file: string, body: (cdp: Cdp) => Promise<void>) {
  const page = await fixturePage("link-count", file);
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

test.skipIf(Boolean(SKIP))("a page whose only links are hidden counts none, and its empty structure passes the self-check", { timeout: 60_000 }, async () => {
  await withPage("only-hidden.html", async (cdp) => {
    const census = await cdp.evaluate(DOM_CENSUS_EXPRESSION);
    assert.deepEqual([census.heading, census.link, census.linkHidden], [0, 0, 4]);
    assert.equal((await cdp.evaluate(PAGE_EXTENT_EXPRESSION)).link, 0);
    assert.doesNotThrow(() => checkEmptyStructure(census));
  });
});

test.skipIf(Boolean(SKIP))("one visible link among them is counted, and the same empty structure fails", { timeout: 60_000 }, async () => {
  await withPage("one-visible.html", async (cdp) => {
    const census = await cdp.evaluate(DOM_CENSUS_EXPRESSION);
    assert.deepEqual([census.link, census.linkHidden], [1, 4]);
    assert.equal((await cdp.evaluate(PAGE_EXTENT_EXPRESSION)).link, 1);
    assert.throws(() => checkEmptyStructure(census), (error) => faultCode(error) === FAULT.STRUCTURE_SWEEPS_SKIPPED);
  });
});

test.skipIf(Boolean(SKIP))("behind a native modal, `linkCounted` is the rendered links outside it, so the reachable number is the dialog's own", { timeout: 60_000 }, async () => {
  await withPage("one-visible.html", async (cdp) => {
    await cdp.evaluate("document.body.insertAdjacentHTML('beforeend', '<dialog><a href=\"/own\">own</a></dialog>'); document.querySelector('dialog').showModal()");
    const census = await cdp.evaluate(DOM_CENSUS_EXPRESSION);
    assert.deepEqual(census.behindModal, { heading: 0, link: 5, linkCounted: 1 });
    assert.equal(census.link - census.behindModal.linkCounted, 1);
  });
});
