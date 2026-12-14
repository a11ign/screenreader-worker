/**
 * A CAPTURE THAT ANOTHER WINDOW TOOK OVER IS RETAKEN OR REFUSED — A11-589.
 *
 * Both captures of nidirect.gov.uk read an Edge "Copilot" / "Microsoft 365 Copilot" window. Its title is neither
 * blank nor an error page and it is full of text, so `waitForDocument` accepted it as the document.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createDiagnostics, foreignForeground } from "./capture-pure.ts";
import { retakeFromForeignWindow, refuseForeignWindow, type ForegroundIo } from "./capture-setup.ts";
import { FAULT, faultCode } from "./capture-faults.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";

const PAGE = "nidirect";
const document = { title: PAGE, targetMatch: "matched", candidates: 1 };
const copilot = { title: "Copilot", owner: "msedge", handle: "4242", ok: true };
const pageWindow = { title: PAGE, owner: "msedge", handle: "7", ok: true };

for (const title of ["Copilot", "Microsoft 365 Copilot"]) {
  test(`"${title}" spoken and in front, while the document is "${PAGE}", is foreign`, () => {
    const found = foreignForeground({ spokenTitle: title, document, foreground: { ...copilot, title } });
    assert.deepEqual(found, { title, owner: "msedge", handle: "4242" });
  });
}

test("the page's own window is not foreign, suffixed or not, whatever NVDA said", () => {
  for (const title of [PAGE, `${PAGE} - Profile 1 - Microsoft Edge`, `  ${PAGE}  and 1 more page`]) {
    // A live region can replace the spoken title, so the window title has the last word.
    assert.equal(foreignForeground({ spokenTitle: "No search results", document, foreground: { ...pageWindow, title } }), null);
  }
});

test("NVDA naming the page is enough on its own", () => {
  assert.equal(foreignForeground({ spokenTitle: `${PAGE} - Microsoft Edge`, document, foreground: copilot }), null);
});

test("direction marks Chromium puts round a right-to-left title do not make it another window", () => {
  const found = foreignForeground({
    spokenTitle: "unknown", document, foreground: { ...pageWindow, title: `\u202b${PAGE}\u202c - Microsoft Edge` },
  });
  assert.equal(found, null);
});

test("nidirect.gov.uk's own title is just \"Home\", and both Copilot windows still differ from it", () => {
  for (const title of ["Copilot", "Microsoft 365 Copilot"]) {
    assert.ok(foreignForeground({
      spokenTitle: title, document: { ...document, title: "Home" }, foreground: { ...copilot, title },
    }), title);
  }
});

test("a title longer than GetWindowText's buffer still matches its own window", () => {
  const long = "x".repeat(3000);
  assert.equal(foreignForeground({
    spokenTitle: "unknown", document: { ...document, title: long },
    foreground: { ...pageWindow, title: long.slice(0, 1023) },
  }), null);
});

test("anything unreadable is null: an unreadable probe never fails a capture", () => {
  const spokenTitle = "Copilot";
  const cases = [
    { spokenTitle, document: { ...document, targetMatch: "fallback" }, foreground: copilot },
    { spokenTitle, document: { ...document, title: null }, foreground: copilot },
    { spokenTitle, document: { ...document, title: "" }, foreground: copilot },
    { spokenTitle: "", document, foreground: copilot },
    { spokenTitle, document, foreground: { ...copilot, ok: false } },
    { spokenTitle, document, foreground: { ...copilot, title: "" } },
  ];
  for (const unreadable of cases) assert.equal(foreignForeground(unreadable), null, JSON.stringify(unreadable));
});

function fakeDesktop(over: { spoken?: string; window?: typeof copilot } = {}) {
  const calls: string[] = [];
  const io: ForegroundIo = {
    documentTitle: async () => ({ title: PAGE, targetMatch: "matched", targetUrl: "", expectedUrl: "", candidates: 1 }),
    spokenTitle: async () => over.spoken ?? "Copilot",
    probeWindow: async () => { calls.push("probe"); return over.window ?? copilot; },
    minimise: async (handle) => { calls.push(`minimise ${handle}`); return true; },
    returnToPage: async () => { calls.push("return"); },
  };
  return { io, calls, diag: createDiagnostics() };
}

test("on arrival the foreign window is minimised, the page brought back, and the title asked again", async () => {
  const { io, calls, diag } = fakeDesktop();
  assert.equal(await retakeFromForeignWindow("Copilot", 1, diag, io), true);
  assert.deepEqual(calls, ["probe", "minimise 4242", "return"]);
  assert.deepEqual(diag.entries.filter((e) => e.event === "foreignWindow").map((e) => [e.title, e.owner, e.attempt]),
    [["Copilot", "msedge", 1]]);
});

test("a window still foreign at the last attempt is refused, naming both", async () => {
  const { io, diag } = fakeDesktop();
  await assert.rejects(retakeFromForeignWindow("Copilot", 3, diag, io), (error: Error) => {
    assert.equal(faultCode(error), FAULT.FOREIGN_WINDOW);
    assert.match(error.message, /"Copilot" \(msedge\), not the page "nidirect"/);
    return true;
  });
});

test("a console at the last attempt is left to the wrong-window check, which cold-starts NVDA (#5699)", async () => {
  const title = "C: WINDOWS SYSTEM 32 cmd dot exe";
  const { io, diag } = fakeDesktop({ window: { ...copilot, title: "C:\\Windows\\system32\\cmd.exe" } });
  assert.equal(await retakeFromForeignWindow(title, 3, diag, io), false);
});

test("the usual arrival costs no window probe", async () => {
  const { io, calls, diag } = fakeDesktop();
  assert.equal(await retakeFromForeignWindow(PAGE, 1, diag, io), false);
  assert.deepEqual(calls, []);
});

test("a title that moves while it is compared fails nothing: a countdown is not another window", async () => {
  const { io, calls, diag } = fakeDesktop({ spoken: "9s left", window: { ...pageWindow, title: "7s left" } });
  let left = 8;
  io.documentTitle = async () => ({
    title: `${left--}s left`, targetMatch: "matched", targetUrl: "", expectedUrl: "", candidates: 1,
  });
  assert.equal(await retakeFromForeignWindow("9s left", 1, diag, io), false);
  await refuseForeignWindow(diag, io);
  assert.deepEqual(calls, ["probe", "probe"], "asked, and neither minimised nor refused");
});

test("a takeover found after the evidence is refused, not retaken", async () => {
  const { io, calls, diag } = fakeDesktop();
  await assert.rejects(refuseForeignWindow(diag, io), (error) => faultCode(error) === FAULT.FOREIGN_WINDOW);
  assert.deepEqual(calls, ["probe"], "nothing is moved: the evidence is already read");
  assert.equal(diag.entries.find((e) => e.event === "foreignWindowCheck")?.documentTitle, PAGE);
});

test("a clean check is marked too", async () => {
  const { io, diag } = fakeDesktop({ spoken: PAGE });
  await refuseForeignWindow(diag, io);
  assert.equal(diag.entries.find((e) => e.event === "foreignWindowCheck")?.foreign, null);
});

test("a fresh screen reader does not move a window, so the fault is not locally recoverable", () => {
  assert.equal(isLocallyRecoverable(Object.assign(new Error(), { code: FAULT.FOREIGN_WINDOW })), false);
});

// Source-reading: both call sites sit inside functions that drive NVDA.
const source = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");

test("arrival asks before accepting the title", () => {
  assert.match(source("capture-setup.ts"),
    /if \(await retakeFromForeignWindow\(title, attempt, diag\)\) continue;\n\s+diag\.mark\("documentReady", \{ ok: true/);
});

test("the after-evidence check runs before the route change, the one probe that leaves the document", () => {
  assert.match(source("capture-probes.ts"),
    /await refuseForeignWindow\(diag\);[\s\S]{0,600}const routeChange = probeNavigation/);
});
