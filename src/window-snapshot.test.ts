// A11-990: the windows read at a capture that got no document. The script runs only on Windows; these prove the reading
// of what it prints.
import { describe, expect, test } from "@rstest/core";
import { parseWindowSnapshot, snapshotWindows, WINDOW_SNAPSHOT_SCRIPT, type WindowRecord } from "./window-snapshot.ts";

const window = (over: Partial<WindowRecord> = {}): WindowRecord => ({
  handle: "1", title: "Page", className: "Chrome_WidgetWin_1", owner: "msedge",
  rect: { left: -8, top: -8, right: 1928, bottom: 1040 }, minimised: false, maximised: true, cloaked: false, exStyle: 256,
  ...over,
});
const line = (kind: string, record: WindowRecord) => JSON.stringify({ kind, ...record });
const printed = (...lines: string[]) => [...lines, "A11Y-WINDOWS-END", ""].join("\r\n");

describe("the window snapshot", () => {
  test("a window over the browser is first, and the browser behind it keeps its rectangle", () => {
    const cover = window({ handle: "2", title: "Setup", owner: "other", exStyle: 8 });
    const browser = window({ maximised: false });
    expect(parseWindowSnapshot(printed(line("foreground", cover), line("window", cover), line("window", browser))))
      .toEqual({ ok: true, foreground: cover, windows: [cover, browser] });
  });

  test("a minimised window and a cloaked one are told from one on screen", () => {
    const minimised = window({ minimised: true, rect: { left: -32000, top: -32000, right: -31840, bottom: -31972 } });
    const cloaked = window({ handle: "3", cloaked: true });
    const unsaid = window({ handle: "4", cloaked: null, rect: null });
    const read = parseWindowSnapshot(printed(line("window", minimised), line("window", cloaked), line("window", unsaid)));
    expect(read).toEqual({ ok: true, foreground: null, windows: [minimised, cloaked, unsaid] });
  });

  test("a title with a line break or the closing line in it stays one window", () => {
    const hostile = window({ title: "a\r\nA11Y-WINDOWS-END" });
    expect(parseWindowSnapshot(printed(line("window", hostile)))).toMatchObject({ ok: true, windows: [hostile] });
  });

  test("an empty list is not a failed one", async () => {
    expect(parseWindowSnapshot(printed())).toEqual({ ok: true, foreground: null, windows: [] });
    expect(parseWindowSnapshot(line("window", window()))).toEqual({ ok: false, reason: "the window list did not finish" });
    expect(parseWindowSnapshot(printed("{broken"))).toEqual({ ok: false, reason: "a line of the window list could not be read" });
    expect(await snapshotWindows(async () => ({ ok: false, reason: "timed out after 8000ms", stdout: "" })))
      .toEqual({ ok: false, reason: "timed out after 8000ms" });
  });

  test("the script's output is read", async () => {
    let asked = "";
    const read = await snapshotWindows(async (command) => { asked = command; return { ok: true, stdout: printed(line("window", window())) }; });
    expect(asked).toBe(WINDOW_SNAPSHOT_SCRIPT);
    expect(read).toMatchObject({ ok: true, windows: [{ owner: "msedge" }] });
  });
});
