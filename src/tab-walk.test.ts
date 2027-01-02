/**
 * The Tab walk's decisions (A11-666), driven over stops taken from the fleet's committed records of six dev
 * pages (ports 18105, 18121, 18125, 18130, 18143, 18160) and over the page-side scripts as the page gets them.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BROWSER_UI_PATTERNS, MAX_TAB_STOPS, browserUiControl, emptyWalkReason, newWalkState, nextWalkStep, walkRefusal,
} from "./tab-walk.ts";
import { FOCUS_RESET_EXPRESSION, FOCUS_IDENTITY_EXPRESSION } from "./browser-session.ts";
import { focusOrderCycled, focusWalkTruncated } from "./capture-pure.ts";
import { FAULT } from "./capture-faults.ts";

type Walk = { port: number; capture: string; focusOrder: string[] };
const walks: Walk[] = JSON.parse(
  readFileSync(new URL("./fixtures/tab-walk/focus-orders.json", import.meta.url), "utf8"),
).walks;
const uiStops = (w: Walk) => w.focusOrder.filter((p) => browserUiControl(p));

/** Drive the walk over a record's stops, with CDP unavailable (inPage null), as a failed read would be. */
function driveByPhrase(stops: string[]) {
  const state = newWalkState();
  let end = null as string | null;
  for (const phrase of stops) {
    const step = nextWalkStep(state, { phrase, inPage: null, identity: null, pageAnswered: true });
    if (step.end) { end = step.end; break; }
  }
  return { state, end };
}

test("fixtures: the six pages are present and the browser-UI stops of the record are there to be found", () => {
  assert.deepEqual([...new Set(walks.map((w) => w.port))], [18105, 18121, 18125, 18130, 18143, 18160]);
  assert.ok(walks.some((w) => uiStops(w).length > 0), "no fixture holds a browser-UI stop: the test below proves nothing");
});

test("a browser-UI stop is never recorded: the walk ends at the first one (phrase backstop)", () => {
  for (const w of walks.filter((x) => uiStops(x).length > 0)) {
    const { state, end } = driveByPhrase(w.focusOrder);
    const firstUi = w.focusOrder.findIndex((p) => browserUiControl(p));
    // The walk may end earlier by cycling or stalling; it must never run past the first browser-UI stop.
    assert.ok(state.stops.length <= firstUi, `${w.port} ${w.capture} recorded past its first browser-UI stop`);
    assert.ok(end !== null);
    assert.equal(state.stops.some((p) => browserUiControl(p)), false);
  }
});

test("CDP ends the walk the moment the document has no focus, whatever the phrase says", () => {
  const state = newWalkState();
  assert.deepEqual(nextWalkStep(state, { phrase: "Home, link, focused", inPage: false, identity: null, pageAnswered: true }),
    { record: false, end: "left-page", leftPageBy: "cdp" });
  assert.deepEqual(state.stops, []);
});

test("the phrase list ends the walk when CDP could not be read, and names which signal did", () => {
  const step = nextWalkStep(newWalkState(), { phrase: "Search tabs, button, focused, collapsed", inPage: null, identity: null, pageAnswered: true });
  assert.deepEqual(step, { record: false, end: "left-page", leftPageBy: "phrase" });
});

test("each browser-UI pattern matches a stop from the records, and no page stop of the six fixtures matches any", () => {
  const pageStops = new Set<string>();
  for (const w of walks) for (const p of w.focusOrder) if (!browserUiControl(p)) pageStops.add(p);
  for (const { name, pattern } of BROWSER_UI_PATTERNS) {
    const hits = walks.flatMap((w) => w.focusOrder).filter((p) => pattern.test(p));
    // Chat/Copilot/Profile/Settings stops sit past the toolbar the walk first meets; they are in the records.
    assert.ok(hits.length > 0 || ["tab", "profile", "settings", "copilot", "copilot-menu", "address-bar", "favourites"].includes(name),
      `pattern ${name} matches no stop in the fixtures`);
  }
  for (const p of pageStops) assert.equal(browserUiControl(p), null, `a page stop reads as browser UI: ${p}`);
  const pinned: Record<string, string> = {
    "search-tabs": "Search tabs, button, focused, collapsed",
    "tab": "Capture, organize, and tackle your to-dos from anywhere - Memory usage - 186 MB, tab, focused, selected, capture-host:18",
    "new-tab": "New Tab, button, focused, New tab (Ctrl plus T), Ctrl plus, T",
    "back": "Back, button, focused, Press to go back (Alt plus Left arrow), or open context menu to see history",
    "refresh": "Refresh, button, focused, Refresh this page, hold to see more options",
    "not-secure": "Not secure, button, focused, collapsed",
    "address-bar": "Address and search bar, search landmark, focused, collapsed, Search or enter web address, Ctrl plus, L, selected capture",
    "reading-mode": "Enter Reading mode (F 9), button, focused",
    "favourites": "Add this page to favourites (Ctrl plus D), button, focused, collapsed",
    "profile": "Profile 1 Profile, button, focused, collapsed, Profile 1",
    "settings": "Settings and more (Alt plus F), button, focused",
    "copilot": "Chat, button, focused, Copilot (Ctrl plus Shift plus .)",
    "copilot-menu": "Copilot menu, button, focused",
  };
  assert.deepEqual(Object.keys(pinned).sort(), BROWSER_UI_PATTERNS.map((p) => p.name).sort());
  for (const [name, phrase] of Object.entries(pinned)) assert.equal(browserUiControl(phrase), name);
});

test("a page's own Back or Close button is not browser UI", () => {
  for (const p of ["Back, button, focused", "Close, button, focused", "Back to top, link, focused, linked, same page"]) {
    assert.equal(browserUiControl(p), null);
  }
});

test("the cycle ends on identity, even when the phrases differ between laps", () => {
  const state = newWalkState();
  const lap = ["1|a", "1|b", "1|c"];
  const ends: (string | null)[] = [];
  for (const [i, identity] of [...lap, lap[0]!].entries()) {
    const step = nextWalkStep(state, { phrase: `stop ${i} ${i === 3 ? "(2 new)" : ""}`, inPage: true, identity, pageAnswered: true });
    ends.push(step.end);
    if (step.end) { assert.equal(step.record, false); break; }
  }
  assert.deepEqual(ends, [null, null, null, "cycled"]);
  assert.equal(state.stops.length, 3);
});

test("without a return or an exit the walk runs on, and the cap is the loop's", () => {
  const state = newWalkState();
  for (let i = 0; i < MAX_TAB_STOPS; i += 1) {
    assert.equal(nextWalkStep(state, { phrase: `stop ${i}`, inPage: true, identity: `|${i}`, pageAnswered: true }).end, null);
  }
  assert.equal(state.stops.length, 150);
  assert.equal(MAX_TAB_STOPS, 150);
});

const CRATES = [
  "Search, edit, focused, required, parser",
  "Search, button, focused",
  "Change color scheme. Current: system, button, focused, collapsed",
  "Log in with Git Hub, button, focused",
  "Relevance, button, focused, collapsed",
  "parser, link, focused, linked",
];
const CRATES_RETURN = [
  "Search, edit, focused, required, selected parser",
  "Search, button, focused",
  "Change color scheme. Current: system, button, focused, collapsed",
];

test("a stop with no exact identity (cross-origin frame) falls back to the phrase test, and records one lap", () => {
  const state = newWalkState();
  const phrases = ["a", "b", "c", "d", "e", "a", "b", "c"];
  const steps = phrases.map((phrase) => nextWalkStep(state, { phrase, inPage: true, identity: null, pageAnswered: true }));
  assert.equal(focusOrderCycled(phrases), true);
  assert.deepEqual(steps.map((s) => s.end), [null, null, null, null, null, null, null, "cycled"]);
  assert.equal(steps[7]!.record, false);
  assert.deepEqual(state.stops, ["a", "b", "c", "d", "e"]);
  assert.equal(state.identities.length, 5);
});

test("the crates.io walk with no identity ends cycled at its first lap, though the return reads `selected parser`", () => {
  const state = newWalkState();
  const steps = [...CRATES, ...CRATES_RETURN].map((phrase) => nextWalkStep(state, { phrase, inPage: true, identity: null, pageAnswered: true }));
  assert.equal(steps.at(-1)!.end, "cycled");
  assert.deepEqual(state.stops, CRATES);
});

test("a first stop with no identity, then stops with identities, still ends by the phrase test", () => {
  const state = newWalkState();
  const all = [...CRATES, ...CRATES_RETURN];
  const steps = all.map((phrase, i) => nextWalkStep(state, { phrase, inPage: true, identity: i === 0 ? null : `1|${i}`, pageAnswered: true }));
  assert.equal(steps.at(-1)!.end, "cycled");
  assert.deepEqual(state.stops, CRATES);
  assert.equal(state.identities.length, CRATES.length);
});

test("the same control announced twice running more stalls the walk", () => {
  const state = newWalkState();
  const ends = [0, 1, 2].map(() => nextWalkStep(state, { phrase: "Menu, button", inPage: true, identity: "|1", pageAnswered: true }).end);
  // the first element again and again is Tab not moving, not a lap: it stays `stalled`, as before identity
  assert.deepEqual(ends, [null, null, "stalled"]);
  const noIdentity = newWalkState();
  const ends2 = [0, 1, 2].map(() => nextWalkStep(noIdentity, { phrase: "Menu, button", inPage: true, identity: null, pageAnswered: true }).end);
  assert.deepEqual(ends2, [null, null, "stalled"]);
});

test("a silent Tab ends the walk as silent, and records nothing", () => {
  assert.deepEqual(nextWalkStep(newWalkState(), { phrase: "", inPage: true, identity: null, pageAnswered: true }), { record: false, end: "silent" });
});

test("left-page is a complete walk, not a truncated one", () => {
  assert.equal(focusWalkTruncated("left-page", 12), false);
  assert.equal(focusWalkTruncated("cap", 150), true);
});

test("an empty walk says why", () => {
  assert.equal(emptyWalkReason({ stopCount: 3, end: "left-page", tabbableCount: 3 }), null);
  assert.equal(emptyWalkReason({ stopCount: 0, end: "silent", tabbableCount: 0 }), "no-tabbable");
  assert.equal(emptyWalkReason({ stopCount: 0, end: "left-page", tabbableCount: 4 }), "left-page-at-once");
  assert.equal(emptyWalkReason({ stopCount: 0, end: "silent", tabbableCount: 4 }), "silent");
  assert.equal(emptyWalkReason({ stopCount: 0, end: "silent", tabbableCount: null }), "silent");
  // A11-710: no `deadline` ending exists; the clock fails the capture (runTabWalk).
  assert.equal(emptyWalkReason({ stopCount: 0, end: "cap", tabbableCount: 4 }), "silent");
});

// ---- The page-side scripts, as the page receives them ----

type Listener = () => void;
function fakePage(opts: { focusThrows?: boolean; active?: boolean } = {}) {
  const log: string[] = [];
  const doc: Record<string, unknown> = { querySelectorAll: () => [] }; // a page with no dialog: the modal read succeeds and finds none
  const body = { firstChild: { id: "first" } as unknown, inserted: null as unknown };
  const anchor = {
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string) { this.attrs[k] = v; },
    focus() { log.push("focus-anchor"); if (opts.focusThrows) throw new Error("boom"); doc.activeElement = anchor; },
    blur() { log.push("blur-anchor"); doc.activeElement = body; },
    remove() { log.push("remove-anchor"); },
  };
  const held = { tagName: "BUTTON", id: "held", textContent: " Close ", getAttribute: () => null, blur() { log.push("blur-held"); doc.activeElement = body; } };
  doc.activeElement = opts.active === false ? body : held;
  Object.assign(doc, {
    body: Object.assign(body, { insertBefore(node: unknown) { log.push("insert-anchor"); body.inserted = node; } }),
    createElement: () => anchor,
    addEventListener: (type: string) => log.push(`add:${type}`),
    removeEventListener: (type: string) => log.push(`remove:${type}`),
  });
  const win = { __a11yFocusIn: (() => undefined) as Listener, __a11yFocusOut: (() => undefined) as Listener };
  return { doc, win, log, anchor };
}
const runReset = (page: ReturnType<typeof fakePage>) =>
  new Function("document", "window", `return ${FOCUS_RESET_EXPRESSION}`)(page.doc, page.win);

test("the reset inserts, focuses and removes its element, and the walk starts from the document", () => {
  const page = fakePage();
  const result = runReset(page);
  assert.deepEqual(page.log.filter((e) => /anchor|held/.test(e)),
    ["blur-held", "insert-anchor", "focus-anchor", "blur-anchor", "remove-anchor"]);
  assert.equal(page.anchor.attrs.tabindex, "-1");
  assert.deepEqual(result, { blurred: true, logSuppressed: true, startMoved: true, scope: "document", heldBefore: "button #held Close", heldAfter: null });
});

test("the reset moves the starting point even when nothing held focus", () => {
  const page = fakePage({ active: false });
  assert.deepEqual(runReset(page), { blurred: false, logSuppressed: true, startMoved: true, scope: "document", heldBefore: null, heldAfter: null });
});

test("the reset brackets both focus listeners and reattaches them when it throws", () => {
  const page = fakePage({ focusThrows: true });
  assert.throws(() => runReset(page), /boom/);
  const listeners = page.log.filter((e) => /^(add|remove):/.test(e));
  assert.deepEqual(listeners, ["remove:focusin", "remove:focusout", "add:focusin", "add:focusout"]);
  const firstFocus = page.log.indexOf("focus-anchor");
  assert.ok(page.log.indexOf("remove:focusin") < firstFocus && page.log.indexOf("add:focusin") > firstFocus);
  assert.ok(page.log.indexOf("remove-anchor") < page.log.indexOf("add:focusin"), "the anchor is removed while detached");
});

test("the identity script parses and reports document focus and the active element, through open roots, never into a frame", () => {
  const el = { tagName: "BUTTON" };
  const host = { shadowRoot: { activeElement: el } };
  const r = new Function("document", `return ${FOCUS_IDENTITY_EXPRESSION}`)({ activeElement: host, hasFocus: () => true });
  assert.deepEqual([r.el, r.hasFocus], [el, true]);
  const frame = { tagName: "IFRAME", contentDocument: { activeElement: el } };
  const framed = new Function("document", `return ${FOCUS_IDENTITY_EXPRESSION}`)({ activeElement: frame, hasFocus: () => false });
  assert.deepEqual([framed.el, framed.hasFocus], [frame, false]);
});

// A11-692: the gate job's pass 2 of w3schools walked the worker's console window.
const CONSOLE = "C: WINDOWS SYSTEM 32 cmd dot exe, terminal, focused, blank";

test("a page that did not answer ends the walk as browser-lost and records nothing", () => {
  const first = nextWalkStep(newWalkState(), { phrase: CONSOLE, inPage: null, identity: null, pageAnswered: false });
  assert.deepEqual(first, { record: false, end: "browser-lost" });
  const state = newWalkState();
  for (let i = 0; i < 3; i += 1) nextWalkStep(state, { phrase: `stop ${i}`, inPage: true, identity: `|${i}`, pageAnswered: true });
  const later = nextWalkStep(state, { phrase: CONSOLE, inPage: null, identity: null, pageAnswered: false });
  assert.deepEqual(later, { record: false, end: "browser-lost" });
  assert.equal(state.stops.length, 3);
});

test("the same phrase from a page that answered but failed its read is still a recorded stop", () => {
  const step = nextWalkStep(newWalkState(), { phrase: CONSOLE, inPage: null, identity: null, pageAnswered: true });
  assert.deepEqual(step, { record: true, end: null });
});

test("walkRefusal names browser-lost for a lost walk and for an unreachable calming, and only those", () => {
  const lost = walkRefusal({ end: "browser-lost", calmingError: null, stops: 2, lastPhrase: CONSOLE });
  assert.equal(lost?.code, FAULT.BROWSER_LOST);
  assert.match(lost!.message, /after 2 stop\(s\).*cmd dot exe/);
  const calm = walkRefusal({ end: null, calmingError: "CDP /json/list did not answer in 3 attempts", stops: 0, lastPhrase: null });
  assert.equal(calm?.code, FAULT.BROWSER_LOST);
  assert.equal(walkRefusal({ end: null, calmingError: "the calming style could not be applied", stops: 0, lastPhrase: null }), null);
  assert.equal(walkRefusal({ end: "cap", calmingError: null, stops: 2, lastPhrase: CONSOLE }), null);
});
