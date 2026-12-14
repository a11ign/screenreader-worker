/**
 * A capture another window has taken over is refused or retaken (A11-590).
 *
 * On nidirect.gov.uk an Edge Copilot window held the foreground on a11y-worker-8 and a11y-worker-9, and the capture was
 * recorded as evidence about the page. The titles below are the ones fleet jobs recorded, spoken and documentary.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDiagnostics, failIfCaptureIsOnWrongWindow, foregroundTitleVerdict } from "./capture-pure.ts";
import { assertForegroundStillThePage, waitForDocument, type DocumentIo } from "./capture-setup.ts";
import { runPhasesOnThePage } from "./capture-core.ts";
import { faultCode, FAULT } from "./capture-faults.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";

const NIDIRECT = "MOT and vehicle testing | nidirect";
const NIDIRECT_SPOKEN = "MOT and vehicle testing nidirect";

const verdict = (spokenTitle: string, domTitle: string | null, over: { targetMatch?: string; candidates?: number } = {}) =>
  foregroundTitleVerdict({ spokenTitle, domTitle, targetMatch: "matched", candidates: 1, ...over });

test("a Copilot window is foreign to the page it covers", () => {
  assert.equal(verdict("Copilot", NIDIRECT), "foreign");
  assert.equal(verdict("Microsoft 365 Copilot", NIDIRECT), "foreign");
  assert.equal(verdict("C: WINDOWS SYSTEM 32 cmd dot exe", "Scrollable Listbox Example | APG | WAI | W3C"), "foreign");
  assert.equal(verdict("Taskbar", NIDIRECT), "foreign");
});

test("the page is the page, however NVDA says its symbols", () => {
  for (const [spoken, dom] of [
    [NIDIRECT_SPOKEN, NIDIRECT],
    ["Find river, sea, groundwater and rainfall levels - GOV dot UK", "Find river, sea, groundwater and rainfall levels - GOV.UK"],
    ["Table – GOV dot UK Design System", "Table – GOV.UK Design System"],
    ["Scottish Child Payment - mygov dot scot", "Scottish Child Payment - mygov.scot"],
    ["Scrollable Listbox Example APG WAI W 3C", "Scrollable Listbox Example | APG | WAI | W3C"],
    ["Postgraduate taught courses 2027-2028 The University of Sheffield", "Postgraduate taught courses 2027-2028 | The University of Sheffield"],
    ["Beaufort scale - Wikipedia - Profile 1 - Microsoft Edge", "Beaufort scale - Wikipedia"],
    ["A guide to booking your MOT slash vehicle test", "A guide to booking your MOT/vehicle test"],
    ["Find a solicitor, a barrister or", "Find a solicitor, a barrister or an adviser near you"],
  ] as const) assert.equal(verdict(spoken, dom), "page", `${spoken} is ${dom}`);
});

test("what cannot be compared is unknown, never foreign", () => {
  assert.equal(verdict("Copilot", null), "unknown", "the title could not be read");
  assert.equal(verdict("Copilot", ""), "unknown", "the page has no title");
  assert.equal(verdict("Copilot", " | "), "unknown", "a title with no words names nothing");
  assert.equal(verdict("", NIDIRECT), "unknown", "NVDA reported nothing");
  assert.equal(verdict("Copilot", NIDIRECT, { targetMatch: "fallback" }), "unknown", "the target is suspect");
  assert.equal(verdict("Copilot", NIDIRECT, { targetMatch: "no-expected-url", candidates: 2 }), "unknown");
});

/** A session whose NVDA reports these titles in turn, the last one for ever after. */
function session(spoken: string[], { window = { title: "Copilot", owner: "msedge", ok: true }, dom = NIDIRECT as string | null } = {}) {
  const titles = [...spoken];
  const calls = { reactivate: 0, window: 0 };
  const io: DocumentIo = {
    reportedTitle: async () => (titles.length > 1 ? titles.shift() : titles[0]) ?? "",
    documentTitle: async () => ({ title: dom, targetMatch: "matched", candidates: 1 }),
    foregroundWindow: async () => { calls.window += 1; return window; },
    waitForBuffer: async () => ({ sawLoading: false }),
    reactivate: async () => { calls.reactivate += 1; return { ok: true, via: "setForegroundWindow", error: "" }; },
    settle: async () => undefined,
    anchorToTop: async () => undefined,
  };
  return { io, calls };
}

const marks = (diag: ReturnType<typeof createDiagnostics>, event: string) =>
  diag.entries.filter((entry) => entry.event === event) as unknown as Record<string, unknown>[];

test("a window that stays in front on every attempt fails the capture as foreign-window", async () => {
  const diag = createDiagnostics();
  const { io, calls } = session(["Copilot"]);
  await assert.rejects(waitForDocument(diag, io), (error) => {
    assert.equal(faultCode(error), FAULT.FOREIGN_WINDOW);
    assert.equal(faultCode(error), "foreign-window");
    assert.match((error as Error).message, /"Copilot" \(owner "msedge"\)/);
    return true;
  });
  const ready = marks(diag, "documentReady");
  assert.deepEqual(ready.map((m) => [m.ok, m.foreignWindow]), [[false, true], [false, true], [false, true]]);
  assert.deepEqual(ready.at(-1)?.foreground, { title: "Copilot", owner: "msedge" });
  assert.equal(calls.reactivate, 2, "the browser is brought back between attempts");
});

test("a window that goes away when the browser is brought back is retaken", async () => {
  const diag = createDiagnostics();
  const { io, calls } = session(["Microsoft 365 Copilot", NIDIRECT_SPOKEN]);
  assert.equal(await waitForDocument(diag, io), NIDIRECT_SPOKEN);
  assert.equal(calls.reactivate, 1);
  assert.deepEqual(marks(diag, "documentReady").map((m) => m.ok), [false, true]);
});

test("Windows showing the page overrules NVDA's last phrase", async () => {
  const diag = createDiagnostics();
  const { io, calls } = session(["No search results"], { window: { title: NIDIRECT, owner: "msedge", ok: true } });
  assert.equal(await waitForDocument(diag, io), "No search results");
  assert.equal(calls.reactivate, 0);
  assert.equal(marks(diag, "foregroundConfirmedByWindows").length, 1);
});

test("Windows is asked only when NVDA's report disagrees", async () => {
  const { io, calls } = session([NIDIRECT_SPOKEN]);
  await waitForDocument(createDiagnostics(), io);
  assert.equal(calls.window, 0);
});

test("when Windows cannot be asked, NVDA's report stands", async () => {
  const diag = createDiagnostics();
  const { io } = session(["Copilot"], { window: { title: "", owner: "", ok: false } });
  await assert.rejects(waitForDocument(diag, io), { code: "foreign-window" });
  assert.equal(marks(diag, "documentReady").at(-1)?.foreground, null);
});

test("an unreadable page title lets the capture go on", async () => {
  const { io } = session(["Copilot"], { dom: null });
  assert.equal(await waitForDocument(createDiagnostics(), io), "Copilot");
});

test("a shell window on every attempt is left to the retried wrong-window fault", async () => {
  const diag = createDiagnostics();
  const { io } = session(["Taskbar"], { window: { title: "", owner: "explorer", ok: true } });
  assert.equal(await waitForDocument(diag, io), "Taskbar");
  assert.throws(() => failIfCaptureIsOnWrongWindow(["Taskbar"], diag, NIDIRECT), { code: FAULT.SCREEN_READER_MUTE });
});

test("the wrong-window check does not take a spoken GOV dot UK for another window", () => {
  const diag = createDiagnostics();
  diag.mark("documentReady", { ok: true, title: "Table – GOV dot UK Design System" });
  assert.doesNotThrow(() => failIfCaptureIsOnWrongWindow(["blank", "blank"], diag, "Table – GOV.UK Design System"));
});

test("a window that took over by the end refuses the capture", async () => {
  const diag = createDiagnostics();
  await assert.rejects(assertForegroundStillThePage(diag, session(["Copilot"]).io), { code: "foreign-window" });
  assert.deepEqual(marks(diag, "foregroundLost")[0]?.foreground, { title: "Copilot", owner: "msedge" });
});

test("the page still in front, or nothing to compare, passes the end check", async () => {
  await assertForegroundStillThePage(createDiagnostics(), session([NIDIRECT_SPOKEN]).io);
  await assertForegroundStillThePage(createDiagnostics(), session(["Copilot"], { dom: null }).io);
});

test("the phases' result is not returned when the end check refuses", async () => {
  const order: string[] = [];
  const run = async () => { order.push("phases"); return { transcript: ["a"] } as never; };
  const refuse = async () => { order.push("check"); throw Object.assign(new Error("taken"), { code: "foreign-window" }); };
  await assert.rejects(runPhasesOnThePage("https://page.test/", {}, createDiagnostics(), { run, confirm: refuse }),
    { code: "foreign-window" });
  assert.deepEqual(order, ["phases", "check"]);
});

test("captureWithNvda runs its phases only through that check", () => {
  const source = readFileSync(new URL("./capture-core.ts", import.meta.url), "utf8");
  const capture = source.slice(source.indexOf("export async function captureWithNvda"));
  const body = capture.slice(0, capture.indexOf("\n}\n"));
  assert.match(body, /await runPhasesOnThePage\(url, opts, diag\)/);
  assert.doesNotMatch(body, /runCapturePhases\(/);
});

test("a foreign window is not retried on a fresh NVDA, which would cure nothing", () => {
  assert.equal(isLocallyRecoverable(Object.assign(new Error("taken"), { code: FAULT.FOREIGN_WINDOW })), false);
});
