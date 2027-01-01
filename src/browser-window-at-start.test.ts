// A11-910: a browser window that is not the page's, at the start, refuses the capture by name.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { createDiagnostics } from "./capture-pure.ts";
import { retakeFromForeignWindow, type ForegroundIo } from "./capture-setup.ts";
import { parseBrowserWindows } from "./desktop-dialogs.ts";
import { FAULT, faultCode } from "./capture-faults.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";

const PAGE = "Duluth Kitchen Co";
const RESTORE = "Restore pages";
const edgeWindow = (title: string, handle: string) => ({ title, owner: "msedge", handle });
const pageWindow = edgeWindow(PAGE, "7");
const restoreWindow = edgeWindow(RESTORE, "9");
const inFront = (window: ReturnType<typeof edgeWindow>) => ({ ...window, ok: true });

function desktop({ spoken = RESTORE, foreground = inFront(pageWindow), 
  windows = [pageWindow, restoreWindow] as (typeof pageWindow)[] | null } = {}) {
  const calls: string[] = [];
  const diag = createDiagnostics();
  const io: ForegroundIo = {
    documentTitle: async () => ({ title: PAGE, targetMatch: "matched", targetUrl: "", expectedUrl: "", candidates: 1 }),
    spokenTitle: async () => spoken,
    probeWindow: async () => foreground,
    browserWindows: async () => windows,
    minimise: async (handle) => { calls.push(`minimise ${handle}`); return true; },
    returnToPage: async () => { calls.push("return"); },
    restartScreenReader: async () => { calls.push("restart NVDA"); },
  };
  return { calls, diag, arrive: () => retakeFromForeignWindow(spoken, 1, diag, io) };
}

async function assertRefused({ arrive, calls }: ReturnType<typeof desktop>, named: RegExp) {
  await assert.rejects(arrive(), (error: Error) => {
    assert.equal(faultCode(error), FAULT.FOREIGN_WINDOW);
    assert.match(error.message, named);
    assert.equal(isLocallyRecoverable(error), false, "the same box does not take the page again");
    return true;
  });
  assert.deepEqual(calls, [], "nothing is minimised");
}

test("exam 7: the page's window is in front and NVDA names the restore window: refused at once, by name", async () => {
  const run = desktop();
  await assertRefused(run, /"Restore pages" \(msedge\), not the page "Duluth Kitchen Co"/);
  assert.deepEqual(run.diag.entries.filter((e) => e.event === "browserWindowAtStart").map((e) => [e.title, e.owner]),
    [[RESTORE, "msedge"]]);
});

test("another browser window holds the focus: refused at once, whatever NVDA calls it", async () => {
  const copilot = edgeWindow("Copilot", "4242");
  await assertRefused(desktop({ spoken: "New chat", foreground: inFront(copilot), windows: [pageWindow, copilot] }),
    /"Copilot" \(msedge\)/);
});

test("an untitled browser window in front is refused too", async () => {
  const bubble = edgeWindow("", "11");
  await assertRefused(desktop({ foreground: inFront(bubble), windows: [pageWindow, bubble] }), /"" \(msedge\)/);
});

test("the only window in front, under a title that is not yet the page's, keeps the minimise and retry", async () => {
  const late = edgeWindow("Loading", "7");
  const run = desktop({ spoken: "Signing in", foreground: inFront(late), windows: [late] });
  assert.equal(await run.arrive(), true);
  assert.deepEqual(run.calls, ["minimise 7", "return"]);
});

test("a title a live region put there is not refused: no window has it", async () => {
  const run = desktop({ spoken: "No search results", windows: [pageWindow] });
  assert.equal(await run.arrive(), false);
  assert.deepEqual(run.calls, []);
});

test("a window that is not the browser's is still minimised and asked again", async () => {
  const run = desktop({ spoken: "New notification", 
    foreground: inFront({ title: "New notification", owner: "ShellExperienceHost", handle: "55" }) });
  assert.equal(await run.arrive(), true);
  assert.deepEqual(run.calls, ["minimise 55", "return"]);
});

test("a window list that cannot be read refuses nothing", async () => {
  const run = desktop({ windows: null });
  assert.equal(await run.arrive(), false);
  assert.deepEqual(run.calls, []);
});

test("an incomplete window list is unreadable, a complete empty one is empty", () => {
  assert.equal(parseBrowserWindows("", "msedge"), null);
  assert.equal(parseBrowserWindows("7\tDuluth\r\n", "msedge"), null);
  assert.deepEqual(parseBrowserWindows("ENUMERATED\r\n", "msedge"), []);
  assert.deepEqual(parseBrowserWindows("7\tA\tB\r\n9\t\r\nENUMERATED\r\n", "msedge"),
    [edgeWindow("A\tB", "7"), edgeWindow("", "9")]);
});
