/**
 * A11-1038: the Enter on a held page is also the page clock's move, and its bound has to cover both. The probes are the
 * real ones; the reader is a fake whose Enter is SAID to take a time, which `withTimeout` compares with its bound.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { afterEach, describe, expect, rs, test } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { probeDisclosure, probeRouteChange, recordLandingsNotMade } from "./capture-probes.ts";
import { setHoldingTimers } from "./held-timers.ts";

const fake = rs.hoisted(() => {
  const state = { log: [] as string[], enterMs: 0 };
  const nvda = {
    keyboardCommands: { moveToNextHeading: "heading", moveToNextLink: "link", reportCurrentFocus: "focus" },
    perform: async (command: string) => { state.log.push(command === "link" ? "link, Read more" : "News, heading"); },
    press: async () => undefined,
    // The link is followed, or the button opened, however long the call takes to return.
    act: () => {
      state.log.push("Loading page");
      return Object.assign(Promise.resolve(), { takesMs: state.enterMs });
    },
    spokenPhraseLog: async () => [...state.log],
    lastSpokenPhrase: async () => "Menu, button, focused, expanded",
  };
  return { state, nvda };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: fake.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T> & { takesMs?: number }, ms: number, label: string) =>
    (promise.takesMs ?? 0) > ms ? Promise.reject(new Error(`${label} timed out after ${ms}ms`)) : promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => undefined,
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1 }),
  currentTitle: async () => "a page",
  reportedTitle: async () => "a page",
}));

rs.mock("./page-top.ts", () => ({ readFirstLink: async () => ({ read: false, error: "not asked" }) }));
rs.mock("./browser-session.ts", { spy: true });
const browser = await import("./browser-session.ts");

/** A held page's clock. The fake Enter's time already counts its moves, so these make none. */
const holdThePage = () => setHoldingTimers({ settle: async () => undefined, pay: async () => undefined });
afterEach(() => setHoldingTimers(false));

function prepare(enterMs: number) {
  Object.assign(fake.state, { log: [], enterMs });
  rs.mocked(browser.keepDialogWatchLog).mockResolvedValue(undefined);
  rs.mocked(browser.installSubmitEventLog).mockResolvedValue({ installed: false });
  rs.mocked(browser.collectSubmitEventLog).mockResolvedValue({ count: 0 } as never);
}

async function followLink(enterMs: number) {
  prepare(enterMs);
  const interaction = { sweepLog: [] as string[], formChanges: [] as unknown[] };
  const diag = createDiagnostics();
  const result = await probeRouteChange({ interaction, deadline: Date.now() + 60_000, diag });
  const observed: Parameters<typeof recordLandingsNotMade>[0] = {};
  recordLandingsNotMade(observed, diag.entries);
  return { result, observed, sweepLog: interaction.sweepLog };
}

async function pressDisclosure(enterMs: number) {
  prepare(enterMs);
  const interaction = { sweepLog: [] as string[], stateChanges: [] as Record<string, unknown>[] };
  await probeDisclosure("Menu, button, collapsed", { interaction });
  return interaction;
}

describe("the Enter that follows a link", () => {
  test("on a held page has 16 s: an Enter of 5.7 s is read", async () => {
    holdThePage();
    const { result, sweepLog } = await followLink(5_700);
    expect(result).toMatchObject({ announced: "Loading page" });
    expect(sweepLog.join("\n")).not.toContain("route ERROR");
  });

  test("on a held page is still bounded", async () => {
    holdThePage();
    const { sweepLog } = await followLink(16_001);
    expect(sweepLog).toContain("route ERROR route timed out after 16000ms");
  });

  // A11-1105: it is not a page that said nothing, and what was read around the press stays.
  test("on a free page keeps 5 s, and a time-out is recorded as not measured", async () => {
    const { result, observed, sweepLog } = await followLink(5_001);
    expect(result).toMatchObject({
      control: "link, Read more", announced: null, error: "not measured: route timed out after 5000ms",
      titleBefore: "a page", titleAfter: "a page", headingBefore: "News, heading", headingAfter: "News, heading",
      nextFocusAfter: "Menu, button, focused, expanded",
    });
    expect((result as { navigated?: boolean }).navigated).toBeUndefined();
    expect(observed.routeChange).toMatchObject({ failed: { step: "the routeChange probe", message: "route timed out after 5000ms" } });
    expect(sweepLog).toContain("route ERROR route timed out after 5000ms");
  });
});

describe("the Enter that opens a disclosure", () => {
  test("on a held page has 16 s, for the press that opens and the one that closes", async () => {
    holdThePage();
    const { sweepLog, stateChanges } = await pressDisclosure(5_700);
    expect(sweepLog.join("\n")).not.toContain("ERROR");
    expect(stateChanges).toMatchObject([{ after: "Menu, button, focused, expanded" }]);
  });

  test("on a free page keeps 5 s", async () => {
    const { sweepLog, stateChanges } = await pressDisclosure(5_001);
    expect(sweepLog).toContain("disclosure ERROR disclosure timed out after 5000ms");
    expect(stateChanges).toMatchObject([{ after: null }]);
  });
});
