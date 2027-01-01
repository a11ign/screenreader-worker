/**
 * The DOM census runs INSIDE the page, so nothing else can check it.
 *
 * `domCensus()` sends a string to `Runtime.evaluate`. That string is never parsed by tsc, never seen by
 * ESLint, and never imported — so a typo in it fails at runtime, on a worker, mid-capture, as a `null`
 * census that reads exactly like a page which exposes nothing. This repo has a rule for precisely that
 * class: for `.mjs`, `node -e "import(...)"` is the only real check. Page-side JS is one level worse
 * again, and this is its equivalent — extract the expression and run it against a synthetic DOM.
 *
 * ## What it is asserting
 *
 * `graphicUnnamed` was a COUNT. Settling whether cqc.org.uk's two unnamed graphics were real meant
 * fetching the page by hand and counting `<svg>` elements without a `<title>` — and this repo's own rule
 * is that a count is where an investigation stops rather than starts.
 *
 * The identification is DOM-side because an unnamed node has, by definition, no name to identify it by.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { DOM_CENSUS_EXPRESSION } from "./browser-session.ts";

/**
 * The expression as the page receives it: IMPORTED, so the template literal is evaluated by module load with
 * every escape applied -- never read from source with some escapes undone by hand (#969).
 *
 * This used to reconstruct the string itself, undoing escaped backticks and escaped dollar signs and nothing
 * else. The page applies every escape, so a slash-escaped regex passed here and threw on the page: a second
 * copy of template-literal semantics, one escape short. By NAME still, for the reason the old reader gave --
 * this module also holds `mediaCensus`'s expression, and a pattern for "the const named EXPRESSION" once
 * pointed this test at the wrong program.
 */
function pageExpression(): string {
  assert.equal(typeof DOM_CENSUS_EXPRESSION, "string", "the census expression must be importable BY NAME");
  return DOM_CENSUS_EXPRESSION;
}

type El = Record<string, unknown>;

/** A native modal dialog whose `contains` answers true for the given elements only (A11-801). */
function modalHolding(inside: El[]): El {
  return { ...element("dialog", { modal: "true", id: "consent" }), contains: (el: El) => inside.includes(el) };
}

/**
 * @param opts `rendered: false` makes `checkVisibility()` say no — a closed mega-menu, markup the page
 *   HAS that Tab cannot reach. `inert: true` puts the element inside an `[inert]` subtree, which renders
 *   normally and takes no focus: the modal-dialog pattern, and the one `checkVisibility` cannot answer.
 */
function element(
  tag: string, attrs: Record<string, string>, titleText?: string,
  opts: { rendered?: boolean; inert?: boolean } = {},
): El {
  return {
    tagName: tag.toUpperCase(),
    getAttribute: (k: string) => attrs[k] ?? null,
    closest: (selector: string) => (opts.inert && selector === "[inert]" ? {} : null),
    hasAttribute: (k: string) => k in attrs,
    checkVisibility: () => opts.rendered !== false,
    querySelector: () => (titleText ? { textContent: titleText } : null),
    // `<dialog>` opened with `showModal()` matches `:modal`; one opened with the `open` attribute does
    // not, and does not seal quick navigation either. The harness has to be able to express both or the
    // expression's deliberate exclusion of the second is untested.
    matches: (selector: string) => selector === ":modal" && attrs.modal === "true",
  };
}

/** An element from a browser too old to have `checkVisibility` — the expression must still count it. */
function elementWithoutVisibilityApi(tag: string, attrs: Record<string, string>): El {
  const el = element(tag, attrs);
  delete el.checkVisibility;
  return el;
}

/**
 * @param graphics what an `img, svg…` selector returns
 * @param tabbable what the `a[href], button…` selector returns — the tab-stop census
 *
 * Two selectors, because the expression asks two questions of the page and a harness serving only one
 * lets the other return `[]` and assert nothing. That is how `tabbable` could have been added, tested,
 * and never once executed.
 */
function runAgainst(
  graphics: El[], tabbable: El[] = [],
  lang: { documentLang?: string; parts?: El[] } = {},
  // THE DIALOG SELECTORS, served explicitly for the reason the comment above gives: an unserved selector
  // returns `[]`, `openDialog` comes back `null`, and every assertion about it would pass having run
  // nothing. `aria` is what the `[role='dialog'][aria-modal='true']` query returns; `native` is what a
  // bare `dialog` query returns, which the expression then filters by `:modal` itself.
  dialogs: { aria?: El[]; native?: El[] } = {},
): Record<string, unknown> {
  return censusOf({ graphics, tabbable, lang, dialogs });
}

/**
 * #1549: every route the harness serves, as ONE object, so a new selector is not a fifth positional parameter.
 * `runAgainst` above keeps its shape for the tests that already call it.
 */
function censusOf({ graphics = [], tabbable = [], lang = {}, dialogs = {}, headings = [] }: {
  graphics?: El[]; tabbable?: El[]; lang?: { documentLang?: string; parts?: El[] };
  dialogs?: { aria?: El[]; native?: El[] }; headings?: El[];
}): Record<string, unknown> {
  // `documentElement` is a real object here, not a stub returning nothing, because the census compares
  // AGAINST it: a `[lang]` on <html> is the document's language, not a part's, and a harness where the
  // comparison can never be true would let that filter be wrong and assert nothing.
  const documentElement = {
    getAttribute: () => lang.documentLang ?? null,
    closest: () => null,
  } as unknown as El;
  const document = {
    documentElement,
    querySelectorAll: (selector: string) => {
      if (selector.startsWith("img")) return graphics;
      if (selector.startsWith("h1")) return headings;
      if (selector.startsWith("a[href]")) return tabbable;
      if (selector === "[lang]") return lang.parts ?? [];
      if (selector.startsWith("[role='dialog']")) return dialogs.aria ?? [];
      if (selector === "dialog") return dialogs.native ?? [];
      return [];
    },
  };
  return new Function("document", `return ${pageExpression()}`)(document);
}

test("an image with no accessible name is NAMED in the census, not merely counted", () => {
  const out = runAgainst([
    element("img", { src: "/assets/logo.png?v=2", class: "brand wide" }),
    element("img", { src: "/assets/hero.png", alt: "A hero image" }),
  ]);
  assert.equal(out.unnamedGraphicCount, 1);
  assert.deepEqual(out.unnamedGraphics, ["img logo.png .brand"],
    "the identifier must be enough to find the element on the page — the filename and first class");
});

test("an svg named only by a child <title> is NOT reported", () => {
  // The exact shape that settled cqc.org.uk: 18 svgs, 17 exposed, only 14 carrying a <title>.
  const out = runAgainst([
    element("svg", { class: "icon icon--hospital" }),
    element("svg", { class: "icon icon--search" }, "Search"),
  ]);
  assert.equal(out.unnamedGraphicCount, 1);
  assert.deepEqual(out.unnamedGraphics, ["svg .icon"]);
});

test("a decorative alt=\"\" image is not a graphic at all", () => {
  // Chromium marks it ignored and the AX census does not count it, so counting it here would invent a
  // disagreement on a correct page — the false-accusation shape the census guards already exist for.
  const out = runAgainst([element("img", { alt: "" }), element("img", { alt: "Real" })]);
  assert.equal(out.graphic, 1);
  assert.equal(out.unnamedGraphicCount, 0);
});

test("aria-label and title count as names, without resolving aria-labelledby", () => {
  // Presence, not resolution. Following the reference is the accessibility tree's job and Chromium has
  // already done it; this list exists to point a human at an element, not to second-guess the tree.
  const out = runAgainst([
    element("img", { src: "a.png", "aria-label": "Labelled" }),
    element("img", { src: "b.png", title: "Titled" }),
    element("img", { src: "c.png", "aria-labelledby": "some-id" }),
    element("img", { src: "d.png" }),
  ]);
  assert.equal(out.unnamedGraphicCount, 1);
  assert.deepEqual(out.unnamedGraphics, ["img d.png"]);
});

test("the list is CAPPED and the count is not", () => {
  // A truncated list that reads as complete is the defect one layer along, so the full count travels
  // beside the sample rather than being inferred from its length.
  const many = Array.from({ length: 9 }, (_, i) => element("img", { src: `x${i}.png` }));
  const out = runAgainst(many);
  assert.equal((out.unnamedGraphics as string[]).length, 5);
  assert.equal(out.unnamedGraphicCount, 9,
    "the count must survive the cap, or a page with 200 unnamed images reports 5");
});

test("tabbable counts what TAB can reach, which is why it is asked of the DOM and not the sweep", () => {
  // THE CASE THIS COUNT EXISTS FOR. `vague-link-inert` is an anchor with `tabindex="-1"` — a real corpus
  // defect, walked by NVDA's link quick-nav and therefore present in `structure.links`, and NOT a tab
  // stop. Counting swept links as the denominator for "did focus reach everything" would fire 2.1.2 on
  // every page carrying one. The DOM knows the difference and the sweep cannot.
  const out = runAgainst([], [
    element("a", { href: "/news" }),
    element("a", { href: "#detail-note", tabindex: "-1" }),
    element("input", { name: "q" }),
  ]);
  assert.equal(out.tabbable, 2, "the inert anchor is announced but is not a tab stop");
});

test("a hidden control is not a tab stop", () => {
  // Reporting a control the browser skips as one focus failed to reach is this project's oldest defect:
  // a limit of the page read as a finding about it.
  const out = runAgainst([], [
    element("a", { href: "/news" }),
    element("button", { hidden: "" }),
  ]);
  assert.equal(out.tabbable, 1);
});

test("a page with no tab stops reports 0, which is a reading and not a silence", () => {
  // 0 and absent must stay distinguishable: a capture predating this field reports `undefined`, which the
  // rule reads as "cannot say". A page that genuinely has no controls reports 0.
  assert.equal(runAgainst([], []).tabbable, 0);
});

test("a control in a CLOSED mega-menu is not a tab stop, so it is not in the denominator", () => {
  // The false positive this filter exists to prevent. Without it a conformant page whose nav is collapsed
  // reports a tab ring far smaller than its markup, and 2.1.2 reads that as focus never escaping — a
  // limit of the measurement reported as a finding about the page, this project's oldest defect.
  const census = runAgainst([], [
    element("a", { href: "/orders" }),
    element("a", { href: "/hidden-1" }, undefined, { rendered: false }),
    element("a", { href: "/hidden-2" }, undefined, { rendered: false }),
  ]);
  assert.equal(census.tabbable, 1);
});

test("a control sealed behind an [inert] dialog is not a tab stop", () => {
  // `checkVisibility` returns TRUE for an inert subtree — it renders, it just takes no focus. So this is
  // a separate check, and it is the modal pattern exactly: a 2.1.2 denominator that ignored `inert` would
  // count the very background a conformant dialog seals off, and then blame the dialog for sealing it.
  const census = runAgainst([], [
    element("button", {}, undefined, { inert: true }),
    element("input", {}, undefined, { inert: true }),
    element("button", {}),
  ]);
  assert.equal(census.tabbable, 1);
});

test("a browser without checkVisibility still counts its controls, rather than reporting none", () => {
  // The guard is `typeof !== "function"`, so an older engine degrades to the previous behaviour. Treating
  // a missing API as "nothing is visible" would make `tabbable` zero and silently retire the rule reading
  // it — the difference between "cannot say" and "none", which the whole census exists to preserve.
  const census = runAgainst([], [
    elementWithoutVisibilityApi("a", { href: "/a" }),
    elementWithoutVisibilityApi("button", {}),
  ]);
  assert.equal(census.tabbable, 2);
});


// --- 3.1.2 Language of Parts. Added 2026-09-03, and the existing harness refused the change until the
// --- stub could actually answer the questions the census now asks.

/**
 * An element carrying a `lang`, with the `closest` the census filters on.
 *
 * `closest` is not optional decoration: `all()` filters through `visible`, which is
 * `!el.closest("[aria-hidden='true']")`. The first version of this stub had only `getAttribute` and every
 * lang test threw inside the expression — the harness refusing an element that could not answer what the
 * census asks, which is the same reason the file's own comment gives for serving two selectors.
 */
const langEl = (value: string | null): El => ({
  getAttribute: (name: string) => (name === "lang" ? value : null),
  closest: () => null,
}) as unknown as El;

test("the DOCUMENT language and the PARTS are separate answers", () => {
  // 3.1.1 asks whether the document declares a language at all; 3.1.2 asks whether passages that DIFFER
  // from it say so. The second is only answerable against the first, so they are never one field.
  const out = runAgainst([], [], { documentLang: "en", parts: [langEl("fr"), langEl("de")] });
  assert.equal(out.documentLang, "en");
  assert.deepEqual(out.partLangs, ["fr", "de"]);
});

test("the <html> element is not counted as a PART of itself", () => {
  // A page declaring `<html lang="en">` and nothing else has ZERO language parts. Counting the document
  // element among them would make every correctly-declared page look like it marks a passage.
  const out = runAgainst([], [], { documentLang: "en", parts: [] });
  assert.deepEqual(out.partLangs, []);
  assert.equal(out.partLangCount, 0);
});

test("part languages are DEDUPLICATED, and normalised for comparison", () => {
  // A page marking forty quotations in French is one fact. And `FR` and `fr` are the same language: BCP-47
  // is case-insensitive, and a comparison that treats them as different would report a change that a
  // screen reader does not make.
  const out = runAgainst([], [], { documentLang: "EN", parts: [langEl("fr"), langEl("FR"), langEl(" fr ")] });
  assert.deepEqual(out.partLangs, ["fr"]);
  assert.equal(out.documentLang, "en");
  // The COUNT is not deduplicated — three elements carry a lang, and that is a different question from
  // how many languages appear. Same split as `unnamedGraphics` beside `unnamedGraphicCount`.
  assert.equal(out.partLangCount, 3);
});

test("a page with no lang anywhere says so, rather than throwing", () => {
  const out = runAgainst([], [], {});
  assert.equal(out.documentLang, "");
  assert.deepEqual(out.partLangs, []);
});

/**
 * WHAT THE QUICK-NAVIGATION CURSOR IS SEALED INSIDE — #897.
 *
 * A screen reader's quick navigation is confined to an open modal, so `exhausted` inside one is true
 * about the dialog and not about the page. On `runs/781-r1-hubspot.json/capture-1` the `landmark` sweep's
 * last stop was `"Hub Bot, dialog"` and the three sweeps after it found 12 chat-widget controls, 2
 * avatars and 1 link against a census of 79 — each `exhausted`, each correct about where it was, and
 * nothing on the record saying which.
 *
 * The capture that produced the finding predates this field, so these are the only tests that can
 * exercise it until a capture is taken after the deploy. That is the honest division: the fixture below
 * proves the defect happened, this proves the field detects it.
 */
test("an open ARIA modal is named, so a sealed sweep is distinguishable from a one-link page", () => {
  const out = runAgainst([], [], {}, {
    aria: [element("div", { role: "dialog", "aria-modal": "true", "aria-label": "Hub Bot" })],
  });
  assert.equal(out.openDialog, "Hub Bot",
    "the dialog's NAME, not a count — a reader has to go and look at it, and `1` does not say where");
});

test("no modal is `null`, which is a different answer from nobody asking", () => {
  assert.equal(runAgainst([], []).openDialog, null,
    "a page read with no modal open must say so; `undefined` is reserved for a census that failed");
});

test("a NON-modal dialog does not seal quick navigation and must not be reported", () => {
  // The false-accusation direction. A `role=dialog` without `aria-modal` leaves the rest of the page
  // reachable, so marking its sweeps as confined would condemn captures that examined the page fine.
  const out = runAgainst([], [], {}, {
    aria: [],
    native: [element("dialog", { open: "", id: "cookie-banner" })],
  });
  assert.equal(out.openDialog, null,
    "`<dialog open>` is not `showModal()`: only the second matches `:modal` and only the second is "
    + "inert-backed");
});

test("a native dialog opened with showModal() IS reported", () => {
  const out = runAgainst([], [], {}, {
    native: [element("dialog", { modal: "true", id: "consent" })],
  });
  assert.equal(out.openDialog, "consent");
});

test("a modal that is not rendered is not open", () => {
  const out = runAgainst([], [], {}, {
    aria: [element("div", { role: "dialog", "aria-modal": "true", "aria-label": "Hidden" },
      undefined, { rendered: false })],
  });
  assert.equal(out.openDialog, null,
    "`aria-modal` left on a hidden node is markup the page HAS, not a dialog that is open");
});

test("a native `:modal` dialog that renders nothing is not open either", () => {
  // worker-judge's review note on #922: `checkVisibility` was explicit on the ARIA branch and implied on
  // the native one. `:modal` normally implies rendered — a top-layer dialog — but `showModal()` followed
  // by `display: none` stays `:modal` and shows nothing, and an asymmetry between the two branches is a
  // difference the next reader has to reason about.
  const out = runAgainst([], [], {}, {
    native: [element("dialog", { modal: "true", id: "hidden-modal" }, undefined, { rendered: false })],
  });
  assert.equal(out.openDialog, null);
});

test("alertdialog counts too, and an unnamed modal falls back to something findable", () => {
  const out = runAgainst([], [], {}, {
    aria: [element("div", { role: "alertdialog", "aria-modal": "true", id: "session-expiry" })],
  });
  assert.equal(out.openDialog, "session-expiry");
});

test("#1549: a heading the page does not render is left out of the count, and the hidden count says how many", () => {
  // metoffice's warnings page: an h1 styled `display: none` below 1280px, and h2s inside closed menu panels. Both answer
  // `checkVisibility()` with false, which is how this harness models "not rendered".
  const census = censusOf({ headings: [
    element("h1", {}),
    element("h1", { class: "display-none-below-1280" }, undefined, { rendered: false }),
    element("h2", { class: "in-closed-menu-panel" }, undefined, { rendered: false }),
  ] });
  assert.equal(census.heading, 1, "only the rendered heading is one a visitor meets");
  assert.equal(census.headingHidden, 2, "the two left out are counted, never silently dropped");
});

test("#1549: a heading sealed inside an [inert] subtree is left out the same way", () => {
  const census = censusOf({ headings: [element("h2", {}), element("h2", {}, undefined, { inert: true })] });
  assert.equal(census.heading, 1);
  assert.equal(census.headingHidden, 1);
});

test("#1549: a browser without checkVisibility still counts its headings, rather than reporting none", () => {
  const census = censusOf({ headings: [elementWithoutVisibilityApi("h2", {}), elementWithoutVisibilityApi("h3", {})] });
  assert.equal(census.heading, 2);
  assert.equal(census.headingHidden, 0);
});

test("A11-801: a native modal reports how many headings and links lie behind it (page 18605's shape)", () => {
  const own = element("h2", {});
  const ownLink = element("a", { href: "/privacy" });
  const behindHeading = element("h1", {});
  const out = censusOf({
    headings: [own, behindHeading], tabbable: [ownLink, element("a", { href: "/a" }), element("a", { href: "/b" })],
    dialogs: { native: [modalHolding([own, ownLink])] },
  });
  assert.deepEqual(out.behindModal, { heading: 1, link: 2, linkCounted: 2 });
  assert.equal(out.heading, 2, "the existing count is unchanged: it still counts the whole document");
  assert.equal(out.link, 3);
});

test("A11-801: an aria-modal dialog that leaves the page live reports nothing behind it", () => {
  const out = censusOf({
    headings: [element("h1", {})], tabbable: [element("a", { href: "/a" })],
    dialogs: { aria: [element("div", { role: "dialog", "aria-modal": "true", id: "cookie" })] },
  });
  assert.equal(out.behindModal, null);
});

test("A11-801: an aria-modal dialog whose script made the rest inert reports the links behind it (page 18605)", () => {
  const own = element("h2", {});
  const ownLink = element("a", { href: "/privacy" });
  const dialog = { ...element("div", { role: "dialog", "aria-modal": "true", id: "cookie" }), contains: (el: El) => el === own || el === ownLink };
  const out = censusOf({
    headings: [own, element("h1", {}, undefined, { inert: true })],
    tabbable: [ownLink, element("a", { href: "/a" }, undefined, { inert: true }), element("a", { href: "/b" }, undefined, { inert: true })],
    dialogs: { aria: [dialog] },
  });
  assert.deepEqual(out.behindModal, { heading: 0, link: 2, linkCounted: 0 });
  assert.equal(out.heading, 1, "inert headings were already left out of the count");
  assert.equal(out.link, 1, "A11-848: inert links are left out too, so only the dialog's own is counted");
});

test("A11-801: a few inert links beside an aria-modal banner do not make the page sealed", () => {
  const out = censusOf({
    tabbable: [element("a", { href: "/menu" }, undefined, { inert: true }), element("a", { href: "/live" })],
    dialogs: { aria: [element("div", { role: "dialog", "aria-modal": "true", id: "cookie" })] },
  });
  assert.equal(out.behindModal, null);
});

test("A11-801: a native modal is counted even when another element claims aria-modal", () => {
  const own = element("a", { href: "/privacy" });
  const out = censusOf({
    tabbable: [own, element("a", { href: "/a" })],
    dialogs: { aria: [element("div", { role: "dialog", "aria-modal": "true", id: "drawer" })], native: [modalHolding([own])] },
  });
  assert.deepEqual(out.behindModal, { heading: 0, link: 1, linkCounted: 1 });
});

test("A11-801: no modal is null", () => {
  assert.equal(censusOf({ headings: [element("h1", {})] }).behindModal, null);
});

test("A11-848: an unrendered link and an inert one are left out of `link` and counted in `linkHidden`; aria-hidden is in neither", () => {
  const ariaHidden = { ...element("a", { href: "/h" }), closest: (s: string) => (s === "[aria-hidden='true']" ? {} : null) };
  const census = censusOf({ tabbable: [
    element("a", { href: "/seen" }),
    element("a", { href: "/menu" }, undefined, { rendered: false }),
    element("a", { href: "/sealed" }, undefined, { inert: true }),
    ariaHidden,
  ] });
  assert.equal(census.link, 1);
  assert.equal(census.linkHidden, 2);
});

test("A11-848: a browser without checkVisibility still counts its links", () => {
  const census = censusOf({ tabbable: [elementWithoutVisibilityApi("a", { href: "/a" })] });
  assert.equal(census.link, 1);
  assert.equal(census.linkHidden, 0);
});

test("A11-848: an unrendered link behind a native modal is not taken off the reachable links", () => {
  const own = element("a", { href: "/privacy" });
  const out = censusOf({
    tabbable: [own, element("a", { href: "/a" }), element("a", { href: "/menu" }, undefined, { rendered: false })],
    dialogs: { native: [modalHolding([own])] },
  });
  assert.deepEqual(out.behindModal, { heading: 0, link: 2, linkCounted: 1 });
  assert.equal(out.link, 2);
});
