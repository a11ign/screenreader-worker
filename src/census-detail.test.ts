/**
 * `graphicUnnamed` WAS A COUNT WITH NO IDENTITY, and an investigation stopped on it.
 *
 * `rules-real-pages` refused a verdict run with one new 1.1.1 finding — `graphicUnnamed=2` on
 * cqc.org.uk — and its own output says *"Read the evidence for each before doing anything else."* There
 * was no evidence to read. The capture recorded the NUMBER and nothing about the two nodes, so neither
 * the capture nor the live page could separate the rule's three causes: the tool is wrong, the page
 * changed, or the finding is right.
 *
 * The live page cannot answer it even in principle — these are sites their publishers keep editing, so
 * the page today is not the page captured. That is the rule's own second cause, and it makes the capture
 * the only admissible witness.
 *
 * **`ancestorName` is the field that decides the question this finding raises.** 1.1.1's Controls/Input
 * exception: *"If non-text content is a control or accepts user input, then it has a name that describes
 * its purpose."* An image inside a NAMED control conforms through that control's name, so counting it is
 * a false positive — and an exposed unnamed image in NO control is a real finding. Those need opposite
 * responses and the count could not tell them apart.
 *
 * Tested against a synthetic CDP tree because the real one needs a browser: the shape is what matters,
 * and `browser-session.ts` cannot be imported into a test that runs anywhere (it drives a live page).
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

// A NAMESPACE import, so a missing export reads `undefined` in the test that needs it instead of failing the whole
// file at link time -- which is what lets the #1507 tests below be run, one red each, against the code before them.
import * as session from "./browser-session.ts";

const SOURCE = readFileSync(resolve(import.meta.dirname, "browser-session.ts"), "utf8");

/**
 * The three source pieces every reconstruction below needs: the role set, the per-ancestor folder, and the
 * walk itself. ONE extraction rather than a copy per test-harness function -- `nearestNamedAncestor` and
 * `recordUnnamedGraphic` both need all three in scope, and a second hand-written copy of these regexes is
 * exactly the "fact stated twice" shape this repo keeps paying for.
 */
function ancestorSource(): { roles: string; noteAncestor: string; nearestNamedAncestor: string } {
  const roles = /const CONTROL_ROLES = new Set\(\[([\s\S]*?)\]\);/.exec(SOURCE)?.[1];
  const noteAncestor = functionSource("noteAncestor");
  const nearestNamedAncestor = functionSource("nearestNamedAncestor");
  assert.ok(roles && noteAncestor && nearestNamedAncestor,
    "CONTROL_ROLES, noteAncestor or nearestNamedAncestor is gone from browser-session.ts — this test "
    + "examines nothing");
  return { roles, noteAncestor, nearestNamedAncestor };
}

/**
 * A whole function declaration, types stripped, so `new Function` can run it. The source is TypeScript now, and the page-side code
 * has to be plain JavaScript once it is inside `page.evaluate`; `transpileModule` removes the annotations and nothing else.
 */
function functionSource(name: string): string | undefined {
  const declaration = new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(SOURCE)?.[0];
  return declaration && ts.transpileModule(declaration, { compilerOptions: { target: ts.ScriptTarget.ESNext } }).outputText;
}

/**
 * The census runs inside `page.evaluate`, so the test rebuilds it from the source's own functions.
 *
 * `noteAncestor` is extracted alongside it, not inlined, because `nearestNamedAncestor`'s source calls it BY NAME -- see
 * `nearestNamedAncestor`'s own comment on why the per-ancestor decision was split out (the complexity gate, not a second concept).
 * `CONTROL_ROLES` is needed one level further in: `noteAncestor` is what actually reads it.
 */
function nearestNamedAncestor(node: unknown, byId: Map<string, unknown>): Record<string, unknown> {
  const src = ancestorSource();
  return new Function("node", "byId", `
    const CONTROL_ROLES = new Set([${src.roles}]);
    ${src.noteAncestor}
    ${src.nearestNamedAncestor}
    return nearestNamedAncestor(node, byId);
  `)(node, byId) as Record<string, unknown>;
}

const node = (id: string, role: string, name: string, parentId?: string) =>
  ({ nodeId: id, parentId, role: { value: role }, name: { value: name } });

test("an unnamed image inside a NAMED control reports that control", () => {
  // The Controls/Input exception, made readable. Before this the capture said "2" and the only way to ask
  // which two was to load a page that had moved on.
  const link = node("1", "link", "The Care Quality Commission");
  const img = node("2", "image", "", "1");
  const result = nearestNamedAncestor(img, new Map([["1", link]]));
  assert.equal(result.ancestorName, "The Care Quality Commission");
  assert.equal(result.ancestorRole, "link");
  assert.equal(result.role, "image");
});

test("an unnamed image in NO control says so, rather than saying nothing", () => {
  // The opposite verdict, and it must be distinguishable: an exposed unnamed image outside any control is
  // a REAL 1.1.1 finding — if decorative it should carry `aria-hidden`. `null` is the answer, never an
  // absent field, because absent and "no named ancestor" would read the same.
  const result = nearestNamedAncestor(node("2", "image", ""), new Map());
  assert.equal(result.ancestorName, null);
  assert.equal(result.ancestorRole, null);
  assert.equal(result.role, "image");
});

test("it walks PAST unnamed ancestors to the first named one", () => {
  // A real tree wraps an icon in spans and generic groups before reaching the button. Stopping at the
  // first ancestor would report `null` for the case the exception is about.
  const button = node("1", "button", "Search");
  const wrapper = node("2", "generic", "", "1");
  const img = node("3", "image", "", "2");
  const result = nearestNamedAncestor(img, new Map<string, unknown>([["1", button], ["2", wrapper]]));
  assert.equal(result.ancestorName, "Search");
  assert.equal(result.ancestorRole, "button");
});

test("a parent CYCLE terminates instead of hanging the capture", () => {
  // This runs inside a page evaluation with no timeout of its own, so `while (current)` on a malformed
  // tree would hang a capture rather than fail one — the 3.5-hour stall's shape, in a different place.
  const a = node("1", "generic", "", "2");
  const b = node("2", "generic", "", "1");
  const img = node("3", "image", "", "1");
  const result = nearestNamedAncestor(img, new Map<string, unknown>([["1", a], ["2", b]]));
  assert.equal(result.ancestorName, null);
});

test("the census carries the detail, bounded", () => {
  // A diagnostic on a page with hundreds of unnamed images must not become the cost of the capture.
  assert.match(SOURCE, /graphicUnnamedDetail/, "the census no longer records the detail");
  assert.match(SOURCE, /graphicUnnamedDetail\.length < \d+/,
    "the detail list is unbounded — an unbounded list of strings on every capture is how a diagnostic "
    + "becomes a cost");
});

/**
 * 1.1.1's CONTROLS/INPUT exception, enforced rather than documented.
 *
 * > "If non-text content is a control or accepts user input, then it has a NAME that describes its
 * > purpose."
 *
 * An image inside a NAMED control satisfies 1.1.1 through that control's name — `name` is defined as
 * "text by which software can identify a component within web content to the user", which the image need
 * not carry itself. Counting it is a false positive, and it WAS one twice: `rules-real-pages` refused two
 * verdict runs on `1.1.1 cqc.org.uk`, and the capture's own detail showed both nameless images inside a
 * link named "The Care Quality Commission" — the site logo, marked up exactly as it should be.
 */
function recordUnnamedGraphic(census: Record<string, unknown>, node: unknown, byId: Map<string, unknown>) {
  const recorder = functionSource("recordUnnamedGraphic");
  assert.ok(recorder, "recordUnnamedGraphic is gone — this test examines nothing");
  const src = ancestorSource();
  new Function("census", "node", "byId", `
    const CONTROL_ROLES = new Set([${src.roles}]);
    ${src.noteAncestor}
    ${src.nearestNamedAncestor}
    ${recorder}
    recordUnnamedGraphic(census, node, byId);
  `)(census, node, byId);
}

test("the extraction found every piece it depends on, or this whole file proves nothing", () => {
  // Every test below asks `nearestNamedAncestor`/`recordUnnamedGraphic` a QUESTION and asserts an ANSWER --
  // and a regex that stops matching after a rename would make the helper THROW, not answer wrongly, so no
  // single behavioural test above catches a silent extraction failure in general. This is the dedicated,
  // always-run check: derive the subject from source text, the way CLAUDE.md says a test must not derive
  // its EXPECTATIONS from source text -- and prove the derivation itself still finds something, the way a
  // scrape that quietly matched nothing once let an assertion "pass" over an empty set.
  const src = ancestorSource();
  assert.ok(src.roles.length > 0, "CONTROL_ROLES extracted but empty");
  assert.ok(src.noteAncestor.length > 0, "noteAncestor extracted but empty");
  assert.ok(src.nearestNamedAncestor.length > 0, "nearestNamedAncestor extracted but empty");
  assert.ok(functionSource("recordUnnamedGraphic"),
    "recordUnnamedGraphic is gone or its signature changed — every test using it below examines nothing");
});

const fresh = () => ({
  graphicUnnamed: 0, graphicUnnamedDetail: [] as unknown[],
  graphicExempted: 0, graphicExemptedDetail: [] as unknown[],
});

test("an image inside a NAMED CONTROL is not counted — the Controls/Input exception", () => {
  const census = fresh();
  const link = node("1", "link", "The Care Quality Commission");
  recordUnnamedGraphic(census, node("2", "image", "", "1"), new Map([["1", link]]));
  assert.equal(census.graphicUnnamed, 0,
    "an image inside a named link conforms through that link's name; counting it accused cqc.org.uk twice");
  assert.deepEqual(census.graphicUnnamedDetail, [], "and it is not listed as a finding either");
  // THE EXEMPTED POPULATION, MADE VISIBLE — this is the one case this file could never see before: an
  // image that IS correctly exempted used to leave no record at all.
  assert.equal(census.graphicExempted, 1);
  assert.deepEqual(census.graphicExemptedDetail,
    [{ role: "image", ancestorName: "The Care Quality Commission", ancestorRole: "link",
      controlRole: "link", controlName: "The Care Quality Commission", backendDOMNodeId: null, element: null }]);
});

test("an image inside a named NON-control is still counted", () => {
  // NOT a blanket ancestor test. The exception says "is a CONTROL or accepts user input" — a named
  // `region` or `figure` wrapping a nameless image leaves the image unidentifiable, which IS the finding.
  const census = fresh();
  const region = node("1", "region", "Latest news");
  recordUnnamedGraphic(census, node("2", "image", "", "1"), new Map([["1", region]]));
  assert.equal(census.graphicUnnamed, 1,
    "a named region does not discharge 1.1.1 — only a control's name does");
  assert.equal(census.graphicExempted, 0);
});

test("an image in NO control is still counted, with its detail", () => {
  const census = fresh();
  recordUnnamedGraphic(census, node("2", "image", ""), new Map());
  assert.equal(census.graphicUnnamed, 1);
  assert.deepEqual(census.graphicUnnamedDetail,
    [{ role: "image", ancestorName: null, ancestorRole: null, controlRole: null, controlName: null,
      backendDOMNodeId: null, element: null }]);
});

test("A NAMED NON-CONTROL WRAPPER MUST NOT STOP THE SEARCH FOR A CONTROL FURTHER OUT", () => {
  // THE DEFECT `docs/backlog.md` NAMED, reproduced directly: a real tree wraps an icon in a `<div
  // aria-label="...">` unrelated to the image (a component library adds one routinely) before reaching a
  // genuinely named control. The OLD walk stopped at the wrapper -- the first NAMED ancestor -- and failed
  // the control-role test against a node that was never the control the exception asks about, so a
  // CONFORMING image (a named control sits one level further out) was counted as a 1.1.1 finding.
  const census = fresh();
  const button = node("1", "button", "Search");
  const wrapper = node("2", "generic", "Photo credit: Jane Doe", "1");
  const img = node("3", "image", "", "2");
  recordUnnamedGraphic(census, img, new Map<string, unknown>([["1", button], ["2", wrapper]]));
  assert.equal(census.graphicUnnamed, 0,
    "the image is content of the named button one level further out; the wrapper's own unrelated name "
    + "must not end the search before the walk reaches it");
  assert.equal(census.graphicExempted, 1);
  assert.deepEqual(census.graphicExemptedDetail,
    // `ancestorName`/`ancestorRole` still report the NEAREST named ancestor (the wrapper) for the general
    // diagnostic; `controlRole`/`controlName` report the control the exemption actually turned on. Both
    // survive in the record, because a human reading this later benefits from seeing both facts, not just
    // the one that decided the verdict.
    [{ role: "image", ancestorName: "Photo credit: Jane Doe", ancestorRole: "generic",
      controlRole: "button", controlName: "Search", backendDOMNodeId: null, element: null }]);
});

test("a control ancestor that is itself UNNAMED does not exempt, and does not stop the search either", () => {
  // The mirror case: the nearest control has no name of its own. This must not exempt (an unnamed
  // control's role cannot discharge the requirement for a control that ISN'T named), and it correctly
  // does not chase a MORE distant control either -- see `nearestNamedAncestor`'s own comment on why an
  // image belongs to the control it is nearest to, not to a farther, unrelated one.
  const census = fresh();
  const unnamedButton = node("1", "button", "");
  const img = node("2", "image", "", "1");
  recordUnnamedGraphic(census, img, new Map<string, unknown>([["1", unnamedButton]]));
  assert.equal(census.graphicUnnamed, 1, "an unnamed control's role cannot discharge the requirement");
  assert.equal(census.graphicExempted, 0);
});

test("a node with no id cannot ADOPT an image that has no parent", () => {
  // `String(undefined)` is the string "undefined", so a map keyed without a guard puts every id-less node
  // under one key and an image with no `parentId` then "finds" whichever landed there last. That made a
  // nameless image the child of a named link in the census fixture, fired the Controls/Input exception,
  // and took the count to zero — a false NEGATIVE introduced by the fix for a false positive.
  //
  // Absent read as a value, which is this repo's oldest defect, committed while enforcing an exception
  // whose whole point is telling two absences apart.
  const orphan = { nodeId: undefined, role: { value: "image" }, name: { value: "" } };
  const namedLink = { nodeId: undefined, role: { value: "link" }, name: { value: "Home" } };
  const census = fresh();
  // Built the way the census builds it, so the guard is exercised rather than described.
  const byId = new Map<string, unknown>(
    [orphan, namedLink].filter((n) => n.nodeId != null).map((n) => [String(n.nodeId), n]));
  recordUnnamedGraphic(census, orphan, byId);
  assert.equal(census.graphicUnnamed, 1,
    "an image with no parent must stay a finding — it was not adopted by the id-less link");
});

/**
 * #1507: A 1.1.1 CENSUS REFERRAL NAMES THE NODE IT CAME FROM.
 *
 * `graphicUnnamedDetail` said where an unnamed graphic sits (its nearest named ancestor and control) and not which
 * element it is, so tfl's census referral (#1043) could not be tied to anything on the page. Each entry now carries the
 * AX node's `backendDOMNodeId` and, once `describeUnnamedGraphics` has asked Chromium's DOM domain, an `element` in
 * the DOM census's own form ("img logo.png .brand", pinned for the page side by `dom-census-expression.test.ts`).
 */
type Detail = Record<string, unknown>;
/** `backendDOMNodeId`s. Any distinct positive ids will do: Chromium assigns them, and the census only carries them. */
const LOGO = 7, CAPTIONED = 8, ICON = 9;
const axImage = (nodeId: string, name: string, backendDOMNodeId?: number) =>
  ({ nodeId, role: { value: "image" }, name: { value: name }, ignored: false, backendDOMNodeId });

function censusOf(nodes: unknown[]): { graphic: number; graphicUnnamedDetail: Detail[] } {
  assert.equal(typeof session.censusFromAXTree, "function", "censusFromAXTree is gone -- this test examines nothing");
  return session.censusFromAXTree(nodes as never) as unknown as { graphic: number; graphicUnnamedDetail: Detail[] };
}

async function describe(census: { graphicUnnamedDetail: Detail[] }, call: (method: string, params: Detail) => unknown) {
  const run = (session as Record<string, unknown>).describeUnnamedGraphics;
  assert.equal(typeof run, "function", "describeUnnamedGraphics does not exist");
  await (run as (c: unknown, f: unknown) => Promise<void>)(census, call);
}

test("#1507: an unnamed graphic's entry carries its DOM identity, and a NAMED graphic carries no entry", () => {
  const census = censusOf([axImage("1", "", LOGO), axImage("2", "Transport for London", CAPTIONED)]);
  assert.equal(census.graphic, 2, "the positive control: both graphics were counted, so the named one was seen");
  assert.deepEqual(census.graphicUnnamedDetail, [{ role: "image", ancestorName: null, ancestorRole: null,
    controlRole: null, controlName: null, backendDOMNodeId: LOGO, element: null }]);
});

test("#1507: a GENERATED-CONTENT node records backendDOMNodeId null -- present, never an absent field", () => {
  // The census itself never counts one (`classifyAXNode`), so the recorder is asked directly: were it ever handed
  // one, the entry must say "no DOM node", which an absent field cannot say.
  const census = fresh();
  const generated = { nodeId: "-1000000035", role: { value: "image" }, name: { value: "" }, ignored: false };
  recordUnnamedGraphic(census, generated, new Map());
  const [entry] = census.graphicUnnamedDetail as Detail[];
  assert.ok(entry && "backendDOMNodeId" in entry, "the identity field is written");
  assert.equal(entry.backendDOMNodeId, null);
  assert.equal(entry.element, null);
  // And through the census: a generated node beside a real one leaves exactly the real one's entry.
  assert.deepEqual(censusOf([{ ...generated, backendDOMNodeId: undefined }, axImage("3", "", ICON)])
    .graphicUnnamedDetail.map((e) => e.backendDOMNodeId), [ICON]);
});

test("#1507: each identified entry is described from its DOM node, in the DOM census's own form", async () => {
  const census = censusOf([axImage("1", "", LOGO), axImage("2", "", ICON)]);
  const nodes: Record<number, Detail> = {
    [LOGO]: { nodeName: "IMG", localName: "img", attributes: ["src", "/assets/logo.png?v=2", "class", "brand wide"] },
    [ICON]: { nodeName: "svg", localName: "svg", attributes: ["class", "icon icon--search", "focusable", "false"] },
  };
  const asked: unknown[] = [];
  await describe(census, async (method, params) => {
    asked.push([method, params]);
    return { node: nodes[params.backendNodeId as number] };
  });
  assert.deepEqual(asked, [["DOM.describeNode", { backendNodeId: LOGO }], ["DOM.describeNode", { backendNodeId: ICON }]]);
  assert.deepEqual(census.graphicUnnamedDetail.map((e) => e.element), ["img logo.png .brand", "svg .icon"],
    "the same strings dom-census-expression.test.ts pins for the page's own list");
});

test("#1507: a node that cannot be described leaves element null, and the others are still described", async () => {
  const census = { graphicUnnamedDetail: [
    { role: "image", backendDOMNodeId: LOGO, element: null },
    { role: "image", backendDOMNodeId: null, element: null },
    { role: "image", backendDOMNodeId: CAPTIONED, element: null },
  ] as Detail[] };
  const asked: unknown[] = [];
  await describe(census, async (_method, params) => {
    asked.push(params.backendNodeId);
    if (params.backendNodeId === LOGO) throw new Error("CDP error: No node with given id found");
    return { node: { nodeName: "IMG", localName: "img", attributes: ["src", "a.png"] } };
  });
  assert.deepEqual(asked, [LOGO, CAPTIONED], "a node with no DOM id is never asked about");
  assert.deepEqual(census.graphicUnnamedDetail.map((e) => e.element), [null, null, "img a.png"]);
  assert.match(String(census.graphicUnnamedDetail[0].elementError), /No node with given id/,
    "the refusal is recorded, not swallowed");
});

test("#1507: the live census asks for the descriptions, and the page describes with the worker's own function", () => {
  // Neither is reachable without a browser: `structuralCensus` opens a DevTools socket, and the DOM census is a string
  // the page evaluates. So both are pinned where they live -- and the page side's OUTPUT is pinned, behaviourally,
  // by `dom-census-expression.test.ts`.
  const body = /export async function structuralCensus\(\) \{([\s\S]*?)\n\}/.exec(SOURCE)?.[1];
  assert.ok(body, "structuralCensus is gone -- this test examines nothing");
  assert.match(body, /await describeUnnamedGraphics\(census, cdpCaller\(socket\)\)/);
  const describeElement = (session as Record<string, unknown>).describeElement;
  assert.equal(typeof describeElement, "function", "describeElement does not exist");
  assert.ok(session.DOM_CENSUS_EXPRESSION.includes(String(describeElement)),
    "DOM_CENSUS_EXPRESSION no longer embeds describeElement's own source");
});
