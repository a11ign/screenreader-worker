/** A11-801: a kept NVDA that names the taskbar while the page's window is in front is replaced, once, on evidence. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { createDiagnostics } from "./capture-pure.ts";
import { retakeFromForeignWindow, type ForegroundIo } from "./capture-setup.ts";

const PAGE = "Apply for a passport";
const pageWindow = { title: `${PAGE} - Microsoft Edge`, owner: "msedge", handle: "7", ok: true };

function desktop(spoken: string[], over: { title?: string; window?: typeof pageWindow } = {}) {
  const calls: string[] = [];
  const io: ForegroundIo = {
    documentTitle: async () => ({ title: over.title ?? PAGE, targetMatch: "matched", targetUrl: "", expectedUrl: "", candidates: 1 }),
    spokenTitle: async () => spoken[0] ?? "",
    probeWindow: async () => { calls.push("probe"); return over.window ?? pageWindow; },
    browserWindows: async () => [pageWindow],
    minimise: async (handle) => { calls.push(`minimise ${handle}`); return true; },
    returnToPage: async () => { calls.push("return"); },
    restartScreenReader: async () => { calls.push("restart NVDA"); },
  };
  return { io, calls, diag: createDiagnostics() };
}

for (const shell of ["Taskbar", "Program Manager"]) {
  test(`"${shell}" spoken with the page's window in front starts a fresh NVDA and asks again`, async () => {
    const { io, calls, diag } = desktop([shell]);
    assert.equal(await retakeFromForeignWindow(shell, 1, diag, io), true);
    assert.deepEqual(calls, ["probe", "restart NVDA", "return"]);
    const mark = diag.entries.find((e) => e.event === "staleScreenReader");
    assert.equal(mark?.spokenTitle, shell);
    assert.deepEqual(mark?.foreground, { title: pageWindow.title, owner: "msedge", ok: true }, "the probe's own answer is on the mark");
    assert.equal(diag.entries.some((e) => e.event === "foreignWindow"), false, "it is not a foreign window");
  });
}

test("a shell-like title that is the page's own title restarts nothing", async () => {
  const { io, calls, diag } = desktop(["Taskbar"], { title: "Taskbar", window: { ...pageWindow, title: "Taskbar - Microsoft Edge" } });
  assert.equal(await retakeFromForeignWindow("Taskbar", 1, diag, io), false);
  assert.deepEqual(calls, []);
});

test("a page's name that is not a shell window's restarts nothing", async () => {
  const { io, calls, diag } = desktop(["No search results"]);
  assert.equal(await retakeFromForeignWindow("No search results", 1, diag, io), false);
  assert.deepEqual(calls, ["probe"]);
});

test("a fresh NVDA that is still stale is restarted once only", async () => {
  const { io, calls, diag } = desktop(["Taskbar"]);
  assert.equal(await retakeFromForeignWindow("Taskbar", 1, diag, io), true);
  assert.equal(await retakeFromForeignWindow("Taskbar", 2, diag, io), false, "today's failure path stands");
  assert.equal(calls.filter((c) => c === "restart NVDA").length, 1);
  assert.equal(diag.entries.filter((e) => e.event === "staleScreenReader").length, 1);
});

test("the last attempt is not restarted: nothing would ask again", async () => {
  const { io, calls, diag } = desktop(["Taskbar"]);
  assert.equal(await retakeFromForeignWindow("Taskbar", 3, diag, io), false);
  assert.equal(calls.includes("restart NVDA"), false);
});

test("a title that moved while it was compared is not evidence of a stale NVDA", async () => {
  const { io, calls, diag } = desktop(["Taskbar"]);
  let n = 0;
  io.documentTitle = async () => ({ title: `${PAGE} ${n++}`, targetMatch: "matched", targetUrl: "", expectedUrl: "", candidates: 1 });
  assert.equal(await retakeFromForeignWindow("Taskbar", 1, diag, io), false);
  assert.equal(calls.includes("restart NVDA"), false);
});

test("another window in front is still minimised, not mistaken for a stale NVDA", async () => {
  const { io, calls, diag } = desktop(["Copilot"], { window: { title: "Copilot", owner: "ShellExperienceHost", handle: "4242", ok: true } });
  assert.equal(await retakeFromForeignWindow("Copilot", 1, diag, io), true);
  assert.deepEqual(calls, ["probe", "minimise 4242", "return"]);
});

test("a probe that could not read the foreground is not evidence of a stale NVDA", async () => {
  for (const unread of [{ ...pageWindow, ok: false }, { ...pageWindow, title: "" }]) {
    const { io, calls, diag } = desktop(["Taskbar"], { window: unread });
    assert.equal(await retakeFromForeignWindow("Taskbar", 1, diag, io), false);
    assert.equal(calls.includes("restart NVDA"), false);
  }
});

test("no foreign window and no shell title costs no second title read, and a failing read restarts nothing", async () => {
  const { io, calls, diag } = desktop(["No search results"]);
  let reads = 0;
  const read = io.documentTitle;
  io.documentTitle = async () => { reads += 1; return read(); };
  assert.equal(await retakeFromForeignWindow("No search results", 1, diag, io), false);
  assert.equal(reads, 1);
  const failing = desktop(["Taskbar"]);
  let n = 0;
  const first = failing.io.documentTitle;
  failing.io.documentTitle = async () => { if (n++ > 0) throw new Error("cdp gone"); return first(); };
  assert.equal(await retakeFromForeignWindow("Taskbar", 1, failing.diag, failing.io), false);
  assert.equal(failing.calls.includes("restart NVDA"), false);
  assert.equal(calls.includes("restart NVDA"), false);
});
