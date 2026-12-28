// `capture-setup.ts` points `nvda` at the backend a capture asks for (A11-814, step 6), stopping the other one first.
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
beforeEach(() => standInTimers.useStandInClock());
afterEach(() => standInTimers.useRealClock());
import { afterAll, beforeAll, expect, rs, test, afterEach, beforeEach } from "@rstest/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiagnostics } from "./capture-pure.ts";
import { markWindowNavigatedByLogin, nvda, refreshBrowseBuffer, startScreenReader, warmUpScreenReader } from "./capture-setup.ts";

const calls = rs.hoisted(() => [] as string[]);

rs.mock("@guidepup/guidepup", () => ({
  nvda: { keyboardCommands: {}, start: async () => { calls.push("guidepup start"); }, stop: async () => { calls.push("guidepup stop"); } },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));
rs.mock("./own-nvda/session.ts", () => ({
  ownNvdaSession: () => ({
    start: async () => { calls.push("own start"); },
    stop: async () => { calls.push("own stop"); },
    beginCapture: () => {},
    keyboardCommands: { refreshBrowseDocument: {} },
    // A page that takes longer to reload its buffer than the one key's 6 s, and less than the page budget.
    perform: () => new Promise((resolve) => setTimeout(resolve, 6_200)),
    spokenPhraseLog: async () => [],
    getSettings: async () => null,
  }),
}));

const dir = mkdtempSync(join(tmpdir(), "own-nvda-"));
beforeAll(() => {
  writeFileSync(join(dir, "nvda.exe"), "");
  rs.stubEnv("A11Y_OWN_NVDA_DIR", dir);
});
afterAll(() => {
  rs.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("each backend is stopped before the other starts, and a restart mid-capture stays on the capture's own", async () => {
  const diag = createDiagnostics();
  await startScreenReader(diag, { backend: "guidepup" });
  await startScreenReader(diag, { backend: "own" });
  await startScreenReader(diag); // the mute-channel restart names no backend
  await startScreenReader(diag, { backend: "guidepup" });
  expect(calls).toEqual(["guidepup start", "guidepup stop", "own start", "own stop", "own start", "own stop", "guidepup start"]);
  expect(nvda).toHaveProperty("getSettings");
});

test("a warm-up beside a capture leaves the capture's NVDA running", async () => {
  await startScreenReader(createDiagnostics(), { backend: "own" });
  calls.length = 0;
  expect((await warmUpScreenReader()).ok).toBe(true);
  expect(calls).toEqual([]);
});

test("our NVDA's buffer refresh is given the page budget, not one key's", { timeout: 30_000 }, async () => {
  const diag = createDiagnostics();
  await startScreenReader(diag, { backend: "own" });
  markWindowNavigatedByLogin(); // only a window that was already open has a buffer to refresh
  await refreshBrowseBuffer(diag);
  expect(diag.entries.map((entry) => entry.event)).toContain("browseBufferRefreshed");
});
