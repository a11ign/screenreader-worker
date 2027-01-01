/**
 * A CAPTURE THAT ANOTHER WINDOW TOOK OVER IS RETAKEN OR REFUSED — A11-589.
 *
 * Both captures of nidirect.gov.uk read an Edge "Copilot" / "Microsoft 365 Copilot" window. Its title is neither
 * blank nor an error page and it is full of text, so `waitForDocument` accepted it as the document.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  createDiagnostics, foreignForeground, spokenTitleDisagrees, spokenTitleSaysPageTitle,
} from "./capture-pure.ts";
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

test("NVDA saying, or dropping, a symbol of the page's title still says the title", () => {
  const said: [spoken: string, page: string][] = [
    ["Apply for a passport - GOV dot UK - Profile 1 - Microsoft Edge", "Apply for a passport - GOV.UK"],
    ["Table \u2013 GOV dot UK Design System", "Table \u2013 GOV.UK Design System"],
    ["mygov dot scot", "mygov.scot"],
    ["W 3C", "W3C"],
    ["Home Example", "Home | Example"],
    ["Tom and Jerry", "Tom & Jerry"],
    ["M and S", "M&S"],
    // The first "UK" after "GOV" leads nowhere; a later one does.
    ["GOV dot UK and UK Design", "GOV.UK Design"],
  ];
  for (const [spoken, page] of said) assert.equal(spokenTitleSaysPageTitle(spoken, page), true, `${spoken} / ${page}`);
});

test("another window's title does not say it, nor Microsoft 365 Copilot a page titled Microsoft Copilot", () => {
  const unsaid: [spoken: string, page: string][] = [
    ["Microsoft 365 Copilot", "Microsoft Copilot"],
    ["Copilot", "Home"],
    ["Settings", "Example Domain"],
  ];
  for (const [spoken, page] of unsaid) {
    assert.equal(spokenTitleSaysPageTitle(spoken, page), false, `${spoken} / ${page}`);
  }
});

test("letters inside the words of another window do not say the page title", () => {
  const others: [spoken: string, page: string][] = [
    ["Microsoft 365 Copilot", "M&S"],
    ["Program Manager", "P&G"],
    ["Blank", "B.K."],
    ["Open new sidebar", "News"],
    ["New tab - Microsoft Edge", "Newt"],
    ["Signing you out", "Sign in"],
    ["Who me", "Home"],
  ];
  for (const [spoken, title] of others) {
    const found = foreignForeground({
      spokenTitle: spoken, document: { ...document, title }, foreground: { ...copilot, title: spoken },
    });
    assert.ok(found, `${spoken} / ${title}`);
  }
});

test("a title NVDA says as written still agrees, inside a longer word too", () => {
  for (const [spoken, title] of [["Homepage - Microsoft Edge", "Home"], ["C# - Microsoft Edge", "C#"]] as const) {
    assert.equal(spokenTitleDisagrees(spoken, { ...document, title }), false, `${spoken} / ${title}`);
  }
});

test("a symbol makes room for 20 letters and no more", () => {
  assert.equal(spokenTitleSaysPageTitle(`Home ${"a".repeat(20)} Example`, "Home | Example"), true);
  assert.equal(spokenTitleSaysPageTitle(`Home ${"a".repeat(21)} Example`, "Home | Example"), false);
});

test("a title full of symbols does not stall the worker", () => {
  const started = performance.now();
  assert.equal(spokenTitleSaysPageTitle("1".repeat(200), "1.1.1.1.1.1.z"), false);
  assert.ok(performance.now() - started < 1000);
});

test("Microsoft 365 Copilot in front of a page titled Microsoft Copilot is foreign", () => {
  const title = "Microsoft 365 Copilot";
  const found = foreignForeground({
    spokenTitle: title, document: { ...document, title: "Microsoft Copilot" }, foreground: { ...copilot, title },
  });
  assert.deepEqual(found, { title, owner: "msedge", handle: "4242" });
});

test("a title with no words, or one word beside a symbol, is looked for as written", () => {
  const disagrees = (spoken: string, title: string) => spokenTitleDisagrees(spoken, { ...document, title });
  assert.equal(disagrees("\u2014", "\u2014"), false);
  assert.equal(disagrees("Copilot", "\u2014"), true);
  // By words alone "C#" is "c", which a console's title has as a word of its own.
  assert.equal(disagrees("C: WINDOWS SYSTEM 32 cmd dot exe", "C#"), true);
  assert.equal(disagrees("C# - Microsoft Edge", "C#"), false);
});

const toast = { title: "Copilot", owner: "ShellExperienceHost", handle: "4242", ok: true };

function fakeDesktop(over: { spoken?: string; window?: typeof copilot; title?: string } = {}) {
  const calls: string[] = [];
  const io: ForegroundIo = {
    documentTitle: async () =>
      ({ title: over.title ?? PAGE, targetMatch: "matched", targetUrl: "", expectedUrl: "", candidates: 1 }),
    spokenTitle: async () => over.spoken ?? "Copilot",
    probeWindow: async () => { calls.push("probe"); return over.window ?? toast; },
    browserWindows: async () => [{ ...pageWindow, title: over.title ?? PAGE }],
    minimise: async (handle) => { calls.push(`minimise ${handle}`); return true; },
    returnToPage: async () => { calls.push("return"); },
    restartScreenReader: async () => { calls.push("restart NVDA"); },
  };
  return { io, calls, diag: createDiagnostics() };
}

test("on arrival the foreign window is minimised, the page brought back, and the title asked again", async () => {
  const { io, calls, diag } = fakeDesktop();
  assert.equal(await retakeFromForeignWindow("Copilot", 1, diag, io), true);
  assert.deepEqual(calls, ["probe", "minimise 4242", "return"]);
  assert.deepEqual(diag.entries.filter((e) => e.event === "foreignWindow").map((e) => [e.title, e.owner, e.attempt]),
    [["Copilot", "ShellExperienceHost", 1]]);
});

test("a window still foreign at the last attempt is refused, naming both", async () => {
  const { io, diag } = fakeDesktop();
  await assert.rejects(retakeFromForeignWindow("Copilot", 3, diag, io), (error: Error) => {
    assert.equal(faultCode(error), FAULT.FOREIGN_WINDOW);
    assert.match(error.message, /"Copilot" \(ShellExperienceHost\), not the page "nidirect"/);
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

test("a page whose title NVDA spells out costs no window probe", async () => {
  const title = "Apply for a passport - GOV.UK";
  const spoken = "Apply for a passport - GOV dot UK - Microsoft Edge";
  const { io, calls, diag } = fakeDesktop({ title, spoken, window: { ...pageWindow, title } });
  assert.equal(await retakeFromForeignWindow(spoken, 1, diag, io), false);
  await refuseForeignWindow(diag, io);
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

test("a takeover found after the evidence is refused as retryable, with the window put away first", async () => {
  const { io, calls, diag } = fakeDesktop();
  await assert.rejects(refuseForeignWindow(diag, io), (error) => {
    assert.equal(faultCode(error), FAULT.FOREIGN_WINDOW);
    assert.equal(isLocallyRecoverable(error), true, "the worker retakes it once");
    return true;
  });
  assert.deepEqual(calls, ["probe", "minimise 4242", "return"], "the foreign window is minimised and the browser brought back");
  assert.equal(diag.entries.find((e) => e.event === "foreignWindowCheck")?.documentTitle, PAGE);
});

test("a clean check is marked too", async () => {
  const { io, diag } = fakeDesktop({ spoken: PAGE });
  await refuseForeignWindow(diag, io);
  assert.equal(diag.entries.find((e) => e.event === "foreignWindowCheck")?.foreign, null);
});

test("a failing minimise does not hide the foreign-window fault", async () => {
  const { io, diag } = fakeDesktop();
  io.minimise = async () => { throw new Error("no such window"); };
  await assert.rejects(refuseForeignWindow(diag, io), (error) => faultCode(error) === FAULT.FOREIGN_WINDOW);
  assert.equal(diag.entries.find((e) => e.event === "foreignWindowRecovery")?.error, "no such window");
});

test("foreign-window is locally recoverable (A11-692): the retake puts the window away and starts on the page", () => {
  assert.equal(isLocallyRecoverable(Object.assign(new Error(), { code: FAULT.FOREIGN_WINDOW })), true);
});

// Source-reading: both call sites sit inside functions that drive NVDA.
const source = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");

test("arrival asks before accepting the title", () => {
  assert.match(source("capture-setup.ts"),
    /if \(await retakeFromForeignWindow\(title, attempt, diag\)\) continue;\n\s+await recordDocumentReady\(title, attempt, diag\)/);
});

test("the after-evidence check runs before the route change, the one probe that leaves the document", () => {
  assert.match(source("capture-probes.ts"),
    /await refuseForeignWindow\(diag\);[\s\S]{0,1100}const routeChange = probeNavigation/);
});
