/**
 * A PAGE THAT FOCUSES AN EDITOR AS IT LOADS (A11-903, 18181), through the worker's own anchor and read, with our session
 * over a fake add-on. The fake answers in the order the key record of 18181 shows: the Escape reaches NVDA before the
 * document has taken focus, then the editor takes it and NVDA is in focus mode, with no mode sound. No NVDA runs here.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
beforeEach(() => standInTimers.useStandInClock());
afterEach(() => standInTimers.useRealClock());
import { afterAll, beforeAll, beforeEach, expect, rs, test, afterEach } from "@rstest/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { faultCode, FAULT } from "./capture-faults.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { anchorToTop, markWindowNavigatedByLogin, readWithRetry, refreshBrowseBuffer, startScreenReader } from "./capture-setup.ts";
import { buffer, FakeAddon, gesture, nvdaEvent, says, scriptDone, settled, speech, type Reply } from "./own-nvda/fake-addon.ts";
import * as lifecycle from "./own-nvda/lifecycle.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => ({ addon: null as unknown }));

rs.mock("./own-nvda/lifecycle.ts", () => ({ ...lifecycle, startOwnNvda: () => (world.addon as FakeAddon).start() }));
rs.mock("@guidepup/guidepup", () => ({
  nvda: { keyboardCommands: {}, stop: async () => undefined },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));

const PAGE = ["heading, level 1, Editor", "Write your post below.", "edit, multi line, Post body"];

/** NVDA on that page. `toggles` is whether `NVDA+space` leaves focus mode. */
function editorPage(addon: FakeAddon, { toggles = true } = {}) {
  let caret = 0;
  let focused = false;
  const editorTakesFocus: Reply[] = [speech(["edit", "multi line"], "event"), nvdaEvent("gainFocus"), { ...buffer("ready", 2), mode: "focus" }];
  const toggle = (): Reply[] => {
    const mode = addon.mode === "focus" && toggles ? "browse" : "focus";
    return [gesture, { ...scriptDone, mode }, settled];
  };
  return (key: string): Reply[] => {
    if (key === "nvda+space") return toggle();
    if (key === "escape" && !focused) {
      focused = true;
      return [gesture, scriptDone, settled, ...editorTakesFocus];
    }
    if (addon.mode === "focus") return says(["blank"]);
    if (key === "control+home") caret = 0;
    if (key === "downarrow") caret = Math.min(caret + 1, PAGE.length - 1);
    return says([PAGE[caret]!]);
  };
}

const dir = mkdtempSync(join(tmpdir(), "own-nvda-"));
beforeAll(() => {
  writeFileSync(join(dir, "nvda.exe"), "");
  rs.stubEnv("A11Y_OWN_NVDA_DIR", dir);
});
afterAll(() => {
  rs.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
let addon: FakeAddon;
// The add-on sends a heartbeat while NVDA is quiet. Without it the session is let go after 3 s of silence, which a clock
// that runs on can reach before the fake's answer has crossed its stream.
let heartbeat: ReturnType<typeof setInterval>;
beforeEach(() => {
  world.addon = addon = new FakeAddon();
  heartbeat = setInterval(() => addon.send({ type: "heartbeat" }), 500);
});
afterEach(() => clearInterval(heartbeat));

async function anchorAndRead() {
  const diag = createDiagnostics();
  await startScreenReader(diag, { backend: "own" });
  await anchorToTop();
  const read = () => readWithRetry({ steps: 20, navStrategy: "line", deadline: Date.now() + 120_000, diag, title: "Editor" });
  const marks = (name: string) => diag.entries.filter((entry) => entry.event === name);
  return { diag, read, marks };
}

const toggles = () => addon.keys.filter((key) => key === "nvda+space").length;

test("a page that focuses an editor on load is read in browse mode, on the first read", async () => {
  addon.reply = editorPage(addon);
  const { read, marks } = await anchorAndRead();
  expect(await read()).toEqual(PAGE);
  expect(marks("readMode")).toMatchObject([{ found: "focus", tries: 1, mode: "browse" }]);
  expect(marks("readThrough")).toHaveLength(1);
  expect(addon.keys.slice(0, 4)).toEqual(["escape", "control+home", "nvda+space", "control+home"]);
});

test("NVDA that stays in focus mode fails the capture by name, after three toggles", async () => {
  addon.reply = editorPage(addon, { toggles: false });
  const { read, marks } = await anchorAndRead();
  expect(faultCode(await read().catch((error: unknown) => error))).toBe(FAULT.OWN_NVDA_FOCUS_MODE);
  expect(toggles()).toBe(3);
  expect(marks("readMode")).toMatchObject([{ found: "focus", tries: 3, mode: "focus" }]);
  expect(addon.keys).not.toContain("downarrow");
});

test("a page NVDA is in browse mode on gets no toggle", async () => {
  addon.reply = (key) => says([key === "downarrow" ? "Some text" : "heading, level 1, Home"]);
  const { read, marks } = await anchorAndRead();
  await read();
  expect(toggles()).toBe(0);
  expect(marks("readMode")[0]).toMatchObject({ found: "browse", tries: 0, mode: "browse" });
});

test("no document to have a mode is marked, and the read goes on", { timeout: 30_000 }, async () => {
  addon.mode = null;
  addon.reply = (key) => says([key === "downarrow" ? "Some text" : "Dialog"]);
  const { read, marks } = await anchorAndRead();
  expect(await read()).toEqual(["Dialog", "Some text"]);
  expect(marks("readMode")[0]).toMatchObject({ found: null, tries: 0, mode: null });
});

test("in focus mode the buffer refresh is pressed as it is, as with guidepup: no toggle first", async () => {
  addon.mode = "focus";
  addon.reply = () => says(["line"]);
  const diag = createDiagnostics();
  await startScreenReader(diag, { backend: "own" });
  markWindowNavigatedByLogin(); // only a window that was already open has a buffer to refresh
  await refreshBrowseBuffer(diag);
  expect(addon.keys).toEqual(["nvda+f5"]);
});
