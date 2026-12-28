// A11-903: THE DIALOG LOG OUTLIVES THE ROUTE-CHANGE PROBE'S LINK. The real `probeRouteChange` and the real browser-session (CDP) over a real
// Chromium: a page with an open dialog, and a link that loads another document, which takes the page's dialog watch with it. Only the
// screen reader is stubbed: its activation is a click through CDP.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as the A11-737 tests do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { rs } from "@rstest/core";
// A11-1086: the probe's own waits run on the stand-in clock.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));

import { collectDialogWatch, installDialogWatch } from "./browser-session.ts";
import { probeRouteChange } from "./capture-probes.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { connect, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 30_000 + (process.pid % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  const state = { port, activate: async () => {}, log: [] as string[] };
  const nvda = {
    keyboardCommands: { moveToNextLink: "link", moveToNextHeading: "heading", activate: "activate" },
    press: async (key: string) => { if (key === "Enter") await state.activate(); },
    act: async () => state.activate(),
    perform: async (command: string) => {
      if (command === "activate") await state.activate();
      else state.log.push(command === "link" ? "About, link" : "Shop, heading, level 1");
    },
    lastSpokenPhrase: async () => state.log.at(-1) ?? "",
    spokenPhraseLog: async () => [...state.log],
  };
  return { state, nvda };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: world.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => undefined,
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  refreshBrowseBuffer: async () => undefined,
  reportedTitle: async () => "Shop",
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

const PAGES: Record<string, string> = {
  "/": "<title>Shop</title><a href=/about>About</a><div role=dialog aria-label='Join our list'>Sign up</div>",
  "/about": "<title>About</title><h1>About</h1>",
};

test("dialogEvents keeps what the page showed before the link loaded a new document", { skip: SKIP, timeout: 90_000 }, async () => {
  const server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(PAGES[req.url ?? "/"] ?? ""); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await launch("about:blank", world.state.port);
  try {
    const cdp = await connect(world.state.port);
    await cdp.send("Page.enable");
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
    await until("the page to load", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete");
    world.state.activate = async () => {
      await cdp.evaluate("document.querySelector('a').click()");
      await until("the next document", 10_000, async () => (await cdp.evaluate("document.title + document.readyState")) === "Aboutcomplete");
    };
    assert.equal((await installDialogWatch()).installed, true);
    const diag = createDiagnostics();
    standInTimers.useStandInClock("real-pace");
    await standInTimers.advanceUntil(probeRouteChange({ interaction: { sweepLog: [], stateChanges: [], formChanges: [] }, deadline: Date.now() + 60_000, diag }), 100);
    standInTimers.useRealClock();
    assert.equal(await cdp.evaluate("document.title"), "About", "the probe's link was followed");
    const { entries } = await collectDialogWatch();
    assert.deepEqual(entries?.map((entry) => [entry.kind, entry.name]), [["opened", "Join our list"]]);
    cdp.close();
  } finally {
    standInTimers.useRealClock();
    await browser.stop();
    server.closeAllConnections();
    server.close();
  }
});
