/**
 * The Tab walk is of the page AS LOADED (A11-590).
 *
 * The sweep's disclosure probe presses collapsed buttons and nothing closed them again, so the focus walk was of a page
 * no visitor was shown: caselaw.nationalarchives.gov.uk walked with its filter panel open ("Hide filters, button,
 * expanded"), sheffield.ac.uk with its "About" menu open (fleet job fj-20261214T185227Z-1fbced).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDiagnostics, newlyExpanded, restoreOutcome, type ExpandedControl } from "./capture-pure.ts";
import { markPageState, probeFocusOrder, runProbeSequence, type FocusWalkIo, type SequenceIo } from "./capture-probes.ts";
import type { ExpandedRead } from "./browser-session.ts";

const URL_UNDER_TEST = "https://caselaw.nationalarchives.gov.uk/search?query=";

const control = (name: string, over: Partial<ExpandedControl> = {}) =>
  ({ path: `#${name.replaceAll(" ", "-")}`, node: `t:${name}`, name, role: "button", rendered: true, ...over });

const OPEN_AT_LOAD = control("Court or tribunal");
const FILTERS = control("Hide filters");
const ABOUT = control("About");

const read = (controls: ReturnType<typeof control>[], over: Partial<ExpandedRead> = {}): ExpandedRead =>
  ({ documentUrl: URL_UNDER_TEST, controls, targetMatch: "matched", candidates: 1, ...over });

const markOf = (diag: ReturnType<typeof createDiagnostics>, event: string) =>
  diag.entries.find((entry) => entry.event === event) as Record<string, unknown> | undefined;

/** A live session whose `expandedControls` answers are these, in the order they are asked for. */
function session(reads: (ExpandedRead | null)[]) {
  const log: string[] = [];
  const clicked: { paths: string[]; documentUrl: string }[] = [];
  const baselines: unknown[] = [];
  const answers = [...reads];
  const io: SequenceIo = {
    establishBrowseMode: async () => { log.push("browseMode"); },
    markPageState: async (beforeProbe, _diag, expanded) => { baselines.push(expanded); log.push(`state:${beforeProbe}`); return null; },
    restoreFocus: async () => null,
    expandedControls: async () => { assert.ok(answers.length, "read more often than the test allowed for"); return answers.shift() ?? null; },
    collapseControls: async (paths, documentUrl) => { clicked.push({ paths, documentUrl }); log.push("collapse"); },
    settle: async () => { log.push("settle"); },
  };
  return { io, log, clicked, baselines };
}

async function sequence(reads: (ExpandedRead | null)[], probeOrder?: string) {
  const diag = createDiagnostics();
  const live = session(reads);
  const walked: (string[] | null)[] = [];
  await runProbeSequence({
    probeOrder, diag,
    runSweep: async () => { live.log.push("sweep"); },
    runFocus: async (leftOpen) => { walked.push(leftOpen); live.log.push("focus"); },
  }, live.io);
  return { ...live, diag, walked, restore: markOf(diag, "probeRestore") };
}

test("what the sweep opened is clicked closed before the walk, and the mark says so", async () => {
  const { clicked, log, restore, walked } = await sequence([
    read([OPEN_AT_LOAD]), read([OPEN_AT_LOAD, FILTERS]), read([OPEN_AT_LOAD]),
  ]);
  assert.deepEqual(clicked, [{ paths: ["#Hide-filters"], documentUrl: URL_UNDER_TEST }]);
  assert.deepEqual(log.slice(1), ["sweep", "browseMode", "collapse", "settle", "state:focus", "focus"]);
  assert.equal(restore?.beforeProbe, "focus");
  assert.deepEqual(restore?.opened, ["Hide filters"]);
  assert.deepEqual(restore?.collapsed, ["Hide filters"]);
  assert.deepEqual(restore?.leftOpen, []);
  assert.deepEqual(walked, [[]]);
});

test("a control expanded at load is never clicked", async () => {
  const { clicked, restore, walked } = await sequence([read([OPEN_AT_LOAD]), read([OPEN_AT_LOAD])]);
  assert.deepEqual(clicked, []);
  assert.deepEqual(restore?.opened, []);
  assert.deepEqual(walked, [[]]);
});

test("a control the click did not close is named to the walk", async () => {
  const { restore, walked } = await sequence([read([]), read([FILTERS, ABOUT]), read([ABOUT])]);
  assert.deepEqual(restore?.collapsed, ["Hide filters"]);
  assert.deepEqual(restore?.leftOpen, ["About"]);
  assert.deepEqual(walked, [["About"]]);
});

for (const [why, reads] of [
  ["the read at load failed", [null]],
  ["the read at load was of another target", [read([], { targetMatch: "fallback" })]],
  ["the read before the walk failed", [read([]), null]],
  ["the read before the walk was of another target", [read([]), read([FILTERS], { targetMatch: "fallback" })]],
  ["the browser is on another document", [read([]), read([FILTERS], { documentUrl: "https://example.org/" })]],
  ["the read after closing failed", [read([]), read([FILTERS]), null]],
] as const) {
  test(`what was left open is null, not empty, when ${why}`, async () => {
    const { restore, walked, clicked } = await sequence([...reads]);
    assert.equal(restore?.leftOpen, null);
    assert.equal(restore?.collapsed, null);
    assert.deepEqual(walked, [null]);
    assert.equal(clicked.length, why === "the read after closing failed" ? 1 : 0, "nothing is clicked unread");
  });
}

test("the first probe's fingerprint carries what was open at load, and a later one does not", async () => {
  const { baselines } = await sequence([read([OPEN_AT_LOAD]), read([OPEN_AT_LOAD])]);
  assert.deepEqual(baselines, [read([OPEN_AT_LOAD]), undefined]);
});

test("pageState names the controls on screen and expanded at load, and null when they were not read", async () => {
  const diag = createDiagnostics();
  await markPageState("sweep", diag, read([OPEN_AT_LOAD, control("Menu", { rendered: false })]));
  await markPageState("sweep", diag, null);
  await markPageState("sweep:heading", diag);
  const [first, unread, sweep] = diag.entries as unknown as Record<string, unknown>[];
  assert.deepEqual(first?.expanded, [{ name: "Court or tribunal", path: "#Court-or-tribunal" }]);
  assert.equal(unread?.expanded, null);
  assert.equal("expanded" in (sweep ?? {}), false);
});

test("focus-first walks before anything has been pressed, then restores before the sweep", async () => {
  const { walked, restore, clicked } = await sequence([read([]), read([FILTERS]), read([])], "focus-first");
  assert.deepEqual(walked, [[]]);
  assert.equal(restore?.beforeProbe, "sweep");
  assert.equal(clicked.length, 1);
});

/** A walk of two stops that wraps, with no screen reader behind it. */
function walkIo(): FocusWalkIo {
  const stops = ["start", "Home, link", "About, button", "Home, link", "About, button", "Home, link", "About, button"];
  return {
    anchorToTop: async () => undefined,
    reportFocusedControl: async () => stops.shift() ?? "",
    resetFocusToDocumentStart: async () => ({ blurred: false, logSuppressed: false, targetMatch: "matched", targetUrl: URL_UNDER_TEST, expectedUrl: URL_UNDER_TEST, candidates: 1 }),
    currentPageUrl: async () => URL_UNDER_TEST,
    press: async () => undefined,
  };
}

for (const leftOpen of [["About"], [], null]) {
  test(`the walk's own record carries leftOpen ${JSON.stringify(leftOpen)}`, async () => {
    const diag = createDiagnostics();
    await probeFocusOrder({ deadline: Date.now() + 10_000, diag, controlsOnPage: 0, leftOpen }, walkIo());
    assert.deepEqual(markOf(diag, "focusOrder")?.leftOpen, leftOpen);
  });
}

test("newlyExpanded: a moved or re-rendered control that was open at load is not new, and a hidden one is not open", () => {
  const moved = { ...OPEN_AT_LOAD, path: "body > div:nth-of-type(1)" };
  const rerendered = { ...OPEN_AT_LOAD, node: "t:99" };
  const hidden = control("Submenu", { rendered: false });
  assert.deepEqual(newlyExpanded([OPEN_AT_LOAD], [moved, rerendered, hidden, FILTERS]), [FILTERS]);
  assert.deepEqual(newlyExpanded([hidden], [{ ...hidden, rendered: true }]), [], "expanded in the markup at load");
});

test("restoreOutcome splits what closed from what stayed open, including what a click opened", () => {
  assert.deepEqual(restoreOutcome([FILTERS, ABOUT], [ABOUT, control("", { path: "#x" })]),
    { collapsed: ["Hide filters"], leftOpen: ["About", "#x"] });
});
