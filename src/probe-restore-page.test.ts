/**
 * The page-side half of the restore (A11-590), run in a real Chromium: nothing else parses these strings.
 *
 * Skips, saying why, where no Chromium can start (CI installs none).
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright";
import { collapseExpression, EXPANDED_READ_EXPRESSION, type ExpandedRead } from "./browser-session.ts";
import { newlyExpanded } from "./capture-pure.ts";

const launched: Browser | string = await chromium.launch().catch((error: Error) => String(error.message).split("\n")[0] ?? "");
const skip = typeof launched === "string" ? `no Chromium can start here (${launched}); the page scripts were NOT run` : undefined;
after(async () => { if (typeof launched !== "string") await launched.close(); });

const PAGE = `<!doctype html><title>Filters</title>
<button id="open-at-load" aria-expanded="true">Court</button>
<form action="/submitted">
  <button id="filters" aria-expanded="false">Apply filters</button>
</form>
<a id="menu" href="/elsewhere" aria-expanded="false">About</a>
<button id="stuck" aria-expanded="false">Stuck</button>
<div id="host"></div>
<script>
  const toggle = (el) => el.addEventListener("click", () =>
    el.setAttribute("aria-expanded", String(el.getAttribute("aria-expanded") !== "true")));
  toggle(document.getElementById("open-at-load"));
  toggle(document.getElementById("filters"));
  toggle(document.getElementById("menu"));
  document.getElementById("stuck").addEventListener("click", (e) => e.target.setAttribute("aria-expanded", "true"));
  const root = document.getElementById("host").attachShadow({ mode: "open" });
  root.innerHTML = '<div><button aria-expanded="false">  Share\\n  this </button></div>';
  toggle(root.querySelector("button"));
</script>`;

async function open(): Promise<Page> {
  const page = await (launched as Browser).newPage();
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
  await page.goto("https://page.test/search#top");
  return page;
}

const readIn = async (page: Page) => await page.evaluate(EXPANDED_READ_EXPRESSION) as ExpandedRead;

/** What the sweep's probe does: press each of these once. */
async function press(page: Page) {
  await page.evaluate(`for (const el of [document.getElementById("filters"), document.getElementById("stuck"),
    document.getElementById("host").shadowRoot.querySelector("button")]) el.setAttribute("aria-expanded", "true");
    document.getElementById("menu").setAttribute("aria-expanded", "true");`);
}

test("opened controls are read, shadow roots included, and closed without leaving or submitting", { skip }, async () => {
  const page = await open();
  const baseline = await readIn(page);
  assert.equal(baseline.documentUrl, "https://page.test/search");
  assert.deepEqual(baseline.controls.map((c) => [c.name, c.role, c.rendered]), [["Court", "button", true]]);

  await press(page);
  const opened = newlyExpanded(baseline.controls, (await readIn(page)).controls);
  assert.deepEqual(opened.map((c) => c.name), ["Apply filters", "About", "Stuck", "Share this"]);

  await page.evaluate(collapseExpression(opened.map((c) => c.path), baseline.documentUrl));
  await page.waitForLoadState();
  assert.deepEqual(newlyExpanded(baseline.controls, (await readIn(page)).controls).map((c) => c.name), ["Stuck"]);
  assert.equal(page.url(), "https://page.test/search#top", "neither the link nor the submit button navigated");
  assert.equal(await page.getAttribute("#open-at-load", "aria-expanded"), "true", "open at load, so not touched");
});

test("nothing is clicked in a document other than the one the paths were read from", { skip }, async () => {
  const page = await open();
  await press(page);
  const paths = (await readIn(page)).controls.map((c) => c.path);
  await page.evaluate(collapseExpression(paths, "https://page.test/other"));
  assert.equal(await page.getAttribute("#filters", "aria-expanded"), "true");
});
