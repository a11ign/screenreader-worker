/**
 * A11-1013: the reveal walk starts from a page loaded again where the refresh before it found NVDA in no document. Driven
 * through the real `probeFocusReveal` over a modelled 18128: a search box whose live region fills when it takes focus,
 * already filled by the walk before. NVDA and the browser are scripted; no capture is involved.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
import { strict as assert } from "node:assert";
import { rs, test } from "@rstest/core";
import { readFileSync } from "node:fs";

import { probeFocusReveal } from "./capture-probes.ts";
import { pressRefreshKey } from "./browse-buffer-refresh.ts";

const URL_AT_LOAD = "http://pages.test/forms";
const COUNT = "5 suggestions available";

const page = rs.hoisted(() => ({ filled: true, focused: false, loads: 0, navigateFails: false, empties: false, log: [] as string[] }));

rs.mock("./capture-setup.ts", () => ({
  nvda: {
    keyboardCommands: { reportCurrentFocus: {} },
    press: async (key: string) => { if (key === "Tab") { page.focused = true; page.filled = true; } },
    perform: async () => { page.log.push(page.focused ? "Search, combo box, focused" : "document"); },
    lastSpokenPhrase: async () => page.log.at(-1) ?? "",
    spokenPhraseLog: async () => [...page.log],
    clearSpokenPhraseLog: async () => { page.log.length = 0; },
  },
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  anchorToTop: async () => {},
  refreshBrowseBuffer: async () => ({ documentReplaced: false }),
  waitForSpeechQuiet: async () => ({ quiet: true }),
  waitForPageToSettle: async () => {},
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => ({
  focusedElementIdentity: async () => ({ inPage: true, identity: null, pageAnswered: true }),
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  structuralCensus: async () => ({
    formControl: page.focused ? 1 : 0,
    names: [...(page.focused ? ["Search suggestions"] : []), ...(page.filled ? [COUNT] : [])],
  }),
  resetFocusToDocumentStart: async () => { page.focused = false; return { blurred: false, targetMatch: "matched", candidates: 1 }; },
  readOpenDialog: async () => ({ open: false, name: null }),
  tabbableCount: async () => (page.empties && page.loads > 0 ? 0 : 3),
  currentPageUrl: async () => URL_AT_LOAD,
  navigateExisting: async () => {
    if (page.navigateFails) throw new Error("navigation failed");
    page.loads += 1; page.filled = false; page.focused = false;
  },
  calmPage: async () => ({ error: null }),
  installFocusEventLog: async () => ({ installed: true }),
  installDialogWatch: async () => ({ installed: true }),
  readLiveTextSnapshot: async () => null,
  installDocumentWatches: async () => ({ installed: true }),
  collectDialogWatch: async () => ({ entries: [], frames: null }),
}));

type Entry = { event: string, [key: string]: unknown };

/** The mark `refreshBrowseBuffer` leaves, its `why` from the real decision. */
async function refreshMark({ held, mode }: { held: boolean, mode: "browse" | null }): Promise<Entry> {
  const { pressed, why } = await pressRefreshKey({
    holdsKeyboard: async () => held, bringToFront: async () => {}, readingMode: async () => mode,
    documentOrigin: async () => 1, press: async () => null,
  });
  return { event: pressed ? "browseBufferRefreshed" : "browseBufferRefreshSkipped", why };
}

async function reveal(refreshes: Entry[], { navigateFails = false, empties = false, prepare }: { navigateFails?: boolean, empties?: boolean, prepare?: () => Promise<unknown> } = {}) {
  Object.assign(page, { filled: true, focused: false, loads: 0, navigateFails, empties, log: [] });
  const entries: Entry[] = [{ event: "tabbableAtLoad", count: 3, url: URL_AT_LOAD }, ...refreshes];
  const diag = { entries, mark: (event: string, fields: object) => { entries.push({ event, ...fields }); } };
  const verdict = await probeFocusReveal({ interaction: { sweepLog: [] }, deadline: Date.now() + 60_000, diag: diag as never, prepare });
  const reload = entries.find((entry) => entry.event === "revealStartReload");
  const skipped = entries.find((entry) => entry.event === "focusReveal")?.skipped;
  return { verdict, names: (verdict as { revealedNames?: string[] } | null)?.revealedNames ?? [], skipped, reload, loads: page.loads };
}

test("refused for want of a document: the page is loaded again and the walk hears the count appear", async () => {
  const { names, reload, loads } = await reveal([await refreshMark({ held: true, mode: null })]);
  assert.deepEqual(names, ["Search suggestions", COUNT]);
  assert.equal(loads, 1);
  assert.equal(reload?.reloaded, true);
  assert.equal(reload?.error, null);
});

test("a frozen capture's preparation runs on the page loaded again", async () => {
  let prepared = 0;
  await reveal([await refreshMark({ held: true, mode: null })], { prepare: async () => { prepared += 1; } });
  assert.equal(prepared, 1);
});

// A11-1046: the walk and the other probes have focused the page by now, so whatever the refresh before said, it is loaded again.
for (const [name, held, mode] of [["a refresh that was pressed", true, "browse"], ["one refused for want of the keyboard", false, null]] as const) {
  test(`after ${name} the reveal walk still loads the page again`, async () => {
    const { reload, loads } = await reveal([await refreshMark({ held, mode })]);
    assert.equal(loads, 1);
    assert.equal(reload?.reloaded, true);
  });
}

test("a reload that leaves the page empty is not walked, so no verdict reads the emptiness as the page's", async () => {
  const { verdict, skipped, reload } = await reveal([await refreshMark({ held: true, mode: null })], { empties: true });
  assert.equal(reload?.stayedEmpty, true);
  assert.equal(skipped, "emptyAfterReload");
  assert.equal(verdict, null);
});

test("a reload that fails is marked and the page is not asked, so nothing is read off the page as it was", async () => {
  const { names, reload, skipped, verdict } = await reveal([await refreshMark({ held: true, mode: null })], { navigateFails: true });
  assert.equal(reload?.error, "navigation failed");
  assert.equal(skipped, "reloadFailed");
  assert.equal(verdict, null);
  assert.deepEqual(names, []);
});

test("the reveal walk's reload is handed the capture's preparation, and the focus pass hands it over", async () => {
  const loadsWhenPrepared: number[] = [];
  await reveal([], { prepare: async () => { loadsWhenPrepared.push(page.loads); } });
  assert.deepEqual(loadsWhenPrepared, [1]);
  const probes = readFileSync(new URL("./capture-probes.ts", import.meta.url), "utf8");
  assert.ok(probes.includes("probeFocusReveal({ interaction, deadline, diag, prepare, loadBeforeEveryProbe })") && probes.includes("const { interaction, deadline, diag, prepare, loadBeforeEveryProbe } = ctx;"));
});
