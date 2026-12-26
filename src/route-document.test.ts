// A11-973: the Tab after a reload waits for the new document, and the key after an Escape for the page's answer. The add-on
// is a fake: these prove what the worker waits for, not when NVDA sends it.
import { describe, expect, test } from "@rstest/core";
import { createDiagnostics } from "./capture-pure.ts";
import { withNewDocument } from "./route-document.ts";
import { buffer, FakeAddon, gesture, nvdaEvent, says, scriptDone, settled, speech, type Reply } from "./own-nvda/fake-addon.ts";
import { ownNvdaSession, type StepBounds } from "./own-nvda/session.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const BOUNDS: Partial<StepBounds> = { gestureMs: 200, scriptMs: 200, activationMs: 100, escapeMs: 150, firstSpeechMs: 40, tabMs: 60,
  pageMs: 200, pingMs: 60, routeCeilingMs: 400, routeCompleteMs: 100,
  cancelMs: 20, cancelSettleMs: 10 };

async function started(reply: FakeAddon["reply"]) {
  const addon = new FakeAddon();
  addon.reply = reply;
  const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds: BOUNDS });
  await session.start();
  // The document the capture began in.
  addon.send(buffer("ready", 1));
  addon.send(settled);
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { addon, session };
}

const later = (reply: Reply, afterMs: number): Reply => ({ ...reply, afterMs });
const newDocument = (afterMs: number): Reply[] => [later(buffer("loading", 2), afterMs), later(buffer("ready", 2), afterMs + 10)];

/** Enter on a link, then Tab, as the route probe does; `origins` are the page's origin before and after the Enter. */
async function route(enter: Reply[], origins: (number | null)[] = [1, 2]) {
  const { addon, session } = await started((key) => (key === "enter" ? [gesture, scriptDone, ...enter] : says()));
  const diag = createDiagnostics();
  const startedAt = Date.now();
  const result = await withNewDocument(async () => { await session.act(); return "activated"; },
    { nvda: session, documentOrigin: async () => origins.shift()!, diag });
  const waitedMs = Date.now() - startedAt;
  const keysBeforeTab = [...addon.keys];
  await session.press("Tab");
  const mark = diag.entries.find((entry) => entry.event === "routeDocument") as Record<string, unknown>;
  return { addon, result, mark, waitedMs, keysBeforeTab };
}

describe("the Tab after an activation that replaced the page", () => {
  test("waits until the new document is ready and complete", async () => {
    const { result, mark, waitedMs, keysBeforeTab } = await route(
      [nvdaEvent("gainFocus"), settled, ...newDocument(130), later(nvdaEvent("documentLoadComplete"), 180), later(settled, 181)]);
    expect(result).toBe("activated");
    expect(mark).toMatchObject({ replaced: true, endedBy: "complete" });
    expect(waitedMs).toBeGreaterThanOrEqual(175);
    expect(keysBeforeTab).toEqual(["control", "enter"]);
  });

  test("events heard during the Enter count", async () => {
    const { mark, waitedMs } = await route(
      [buffer("ready", 2), nvdaEvent("documentLoadComplete"), nvdaEvent("gainFocus"), settled, speech(["new, document"], "event")]
        .concat(settled));
    expect(mark).toMatchObject({ replaced: true, endedBy: "complete" });
    expect(waitedMs).toBeLessThan(BOUNDS.routeCompleteMs!);
  });

  test("a ready document whose load never completes is gone on from after routeCompleteMs", async () => {
    const { mark, waitedMs } = await route([nvdaEvent("gainFocus"), settled, ...newDocument(20), later(settled, 31)]);
    expect(mark).toMatchObject({ endedBy: "ready" });
    expect(waitedMs).toBeGreaterThanOrEqual(BOUNDS.routeCompleteMs!);
    expect(waitedMs).toBeLessThan(BOUNDS.routeCeilingMs!);
  });

  test("a document that never comes is given up at the ceiling, and Tab is pressed", async () => {
    const { addon, mark, waitedMs } = await route([nvdaEvent("gainFocus"), settled]);
    expect(mark).toMatchObject({ endedBy: "ceiling" });
    expect(waitedMs).toBeGreaterThanOrEqual(BOUNDS.routeCeilingMs!);
    expect(addon.keys).toEqual(["control", "enter", "tab"]);
  });

  test.each([
    ["an unchanged page", [1, 1], false],
    ["an origin that cannot be read", [1, null], null],
  ])("%s adds no wait", async (_name, origins, replaced) => {
    const { mark, waitedMs } = await route([nvdaEvent("gainFocus"), settled], origins as (number | null)[]);
    expect(mark).toMatchObject({ replaced, endedBy: null });
    expect(waitedMs).toBeLessThan(BOUNDS.routeCeilingMs!);
  });

  test("guidepup only activates: no origin is read and nothing is marked", async () => {
    const diag = createDiagnostics();
    const result = await withNewDocument(async () => "activated",
      { nvda: {}, documentOrigin: async () => { throw new Error("read"); }, diag });
    expect([result, diag.entries]).toEqual(["activated", []]);
  });
});

describe("an Escape in browse mode", () => {
  const escape = (...after: Reply[]) => (key: string) => (key === "escape" ? [gesture, scriptDone, settled, ...after] : says());

  test("Control+Home is not sent until the focus that follows has landed, and its speech is the Escape's", async () => {
    const { addon, session } = await started(escape(
      later(speech(["main, landmark"], "event"), 90), later(nvdaEvent("gainFocus"), 90), later(settled, 91)));
    const pressed = session.press("Escape").then(() => [...addon.keys]);
    const home = session.press("Control+Home");
    expect(await pressed).toEqual(["escape"]);
    await home;
    const [first, second] = session.record().steps;
    expect(first).toMatchObject({ kind: "escape", endedBy: "event", utterances: [{ phrase: "main, landmark" }] });
    expect(second!.utterances).toEqual([]);
  });

  test("one the page ignores costs its window and no more", async () => {
    const { session } = await started(escape());
    const startedAt = Date.now();
    await session.press("Escape");
    // A Node timer can fire 1 ms short of its delay as 'Date.now' counts it (CI: 149 of 150).
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(BOUNDS.escapeMs! - 1);
    expect(Date.now() - startedAt).toBeLessThan(BOUNDS.escapeMs! + 100);
    expect(session.record().steps[0]).toMatchObject({ kind: "escape", endedBy: "window" });
  });

  test("a silent focus does not add the wait for a first phrase", async () => {
    const { session } = await started(escape(nvdaEvent("gainFocus"), settled));
    await session.press("Escape");
    expect(session.record().steps[0]).toMatchObject({ endedBy: "event" });
  });

  test("in focus mode it stays a field key", async () => {
    const { addon, session } = await started(escape());
    addon.mode = "focus";
    addon.send({ type: "pong", id: 0 });
    await session.press("Escape");
    expect(session.record().steps[0]).toMatchObject({ kind: "field" });
  });
});
