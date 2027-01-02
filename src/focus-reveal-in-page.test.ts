/**
 * `probeFocusReveal` stays in the page (A11-1272): Edge's own controls follow a page's last tab stop, NVDA reads them like
 * any other, and content that arrived while the toolbar held focus was credited to a browser control. Over a fake NVDA and a
 * fake page.
 */
/** A stop NVDA says nothing of is waited out on the stand-in clock (A11-1086), not on real seconds. */
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { beforeEach, expect, rs, test } from "@rstest/core";

import { probeFocusReveal } from "./capture-probes.ts";
import { createDiagnostics } from "./capture-pure.ts";

const NEW_TAB = "New Tab, button, focused, New tab (Ctrl plus T), Ctrl plus, T";

const world = rs.hoisted(() => ({
  stops: [] as string[], tab: 0, focusAnswers: true, said: "",
  revealsFrom: Infinity, escapes: 0, failingTab: 0, reset: null as boolean | null,
}));

/** Past `stops` is the browser: every later Tab reads its New Tab button. */
const isInPage = () => world.tab <= world.stops.length;

async function press(key: string) {
  if (key === "Escape") world.escapes += 1;
  if (key !== "Tab") return;
  world.tab += 1;
  if (world.tab === world.failingTab) throw new Error("the Tab was not acknowledged");
}

rs.mock("./capture-setup.ts", () => ({
  nvda: {
    keyboardCommands: new Proxy({}, { get: (_target, name) => String(name) }),
    press,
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
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => ({
  restorePageAsLoaded: async () => ({ asLoaded: true, changed: [] }),
  tabbableCount: async () => world.stops.length,
  resetFocusToDocumentStart: async () => ({ blurred: world.reset, targetMatch: "matched", candidates: 1 }),
  structuralCensus: async () => ({ formControl: 0, link: world.tab >= world.revealsFrom ? 1 : 0, graphic: 0, heading: 0, landmark: 0 }),
  focusedElementIdentity: async () => ({ inPage: world.focusAnswers ? isInPage() : null, identity: null, pageAnswered: true }),
  FOCUS_RESTORE_EXPRESSION: "",
  openPageSession: () => ({ evaluate: async () => null, close: () => undefined, onEvent: () => undefined, send: async () => ({}) }),
}));

const FIVE = ["One, link", "Two, link", "Three, button", "Four, button", "Five, link"].map((stop) => `${stop}, focused`);

beforeEach(() => {
  Object.assign(world, { stops: FIVE, tab: 0, focusAnswers: true, said: "", revealsFrom: Infinity, escapes: 0, failingTab: 0, reset: null });
});

async function probe() {
  const diag = createDiagnostics();
  diag.mark("tabbableAtLoad", { count: world.stops.length, url: "http://page.example/" });
  const answer = await probeFocusReveal({ interaction: { sweepLog: [] }, deadline: Date.now() + 120_000, diag });
  const mark = diag.entries.find((entry) => entry.event === "focusReveal") as unknown as Record<string, unknown>;
  return { answer, mark };
}

test.each([
  ["the browser says so", true, "cdp"],
  ["the browser does not say, and the phrase is Edge's", false, "phrase"],
])("the walk ends at the page's last stop where %s", async (_name, focusAnswers, leftPage) => {
  world.focusAnswers = focusAnswers;
  const { answer, mark } = await probe();
  expect(answer).toMatchObject({ revealed: false, why: "nothing appeared on focus" });
  expect(mark).toMatchObject({ revealed: false, tabs: 6, revealedAt: -1, leftPage, focusBefore: null, focusAfter: null });
  expect(JSON.stringify(mark)).not.toContain("New Tab");
});

test("where the reset ran, the walk still ends in the page and the verdict keeps its rule for that baseline", async () => {
  world.reset = false;
  const { answer, mark } = await probe();
  expect(answer).toMatchObject({ revealed: null, why: expect.stringContaining("a control held focus from an earlier probe") });
  expect(mark).toMatchObject({ tabs: 6, leftPage: "cdp" });
});

test("no Escape is pressed to dismiss where focus left the page", async () => {
  await probe();
  const leaving = world.escapes;
  Object.assign(world, { stops: Array.from({ length: 12 }, () => FIVE[0]), tab: 0, escapes: 0 });
  await probe();
  expect(world.escapes - leaving).toBe(2);
});

test("content that appears once focus is in the toolbar is no reveal", async () => {
  world.revealsFrom = FIVE.length + 1;
  const { answer, mark } = await probe();
  expect(answer).toMatchObject({ revealed: false });
  expect(mark).toMatchObject({ revealedAt: -1, leftPage: "cdp" });
});

test("a first Tab that leaves the page asked no control, which is not 'nothing appeared'", async () => {
  world.stops = [];
  const { answer, mark } = await probe();
  expect(answer).toEqual({ asked: true, revealed: null, why: "focus left the page at the first Tab" });
  expect(mark).toMatchObject({ asked: true, revealed: null, tabs: 1, why: "focus left the page at the first Tab", leftPage: "cdp" });
});

test("the last stop in the page still reveals, and is dismissed", async () => {
  world.revealsFrom = FIVE.length;
  const { answer, mark } = await probe();
  expect(answer).toMatchObject({ revealed: true });
  expect(mark).toMatchObject({ revealedAt: 4, tabs: 5, focusBefore: "Five, link, focused", focusAfter: "Five, link, focused" });
  expect(mark).not.toHaveProperty("leftPage");
});

test("a page with more stops than the probe walks is read as before", async () => {
  world.stops = Array.from({ length: 12 }, (_unused, index) => `Link ${index + 1}, link, focused`);
  const { mark } = await probe();
  expect(mark).toMatchObject({ revealed: false, tabs: 8, focusAfter: "Link 8, link, focused" });
  expect(mark).not.toHaveProperty("leftPage");
});

test("a Tab key that failed and still left the page moved focus, so the probe did its work", async () => {
  world.stops = ["One, link, focused"];
  world.failingTab = 2;
  const { mark } = await probe();
  expect(mark).toMatchObject({ leftPage: "cdp", swallowed: ["the Tab was not acknowledged"] });
  expect(mark).not.toHaveProperty("failed");
});
