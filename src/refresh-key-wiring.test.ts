/** `refreshBrowseBuffer` puts NVDA+F5 behind `pressRefreshKey` with our NVDA's mode and the page's reads (A11-943). */
import { afterAll, beforeAll, beforeEach, expect, rs, test } from "@rstest/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDiagnostics } from "./capture-pure.ts";
import { markWindowNavigatedByLogin, refreshBrowseBuffer, startScreenReader } from "./capture-setup.ts";

const world = rs.hoisted(() => ({ mode: "browse" as "browse" | null, origins: [1], keys: 0, settleReads: 0 }));

rs.mock("@guidepup/guidepup", () => ({ nvda: { keyboardCommands: {} }, windowsActivate: async () => undefined, windowsQuit: async () => undefined }));
rs.mock("./own-nvda/session.ts", () => ({
  ownNvdaSession: () => ({
    start: async () => {}, stop: async () => {}, beginCapture: () => {},
    keyboardCommands: { refreshBrowseDocument: {} },
    readingMode: { current: async () => world.mode, leaveFocusMode: async () => {} },
    perform: async () => { world.keys += 1; },
    spokenPhraseLog: async () => ["Refreshed"],
    getSettings: async () => null,
  }),
}));
rs.mock("./browser-session.ts", () => ({
  pageHoldsKeyboard: async () => true,
  bringPageToFront: async () => ({ ok: true }),
  documentOrigin: async () => (world.origins.length > 1 ? world.origins.shift()! : world.origins[0]!),
  structuralCensus: async () => { world.settleReads += 1; return { heading: 1, landmark: 1, link: 1, formControl: 1, graphic: 0 }; },
}));

const dir = mkdtempSync(join(tmpdir(), "own-nvda-"));
beforeAll(async () => {
  writeFileSync(join(dir, "nvda.exe"), "");
  rs.stubEnv("A11Y_OWN_NVDA_DIR", dir);
  await startScreenReader(createDiagnostics(), { reuse: true, backend: "own" });
  markWindowNavigatedByLogin(); // only a window that was already open has a buffer to refresh
});
afterAll(() => {
  rs.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { Object.assign(world, { mode: "browse", origins: [1], keys: 0, settleReads: 0 }); });

const refresh = async () => {
  const diag = createDiagnostics();
  const result = await refreshBrowseBuffer(diag);
  const marks = diag.entries.filter((entry) => String(entry.event).startsWith("browseBufferRefresh")) as unknown as Record<string, unknown>[];
  return { result, marks };
};

test("NVDA in no document mode: no NVDA+F5, and the mark is not one that reads as a refresh", { timeout: 30_000 }, async () => {
  world.mode = null;
  const { marks } = await refresh();
  expect(world.keys).toBe(0);
  expect(marks).toEqual([expect.objectContaining({ event: "browseBufferRefreshSkipped", pressed: false, documentReplaced: false, refreshed: false })]);
});

test("a key that replaced the document is marked, waited for and reported", { timeout: 30_000 }, async () => {
  world.origins = [1, 2];
  const { result, marks } = await refresh();
  expect(world.keys).toBe(1);
  expect(result).toEqual({ documentReplaced: true });
  expect(marks).toEqual([expect.objectContaining({ event: "browseBufferRefreshed", pressed: true, documentReplaced: true })]);
  expect(world.settleReads).toBeGreaterThan(0);
});
