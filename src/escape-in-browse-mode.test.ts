/**
 * A11-1243: a housekeeping Escape is held from an NVDA that says it is in browse mode, where NVDA sends the key on to the
 * page (18511 pauses every video on it). The hold's rule, and then a capture: the worker's own anchor, gate and read with
 * our session over a fake add-on. No NVDA runs here.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, rs, test } from "@rstest/core";

import { captureWithNvda } from "./capture-core.ts";
import * as capturePure from "./capture-pure.ts" with { rstest: "importActual" };
import * as actualSetup from "./capture-setup.ts" with { rstest: "importActual" };
import { FakeAddon, says } from "./own-nvda/fake-addon.ts";
import * as lifecycle from "./own-nvda/lifecycle.ts" with { rstest: "importActual" };
import type { dialogAtStartFrom} from "./pre-walk-dialog-state.ts";
import { escapeHoldFor } from "./pre-walk-dialog-state.ts";
import type { BrowseModeHoldReads } from "./pre-walk-dialog-state.types.ts";

const world = rs.hoisted(() => ({
  addon: null as unknown,
  isFieldFocused: false,
  hasModalOpened: false,
}));

rs.mock("./own-nvda/lifecycle.ts", () => ({ ...lifecycle, startOwnNvda: () => (world.addon as FakeAddon).start() }));
rs.mock("@guidepup/guidepup", () => ({
  nvda: { keyboardCommands: {}, stop: async () => undefined },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));
rs.mock("./capture-setup.ts", () => ({
  ...actualSetup,
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async (...parameters: Parameters<typeof actualSetup.openPage>) => { await parameters[2]?.beforeBrowser?.(); return {}; },
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async () => undefined,
  focusBrowserWindow: async () => undefined,
  ensureSpeechChannel: async () => undefined,
  resetSpeechLogs: async () => undefined,
  waitForDocument: async (diag: Parameters<typeof actualSetup.waitForDocument>[0]) => { diag.mark("documentReady", { ok: true }); return "Title"; },
  markDocumentFocus: async () => undefined,
  markBufferQuiet: async () => ({ modalOpened: world.hasModalOpened }),
  refreshBrowseBuffer: async () => undefined,
  recordStartupHealth: async () => undefined,
  requestedPageTitle: async () => null,
  failIfBrowserLost: async () => undefined,
  stopAndCleanup: async () => undefined,
  get nvda() { return actualSetup.nvda; },
}));
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("./capture-pure.ts", () => ({
  ...capturePure, failIfScreenReaderIsMute: () => undefined, failIfCaptureIsOnWrongWindow: () => undefined,
  failIfReadOnlyBlank: () => undefined, screenReaderWasSilentAtStart: () => false,
}));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("./read-through-uia.ts", () => ({ failIfReadThroughUia: () => undefined }));
rs.mock("./page-not-read.ts", () => ({ failIfPageNotRead: async () => undefined }));
rs.mock("./ended-on-error-page.ts", () => ({ failIfEndedOnErrorPage: async () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async () => ({ structure: {}, interaction: {}, media: null, formInputs: null, observed: {} }),
}));
rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
  viewportMeasure: async () => ({}), endCaptureUrls: () => undefined, lastResolvedPageUrl: () => null,
  currentPageUrl: async () => "http://127.0.0.1/", tabbableCount: async () => 1,
  readOpenDialog: async () => ({ open: false, name: null }),
  openPageSession: () => ({
    evaluate: async () => ({ hasFocus: true, crossOrigin: false, tag: world.isFieldFocused ? "input" : "body", type: world.isFieldFocused ? "text" : "", role: "", editable: false }),
    close: () => undefined,
  }),
  installFocusEventLog: async () => undefined, installDocumentWatches: async () => ({ installed: true }),
  collectDialogWatch: async () => ({ entries: [], frames: null }), readPageContent: async () => null,
  readLiveTextSnapshot: async () => null,
}));

const directory = mkdtempSync(join(tmpdir(), "own-nvda-"));
beforeAll(() => {
  writeFileSync(join(directory, "nvda.exe"), "");
  rs.stubEnv("A11Y_OWN_NVDA_DIR", directory);
});
afterAll(() => {
  rs.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});
const fake = () => world.addon as FakeAddon;
const heartbeat = new Set<ReturnType<typeof setInterval>>();
beforeEach(() => {
  const addon = new FakeAddon();
  Object.assign(world, { addon, isFieldFocused: false, hasModalOpened: false });
  heartbeat.add(setInterval(() => addon.send({ type: "heartbeat" }), 500));
});
afterEach(() => heartbeat.forEach((timer) => clearInterval(timer)));

const answering = (downArrow: string, otherwise: string) => (key: string) => says([key === "downarrow" ? downArrow : otherwise]);
const HOME = "heading, level 1, Home";

/** One capture that starts in focus mode, where the page does not hear an Escape, in the world `at` describes. */
async function captureFromFocusMode(at: Pick<typeof world, "isFieldFocused" | "hasModalOpened">) {
  Object.assign(world, at);
  fake().mode = "focus";
  const read = answering("Some text", HOME);
  fake().reply = (key) => {
    if (key === "escape" || key === "nvda+space") fake().mode = "browse";
    return read(key);
  };
  return capture();
}

/** One capture, the keys it sent, and its `escapeHeld` marks. */
async function capture() {
  const result = await captureWithNvda("http://127.0.0.1/", { screenReaderBackend: "own", steps: 3 });
  const marks = result.diagnostics as Parameters<typeof dialogAtStartFrom>[0];
  return { keys: fake().keys, held: marks.filter((mark) => mark.event === "escapeHeld") };
}

describe("a capture by our NVDA", () => {
  test("in browse mode sends the page no Escape, from the document gate to the end of the read-through", async () => {
    fake().reply = answering("Some text", HOME);
    const { keys, held } = await capture();
    expect(keys).toContain("downarrow");
    expect(keys).not.toContain("escape");
    expect(keys[0]).toBe("control+home");
    expect(held).toMatchObject([{ where: "firstAnchor", escapeHeldInBrowseMode: true }]);
  });

  test("holds the Escape of the re-read's recovery anchor too", async () => {
    fake().reply = answering("blank", "blank");
    const { keys, held } = await capture();
    expect(keys).not.toContain("escape");
    expect(held.map((mark) => mark.where)).toEqual(["firstAnchor", "readThroughRetry"]);
  });

  test("with a field focused on load, in focus mode, sends the Escape as before", async () => {
    world.isFieldFocused = true;
    fake().mode = "focus";
    const read = answering("Some text", "edit");
    fake().reply = (key) => {
      if (key === "escape") fake().mode = "browse";
      return read(key);
    };
    const { keys, held } = await capture();
    expect(keys.slice(0, 2)).toEqual(["escape", "control+home"]);
    expect(held).toEqual([]);
  });

  test("with a modal that opened while it waited for the buffer, holds in browse mode even when focus types", async () => {
    Object.assign(world, { isFieldFocused: true, hasModalOpened: true });
    fake().reply = answering("Some text", HOME);
    const { keys, held } = await capture();
    expect(keys).not.toContain("escape");
    expect(held).toMatchObject([{ where: "firstAnchor", escapeHeldInBrowseMode: true }]);
  });

  test("in focus mode with no modal, presses the first anchor's Escape though focus reads clear", async () => {
    const { keys, held } = await captureFromFocusMode({ isFieldFocused: false, hasModalOpened: false });
    expect(keys[0]).toBe("escape");
    expect(held).toEqual([]);
  });

  test("in focus mode with a modal from the wait and a field focused, presses the Escape", async () => {
    const { keys, held } = await captureFromFocusMode({ isFieldFocused: true, hasModalOpened: true });
    expect(keys[0]).toBe("escape");
    expect(held).toEqual([]);
  });

  test("in focus mode with a modal from the wait and focus clear, holds for that dialog", async () => {
    const { keys, held } = await captureFromFocusMode({ isFieldFocused: false, hasModalOpened: true });
    expect(keys[0]).toBe("control+home");
    expect(held).toMatchObject([{ where: "firstAnchor", escapeHeldForDialogOfTheWait: true }]);
  });
});

const dialog = (name: string | null) => ({ open: name !== null, name });
const answers = (mode: "browse" | "focus" | null) => async () => mode;
const unreadable = async () => { throw new Error("no document"); };

/** One Escape at a hold asking `current`, over a page with the modal `openNow` that began with `atStart`; `closesProbeModal` as the walk sets it. */
async function press(current: BrowseModeHoldReads["current"], { closesProbeModal = false, atStart = null as string | null, openNow = null as string | null } = {}) {
  const marks = rs.fn();
  const send = rs.fn(async () => undefined);
  const hold = escapeHoldFor(
    [{ event: "dialogAtStart", ...dialog(atStart) }],
    { readOpen: async () => dialog(openNow), readFocus: "anyFocus", browse: { current, closesProbeModal } },
    marks,
  );
  await hold.pressUnlessHeld(send);
  return { pressed: send.mock.calls.length, marks: marks.mock.calls.map(([fields]) => fields), held: hold.held() };
}

describe("the hold", () => {
  test("holds in browse mode, says so, and counts nothing as a dialog hold", async () => {
    expect(await press(answers("browse"))).toEqual({ pressed: 0, marks: [{ escapeHeldInBrowseMode: true }], held: 0 });
  });

  test("presses in focus mode, with no mode, when the mode cannot be read, and from a backend that cannot say", async () => {
    for (const mode of [answers("focus"), answers(null), unreadable, undefined]) {
      expect(await press(mode)).toMatchObject({ pressed: 1, marks: [] });
    }
  });

  test("after the read-through's start, a modal a probe opened is still closed, and the start's own is held", async () => {
    const walk = { closesProbeModal: true };
    const pressed = async (options: Parameters<typeof press>[1]) => {
      const result = await press(answers("browse"), { ...walk, ...options });
      return result.pressed;
    };
    expect(await pressed({ openNow: "probe" })).toBe(1);
    expect(await pressed({ atStart: "banner", openNow: "probe" })).toBe(1);
    expect(await pressed({})).toBe(0);
    expect(await pressed({ atStart: "banner", openNow: "banner" })).toBe(0);
  });

  test("the first anchor holds whatever modal is open: no probe has run", async () => {
    expect(await press(answers("browse"), { openNow: "late" })).toMatchObject({ pressed: 0 });
  });
});
