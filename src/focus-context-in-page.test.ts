/**
 * `probeFocusContext` stays in the page (A11-1244): Edge's own controls follow a page's last tab stop, NVDA reads them like
 * any other, and "New Tab" was recorded as the page's control. Over a fake NVDA and a fake page.
 */
/** A stop NVDA says nothing of is waited out on the stand-in clock (A11-1086), not on real seconds. */
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { beforeEach, expect, rs, test } from "@rstest/core";

import { probeFocusContext } from "./capture-probes.ts";
import { createDiagnostics } from "./capture-pure.ts";

const NEW_TAB = "New Tab, button, focused, New tab (Ctrl plus T), Ctrl plus, T";

const world = rs.hoisted(() => ({ stops: [] as string[], tab: 0, focusAnswers: true, said: "" }));

/** Past `stops` is the browser: every later Tab reads its New Tab button. */
const isInPage = () => world.tab <= world.stops.length;

rs.mock("./capture-setup.ts", () => ({
  nvda: {
    keyboardCommands: new Proxy({}, { get: (_target, name) => String(name) }),
    press: async (key: string) => { if (key === "Tab") world.tab += 1; },
    perform: async () => { world.said = world.tab === 0 ? "document" : world.stops[world.tab - 1] ?? NEW_TAB; },
    lastSpokenPhrase: async () => world.said,
    spokenPhraseLog: async () => [],
  },
  modeSounds: { count: () => 0, next: async () => null, last: () => null, reported: () => ({ mode: "browse", ageMs: null }) },
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => undefined,
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  waitForPageToSettle: async () => undefined,
  refreshBrowseBuffer: async () => undefined,
  reportedTitle: async () => "A page",
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => ({
  restorePageAsLoaded: async () => ({ asLoaded: true, changed: [] }),
  tabbableCount: async () => world.stops.length,
  resetFocusToDocumentStart: async () => ({ blurred: true, targetMatch: "matched" }),
  documentTitle: async () => ({ title: "A page", targetMatch: "matched", candidates: 1 }),
  focusedElementIdentity: async () => ({ inPage: world.focusAnswers ? isInPage() : null, identity: null, pageAnswered: true }),
  FOCUS_RESTORE_EXPRESSION: "",
  openPageSession: () => ({ evaluate: async () => null, close: () => undefined, onEvent: () => undefined, send: async () => ({}) }),
}));

const FIVE = ["One, link", "Two, link", "Three, button", "Four, button", "Five, link"].map((stop) => `${stop}, focused`);

beforeEach(() => { Object.assign(world, { stops: FIVE, tab: 0, focusAnswers: true, said: "" }); });

async function probe() {
  const diag = createDiagnostics();
  diag.mark("tabbableAtLoad", { count: world.stops.length, url: "http://page.example/" });
  const answer = await probeFocusContext({ interaction: { sweepLog: [] }, deadline: Date.now() + 120_000, diag });
  const mark = diag.entries.find((entry) => entry.event === "focusContext") as unknown as Record<string, unknown>;
  return { answer, mark };
}

test.each([
  ["the browser says so", true, "cdp"],
  ["the browser does not say, and the phrase is Edge's", false, "phrase"],
])("the walk ends at the page's last stop where %s", async (_name, focusAnswers, leftPage) => {
  world.focusAnswers = focusAnswers;
  const { answer, mark } = await probe();
  expect(answer).toEqual({ focused: true, control: "Five, link, focused", titleBefore: "A page", titleAfter: "A page" });
  expect(mark).toMatchObject({ control: "Five, link, focused", stops: 5, leftPage });
});

test("a first Tab that leaves the page focused nothing, and says where focus went", async () => {
  world.stops = [];
  const { answer, mark } = await probe();
  expect(answer).toEqual({ focused: false, control: "", titleBefore: null, titleAfter: null });
  expect(mark).toMatchObject({ focused: false, why: "focus left the page at the first Tab", leftPage: "cdp" });
});

test("a page with more stops than the probe walks is read as before", async () => {
  world.stops = Array.from({ length: 12 }, (_unused, index) => `Link ${index + 1}, link, focused`);
  const { mark } = await probe();
  expect(mark).toMatchObject({ control: "Link 8, link, focused", stops: 8 });
  expect(mark).not.toHaveProperty("leftPage");
});

test("a stop NVDA says nothing of ends the walk and leaves the last one it named", async () => {
  world.stops = ["One, link, focused", "", "Three, link, focused"];
  const { mark } = await probe();
  expect(mark).toMatchObject({ control: "One, link, focused", stops: 1 });
});
