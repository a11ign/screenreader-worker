/**
 * THE HEADING PROBE SAYS WHERE IT STARTED (A11-933): `probeRouteChange` marks what Control+Home read, what `h` said and
 * the page's own first link. The screen reader and the page are fakes; the last tests run the page's read in Chromium.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
beforeEach(() => standInTimers.useStandInClock());
afterEach(() => standInTimers.useRealClock());
import { afterAll, beforeAll, describe, expect, rs, test, afterEach, beforeEach } from "@rstest/core";
import { chromium, type Browser } from "playwright";

import { createDiagnostics } from "./capture-pure.ts";
import { tabbableCount } from "./browser-session.ts";
import { probeRouteChange, recordLandingsNotMade } from "./capture-probes.ts";
import { chromiumPath, SKIP } from "./js-dialog-chromium-harness.ts";
import { FIRST_LINK_EXPRESSION, readFirstLink, type FirstLinkRead } from "./page-top.ts";

const fake = rs.hoisted(() => {
  const state = { log: [] as string[], top: "", heading: "", firstLink: null as unknown, keys: [] as string[], timedOut: "" };
  const nvda = {
    keyboardCommands: { moveToNextHeading: "heading", moveToNextLink: "link" },
    perform: async (command: string) => {
      state.keys.push(command);
      // No link to follow, so the probe stops after its first heading read.
      state.log.push(command === "heading" ? state.heading : "no next link");
    },
    // guidepup hands out its live array, so a later key grows a log already read (A11-933). Ours hands out a copy.
    spokenPhraseLog: async () => state.log,
  };
  return { state, nvda };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: fake.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>, _ms: number, label: string) =>
    label === fake.state.timedOut ? Promise.reject(new Error(`${label} timed out`)) : promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => {
    fake.state.keys.push("Control+Home");
    fake.state.log.push("", fake.state.top);
  },
  currentTitle: async () => "a page",
  reportedTitle: async () => "a page",
}));

rs.mock("./page-top.ts", { spy: true });
rs.mock("./browser-session.ts", { spy: true });

async function markedFor(top: string, heading: string, firstLink: FirstLinkRead, also: { timedOut?: string } = {}) {
  Object.assign(fake.state, { log: ["earlier speech"], top, heading, keys: [], timedOut: "", ...also });
  rs.mocked(readFirstLink).mockResolvedValue(firstLink);
  const diag = createDiagnostics();
  const result = await probeRouteChange({ interaction: { sweepLog: [] }, deadline: Date.now() + 60_000, diag });
  return { result, marks: diag.entries.filter((entry) => entry.event === "headingFromTop") };
}

describe("the mark beside the heading probe", () => {
  test("a page whose first line is a link", async () => {
    const link: FirstLinkRead = { read: true, link: { name: "", rendered: true, beforeFirstHeading: true } };
    const { result, marks } = await markedFor("out of list, link", "Slashdot, heading, level 2", link);
    expect(marks).toMatchObject([{ kind: "before", top: "out of list, link", heading: "Slashdot, heading, level 2", firstLink: link }]);
    expect(result).toMatchObject({ headingBefore: "Slashdot, heading, level 2" });
    expect(fake.state.keys.slice(0, 2)).toEqual(["Control+Home", "heading"]);
  });

  test("a page whose first line is the heading", async () => {
    const link: FirstLinkRead = { read: true, link: { name: "Slashdot", rendered: true, beforeFirstHeading: false } };
    const { marks } = await markedFor("heading, level 2, link, Slashdot", "Stellantis, heading, level 2", link);
    expect(marks).toMatchObject([{ top: "heading, level 2, link, Slashdot", heading: "Stellantis, heading, level 2", firstLink: link }]);
  });

  test("a failed page read is marked as failed, and the probe still answers", async () => {
    const failed: FirstLinkRead = { read: false, error: "CDP: no reply to 1" };
    const { result, marks } = await markedFor("link", "News, heading", failed);
    expect(marks).toMatchObject([{ firstLink: failed }]);
    expect(result).toMatchObject({ headingBefore: "News, heading" });
  });
});

describe("a page that does not answer the read in time", () => {
  test("is marked as failed, and the probe does not wait for it", async () => {
    const { result, marks } = await markedFor("link", "News, heading", { read: true, link: null }, { timedOut: "routeChangeHeadingBeforeFirstLink" });
    expect(marks).toMatchObject([{ firstLink: { read: false, error: "routeChangeHeadingBeforeFirstLink timed out" } }]);
    expect(result).toMatchObject({ headingBefore: "News, heading" });
  });
});

describe("a page that is bare when the probe reads it", () => {
  const noLink: FirstLinkRead = { read: true, link: null };
  const why = "the page held 0 tab stops when the route-change probe read it, where the load held 311";

  async function probed({ atLoad, now, firstLink = noLink }: { atLoad: number; now: number | null; firstLink?: FirstLinkRead }) {
    Object.assign(fake.state, { log: ["earlier speech"], top: "address", heading: "no next heading", keys: [], timedOut: "" });
    rs.mocked(readFirstLink).mockResolvedValue(firstLink);
    const count = rs.mocked(tabbableCount).mockReset().mockResolvedValue(now);
    const diag = createDiagnostics();
    diag.mark("tabbableAtLoad", { count: atLoad, url: "http://page.test/" });
    const result = await probeRouteChange({ interaction: { sweepLog: [] }, deadline: Date.now() + 60_000, diag });
    return { result, count, entries: diag.entries, marks: diag.entries.filter((entry) => entry.event === "routeChange") };
  }

  test("is not probed: no link key is pressed, and the mark names both numbers", async () => {
    const { result, marks } = await probed({ atLoad: 311, now: 0 });
    expect(result).toBeNull();
    expect(fake.state.keys).toEqual(["Control+Home", "heading"]);
    expect(marks).toMatchObject([{ skipped: why }]);
  });

  test("is recorded as not asked, with that reason", async () => {
    const { entries } = await probed({ atLoad: 311, now: 0 });
    const observed: Parameters<typeof recordLandingsNotMade>[0] = { routeChange: { asked: true } };
    recordLandingsNotMade(observed, entries);
    expect(observed.routeChange).toMatchObject({ asked: false, why });
  });

  test.each([
    ["a page of buttons, with no link but with tab stops", { atLoad: 311, now: 12 }],
    ["a page of text, with no tab stop at load", { atLoad: 0, now: 0 }],
    ["a page whose tab stops cannot be counted", { atLoad: 311, now: null }],
  ])("is not the verdict on %s", async (_name, page) => {
    const { result, marks, entries } = await probed(page);
    expect(result).toMatchObject({ control: null });
    expect(fake.state.keys).toContain("link");
    expect(marks).toMatchObject([{ found: false, reason: "exhausted" }]);
    const observed: Parameters<typeof recordLandingsNotMade>[0] = { routeChange: { asked: true } };
    recordLandingsNotMade(observed, entries);
    expect(observed.routeChange).toEqual({ asked: true });
  });

  test("is not judged when the first link could not be read", async () => {
    const { result, count } = await probed({ atLoad: 311, now: 0, firstLink: { read: false, error: "target gone" } });
    expect(result).toMatchObject({ control: null });
    expect(fake.state.keys).toContain("link");
    expect(count).not.toHaveBeenCalled();
  });

  test("is not judged when the page has a link", async () => {
    const link: FirstLinkRead = { read: true, link: { name: "News", rendered: true, beforeFirstHeading: true } };
    const { result, count } = await probed({ atLoad: 311, now: 0, firstLink: link });
    expect(result).toMatchObject({ control: null });
    expect(count).not.toHaveBeenCalled();
  });
});

describe("the read of the page's first link", () => {
  test("a read that throws says so, and closes its session", async () => {
    rs.mocked(readFirstLink).mockRestore();
    let closed = 0;
    const read = await readFirstLink(() => ({ evaluate: async () => { throw new Error("target gone"); }, close: () => { closed += 1; } }));
    expect(read).toEqual({ read: false, error: "target gone" });
    expect(closed).toBe(1);
  });

  describe.skipIf(Boolean(SKIP))("in Chromium", () => {
    let browser: Browser;
    beforeEach(() => standInTimers.useRealClock()); // a real browser answers in real time
    beforeAll(async () => { browser = await chromium.launch({ executablePath: (await chromiumPath())! }); });
    afterAll(async () => { await browser?.close(); });

    async function firstLinkOf(html: string) {
      const page = await browser.newPage();
      await page.setContent(html);
      const answer = await page.evaluate(FIRST_LINK_EXPRESSION);
      await page.close();
      return (answer as { link: unknown }).link;
    }

    test.each([
      ["an image link above the heading", '<a href="/"><img alt="Home"></a><h2>News</h2>', { name: "Home", rendered: true, beforeFirstHeading: true }],
      ["a link inside the first heading", '<h2><a href="/">Slashdot</a></h2>', { name: "Slashdot", rendered: true, beforeFirstHeading: false }],
      ["a hidden skip link, on a page with no heading", '<a href="#m" style="display:none">Skip\n  to  content</a>', { name: "Skip to content", rendered: false, beforeFirstHeading: null }],
      ["no link", "<h1>Nothing</h1>", null],
    ])("%s", async (_name, html, link) => {
      expect(await firstLinkOf(html)).toEqual(link);
    });
  });
});
