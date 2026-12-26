/**
 * A11-997: a first NVDA+F5 that reached the browser is asked for again before the first sweep. THE REAL PROBE SEQUENCE, the
 * real `refreshBrowseBuffer` and the real browse-mode check, over a fake NVDA (`createNvdaModeModel`) and a fake page. It
 * asserts nothing about what a real NVDA speaks or rebuilds.
 */
import { afterAll, beforeAll, beforeEach, expect, rs, test } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { runProbeSequence } from "./capture-probes.ts";
import { markWindowNavigatedByLogin, refreshBrowseBuffer, startScreenReader } from "./capture-setup.ts";
import { FOCUS_DESCRIPTOR_EXPRESSION } from "./browse-mode-guard.ts";
import { refreshBeforeSweeps, refreshNotConfirmed } from "./refresh-before-sweeps.ts";
import { createNvdaModeModel } from "./fixtures/nvda-mode-model.ts";

const world = rs.hoisted(() => {
  // A port nothing listens on, so a browser read this file does not stub fails at once rather than finding a browser.
  process.env.A11Y_CDP_PORT = "1";
  return {
    model: null as null | ReturnType<typeof import("./fixtures/nvda-mode-model.ts").createNvdaModeModel>,
    focus: "body" as "body" | "field",
    /** The field takes the focus again after a blur. */
    fieldKeepsFocus: false,
    keys: [] as string[],
    log: [] as string[],
    origin: 1,
    /** NVDA+F5 replaces the document even where NVDA takes it. */
    keyReplaces: false,
    /** What NVDA says to NVDA+F5 in browse mode, during the key and then during each listen. */
    answer: ["Refreshed"] as string[],
    said: [] as string[],
    frame: null as string | null,
    dialog: false,
    keyboard: true,
    installs: [] as string[],
  };
});

/** A page's focus on a field puts NVDA in focus mode. */
const focusField = () => { world.focus = "field"; world.model!.focusEditable(); };

rs.mock("@guidepup/guidepup", () => {
  const hear = () => world.log.push(world.said.shift() ?? "");
  return {
    windowsActivate: async () => undefined,
    windowsQuit: async () => undefined,
    nvda: {
      keyboardCommands: { refreshBrowseDocument: { name: "refresh" }, moveToContainingBrowseModeDocument: { name: "leaveEmbedded" } },
      start: async () => {}, stop: async () => {},
      press: async (key: string) => { world.keys.push(key); if (key === "Escape") world.model!.escape(); },
      perform: async (command: { name?: string }) => {
        if (!command.name) return hear(); // the command with no key: a listen
        world.keys.push(command.name);
        if (command.name !== "refresh") return;
        const inBrowseMode = !world.model!.inFocusMode();
        // In focus mode NVDA has no script for the key: the browser takes it, and nothing is said.
        if (inBrowseMode) world.said = [...world.answer];
        if (inBrowseMode && world.keyReplaces) { world.origin += 1; focusField(); }
        hear();
      },
      spokenPhraseLog: async () => [...world.log],
      lastSpokenPhrase: async () => world.log.at(-1) ?? "",
      type: async () => {}, act: async () => {}, next: async () => {}, itemText: async () => "",
      clearSpokenPhraseLog: async () => {}, clearItemTextLog: async () => {},
    },
  };
});
rs.mock("./browser-session.ts", () => ({
  FOCUS_RESTORE_EXPRESSION: "restore-focus",
  openPageSession: () => ({
    evaluate: async (expression: string) => {
      if (expression === FOCUS_DESCRIPTOR_EXPRESSION) {
        return { hasFocus: world.keyboard, crossOrigin: false, tag: world.focus === "field" ? "input" : "body", type: world.focus === "field" ? "search" : "", role: "", editable: false };
      }
      if (expression === "restore-focus" && !world.fieldKeepsFocus) world.focus = "body";
      return null;
    },
    send: async () => ({}), onEvent: () => undefined, close: () => undefined,
  }),
  pageHoldsKeyboard: async () => true,
  bringPageToFront: async () => ({ ok: true }),
  documentOrigin: async () => world.origin,
  structuralCensus: async () => ({ heading: 1, landmark: 1, link: 1, formControl: 1, graphic: 0 }),
  domCensus: async () => ({ heading: 1, focusFrame: world.frame }),
  restoreTopDocumentFocus: async () => ({ blurred: true }),
  readOpenDialog: async () => ({ open: world.dialog, name: world.dialog ? "consent" : null }),
  installFocusEventLog: async () => { world.installs.push("listener"); return { installed: true }; },
  installDialogWatch: async () => { world.installs.push("dialogWatch"); return { installed: true }; },
}));

beforeAll(async () => {
  await startScreenReader(createDiagnostics(), { reuse: false, backend: "guidepup" });
  markWindowNavigatedByLogin(); // only a window that was already open has a buffer to refresh
});
beforeEach(() => {
  Object.assign(world, {
    model: createNvdaModeModel(), focus: "body", fieldKeepsFocus: false, keys: [], log: [], origin: 1, keyReplaces: false,
    answer: ["Refreshed"], said: [], frame: null, dialog: false, keyboard: true, installs: [],
  });
});
afterAll(() => { rs.restoreAllMocks(); });

type Mark = { event: string; [key: string]: unknown };

/** The first refresh as `capture-core.ts` makes it, then the probes, to the first sweep. */
async function capture({ searchFieldFocused = false, earlyListener = false, dialogAtStart = false, before = () => {} } = {}) {
  if (searchFieldFocused) focusField();
  const diag = createDiagnostics();
  if (dialogAtStart) diag.mark("dialogAtStart", { open: true, name: "consent" });
  if (earlyListener) diag.mark("focusEventListenerEarlyInstall", { installed: true });
  await refreshBrowseBuffer(diag);
  const readFrom = world.keys.length;
  before();
  let sweptFrom = 0;
  const runSweep = async () => { sweptFrom = world.keys.length; diag.mark("sweep", {}); };
  await runProbeSequence({ probeOrder: undefined, diag, runSweep, runFocus: async () => {} });
  const marks = diag.entries as unknown as Mark[];
  const beforeSweep = marks.slice(0, marks.findIndex((mark) => mark.event === "sweep"));
  const bufferMarks = beforeSweep.filter((mark) => mark.event.startsWith("browseBuffer"));
  return { marks, bufferMarks, last: bufferMarks.at(-1)!, firstKeys: world.keys.slice(0, readFrom), keys: world.keys.slice(readFrom, sweptFrom) };
}

const TIMEOUT = { timeout: 30_000 };

test("a page that focuses its search field ends with a confirmed refresh before the first sweep", TIMEOUT, async () => {
  const { bufferMarks, last, firstKeys, keys } = await capture({ searchFieldFocused: true });
  expect(bufferMarks[0]).toMatchObject({ event: "browseBufferRefreshed", refreshed: false });
  expect(last).toMatchObject({ event: "browseBufferRefreshed", refreshed: true, documentReplaced: false, where: "beforeFirstSweep", ready: true });
  expect(refreshNotConfirmed(bufferMarks)).toBe(false);
  // The start of the read-through is as it was: the one key, pressed in the mode NVDA was in. The second goes after Escape.
  expect(firstKeys).toEqual(["refresh"]);
  expect(keys).toEqual(["Escape", "refresh", "Control+End"]);
});

test("a confirmed first refresh gets no second key", TIMEOUT, async () => {
  const { bufferMarks, keys } = await capture();
  expect(bufferMarks).toHaveLength(1);
  expect(bufferMarks[0]).toMatchObject({ refreshed: true });
  expect(keys).toEqual(["Control+End"]);
});

test("browse mode not established: no key, and a skipped mark with its reason", TIMEOUT, async () => {
  world.fieldKeepsFocus = true;
  const { last, keys } = await capture({ searchFieldFocused: true });
  expect(keys).not.toContain("refresh");
  expect(last).toMatchObject({ event: "browseBufferRefreshSkipped", where: "beforeFirstSweep", pressed: false, why: "browse mode is not established" });
});

test("an Escape held for the start dialog: no key, though the field has let the focus go", TIMEOUT, async () => {
  world.dialog = true;
  const { last, keys } = await capture({ searchFieldFocused: true, dialogAtStart: true });
  expect(keys).toEqual(["Control+End"]);
  expect(last).toMatchObject({ event: "browseBufferRefreshSkipped", where: "beforeFirstSweep", why: "browse mode is not established" });
});

test("\"Refreshed\" as a later phrase, after an announced load, confirms", TIMEOUT, async () => {
  world.answer = ["Loading document...", "still busy", "Refreshed"];
  const { last } = await capture({ searchFieldFocused: true });
  expect(last).toMatchObject({ refreshed: true, where: "beforeFirstSweep" });
});

test("a \"Refreshed\" said before the key does not confirm it", TIMEOUT, async () => {
  world.answer = [""];
  const { last, keys } = await capture({ searchFieldFocused: true, before: () => { world.log.push("Refreshed"); } });
  expect(keys).toContain("refresh");
  expect(last).toMatchObject({ event: "browseBufferRefreshed", pressed: true, refreshed: false, ready: null });
});

test("a key that replaced the document: both listeners again, the focus left again, and not confirmed", TIMEOUT, async () => {
  world.keyReplaces = true;
  const { marks, last, keys } = await capture({ searchFieldFocused: true, earlyListener: true });
  expect(last).toMatchObject({ documentReplaced: true, where: "beforeFirstSweep" });
  expect(refreshNotConfirmed(marks)).toBe(true);
  expect(marks.filter((mark) => mark.event === "pageSettled").length).toBeGreaterThan(0);
  expect(world.installs).toEqual(["listener", "dialogWatch"]);
  expect(keys).toEqual(["Escape", "refresh", "Escape", "Control+End"]);
});

test("with no early focus listener, only the dialog watch is installed again", TIMEOUT, async () => {
  world.keyReplaces = true;
  await capture({ searchFieldFocused: true });
  expect(world.installs).toEqual(["dialogWatch"]);
});

test("where focus was restored out of a frame, the buffer is asked for again there too", TIMEOUT, async () => {
  world.frame = "iframe chat";
  const { marks, last, keys } = await capture({ searchFieldFocused: true });
  expect(marks.some((mark) => mark.event === "focusRestore" && mark.attempted === true)).toBe(true);
  expect(last).toMatchObject({ refreshed: true, where: "beforeFirstSweep" });
  expect(keys.indexOf("refresh")).toBeLessThan(keys.lastIndexOf("Control+End"));
});

test("in that restore, a confirmed first refresh gets no second key and no second anchor", TIMEOUT, async () => {
  world.frame = "iframe chat";
  const { marks, keys } = await capture();
  expect(keys).not.toContain("refresh");
  expect(marks.filter((mark) => mark.event === "caretAnchored")).toEqual([]);
});

test("in that restore, a page without the keyboard gets no second key", TIMEOUT, async () => {
  world.frame = "iframe chat";
  const { keys } = await capture({ searchFieldFocused: true, before: () => { world.keyboard = false; } });
  expect(keys).not.toContain("refresh");
  expect(keys).not.toContain("Control+End");
});

test("a window that was never navigated, or a capture with no mark, was due no refresh", () => {
  expect(refreshNotConfirmed([{ event: "browseBufferFresh" }])).toBe(false);
  expect(refreshNotConfirmed([{ event: "documentReady" }])).toBe(false);
});

test("a first refresh that was skipped, failed or could not tell about the document is not confirmed", () => {
  for (const mark of [
    { event: "browseBufferRefreshSkipped" }, { event: "browseBufferRefreshFailed" },
    { event: "browseBufferRefreshed", refreshed: true, documentReplaced: null },
  ]) expect(refreshNotConfirmed([mark])).toBe(true);
});

test("a key after which the document could not be told apart installs nothing again", async () => {
  let installed = 0;
  const replaced = await refreshBeforeSweeps({
    entries: [{ event: "browseBufferRefreshFailed" }], browseModeEstablished: true, mark: () => {},
    refresh: async () => ({ documentReplaced: null }), reinstallListeners: async () => { installed += 1; },
  });
  expect({ replaced, installed }).toEqual({ replaced: false, installed: 0 });
});
