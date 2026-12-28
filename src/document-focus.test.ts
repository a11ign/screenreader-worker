// A11-973: our NVDA gets into the page's document, or the capture says why not. The add-on is a fake: these prove what the
// worker asks and decides, not what NVDA answers.
import { describe, expect, test } from "@rstest/core";
import { createDiagnostics } from "./capture-pure.ts";
import { faultCode, FAULT } from "./capture-faults.ts";
import { ensureDocumentFocus, lookAtPageAndDesktop } from "./document-focus.ts";
import { buffer, FakeAddon, focusRetaken, nvdaEvent, settled, type Reply } from "./own-nvda/fake-addon.ts";
import { ownNvdaSession, type StepBounds } from "./own-nvda/session.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const BOUNDS: Partial<StepBounds> = { gestureMs: 200, scriptMs: 200, pageMs: 200, pingMs: 60, refocusMs: 150 };

/** The document NVDA gets once its focus is taken into the page. */
const intoTheDocument: Reply[] = [focusRetaken(true, "Page", "DOCUMENT"), nvdaEvent("gainFocus"), { ...buffer("ready"), mode: "browse", afterMs: 20 }, { ...settled, afterMs: 20 }];

async function capture(focus?: FakeAddon["focus"], mode: FakeAddon["mode"] = null, frontOk = true,
  look: () => Promise<Record<string, unknown>> = async () => ({ page: { visibilityState: "hidden" } })) {
  const addon = new FakeAddon();
  addon.mode = mode;
  if (focus) addon.focus = focus;
  const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds: BOUNDS });
  await session.start();
  const diag = createDiagnostics();
  let brought = 0;
  let looks = 0;
  const lookAround = () => { looks += 1; return look(); };
  const error = await ensureDocumentFocus(session, diag, async () => { brought += 1; return { ok: frontOk }; }, lookAround).then(() => null, (thrown: Error) => thrown);
  const mark = diag.entries.find((entry) => entry.event === "documentFocus") as Record<string, unknown> | undefined;
  return { addon, session, error, mark, brought: () => brought, looks: () => looks, events: () => diag.entries };
}

describe("NVDA without a document", () => {
  test("a focus outside the page is taken again, and the capture goes on with a ready buffer", async () => {
    const { addon, error, mark, brought } = await capture(() => intoTheDocument);
    expect(error).toBeNull();
    expect(addon.focusAsked).toBe(1);
    expect(brought()).toBe(0);
    expect(mark).toMatchObject({ asked: true, ended: "taken again", answers: [{ inDocument: true, mode: "browse", source: { role: "DOCUMENT", name: "Page" } }] });
  });

  test("the page is brought to the front before the second question", async () => {
    const { addon, error, mark, brought } = await capture((question) => (question === 1 ? [focusRetaken(false)] : intoTheDocument));
    expect(error).toBeNull();
    expect([addon.focusAsked, brought()]).toEqual([2, 1]);
    expect(mark).toMatchObject({ ended: "taken again", broughtToFront: true });
  });

  test("a page that could not be brought to the front is not marked as brought", async () => {
    const { mark } = await capture((question) => (question === 1 ? [focusRetaken(false)] : intoTheDocument), null, false);
    expect(mark).toMatchObject({ broughtToFront: false });
  });

  test("a document still loading when the wait for its mode ends is waited for, and not read as none", async () => {
    const loading: Reply[] = [focusRetaken(true, "Page", "DOCUMENT"), buffer("loading"),
      { ...buffer("ready"), mode: "browse", afterMs: BOUNDS.refocusMs! + 40 }];
    const { addon, mark } = await capture(() => loading);
    expect(addon.focusAsked).toBe(1);
    expect(mark).toMatchObject({ ended: "taken again" });
  });

  test("two answers outside the page fail the capture by name, with no key pressed, and a fresh NVDA is tried", async () => {
    const { addon, error, mark } = await capture(() => [focusRetaken(false, "Edge", "PANE")]);
    expect(faultCode(error)).toBe(FAULT.OWN_NVDA_NO_DOCUMENT);
    expect(error!.message).toContain('PANE "Edge"');
    expect(isLocallyRecoverable(error)).toBe(true);
    expect(addon.focusAsked).toBe(2);
    expect(addon.keys).toEqual([]); // no NVDA+F5, Escape or Control+Home
    expect(mark).toMatchObject({ ended: "none" });
  });

  test("an answer with no object at all fails too, with no wait for a document it cannot give", async () => {
    const startedAt = Date.now();
    const { error } = await capture(() => [focusRetaken(false, null)]);
    expect(Date.now() - startedAt).toBeLessThan(BOUNDS.refocusMs! * 2);
    expect(error!.message).toContain("no object at all");
  });

  test("a focus inside the page with no mode is the page's own, and the capture goes on, marked", async () => {
    const { addon, error, mark } = await capture(() => [focusRetaken(true, "app", "APPLICATION")]);
    expect(error).toBeNull();
    expect(addon.focusAsked).toBe(2);
    expect(mark).toMatchObject({ ended: "none, in the page" });
  });
});

describe("what is recorded at a capture that gets no document (A11-990)", () => {
  const outside = () => [focusRetaken(false, "Edge", "PANE")];

  test("the page and the windows are marked, after the focus answers and before the fault is thrown", async () => {
    const { error, events, looks } = await capture(outside);
    expect(faultCode(error)).toBe(FAULT.OWN_NVDA_NO_DOCUMENT);
    expect(looks()).toBe(1);
    expect(events().map((entry) => entry.event)).toEqual(["documentFocus", "noDocument"]);
    expect(events().at(-1)).toMatchObject({ page: { visibilityState: "hidden" } });
  });

  test("a look that fails is marked as failed, and the fault is still the missing document", async () => {
    const { error, events } = await capture(outside, null, true, async () => { throw new Error("powershell gone"); });
    expect(faultCode(error)).toBe(FAULT.OWN_NVDA_NO_DOCUMENT);
    expect(events().at(-1)).toMatchObject({ event: "noDocument", error: "powershell gone" });
  });

  test("a capture with a document, or with a focus of the page's own, is not looked at", async () => {
    const had = await capture(undefined, "browse");
    const inThePage = await capture(() => [focusRetaken(true, "app", "APPLICATION")]);
    expect([had.looks(), inThePage.looks()]).toEqual([0, 0]);
  });
});

describe("the look itself (A11-990)", () => {
  test("a page that never answers is let go, and the windows are still read", async () => {
    const look = await lookAtPageAndDesktop(
      { askPage: () => new Promise(() => {}), readWindows: async () => ({ ok: true }), readProcesses: async () => ({ ok: true, processes: [] }) }, 20);
    expect(look).toEqual({
      page: { error: "no answer in 20 ms" }, windows: { ok: true },
      processes: { ok: true, count: 0, largestType: null, largestMb: 0 },
    });
  });

  test("a page that answers is recorded as it answered", async () => {
    const processes = [{ type: "browser", mb: 146 }, { type: "gpu-process", mb: 190 }, { type: "renderer", mb: 90 }];
    const look = await lookAtPageAndDesktop({
      askPage: async () => ({ visibilityState: "hidden" }), readWindows: async () => ({ ok: false }),
      readProcesses: async () => ({ ok: true, processes }),
    }, 1_000);
    expect(look).toEqual({
      page: { visibilityState: "hidden" }, windows: { ok: false },
      processes: { ok: true, count: 3, largestType: "gpu-process", largestMb: 190 },
    });
  });

  test("a process list that could not be read is not counted as none", async () => {
    const look = await lookAtPageAndDesktop({
      askPage: async () => null, readWindows: async () => null, readProcesses: async () => ({ ok: false, reason: "timed out" }),
    }, 1_000);
    expect(look.processes).toEqual({ ok: false, reason: "timed out" });
  });
});

describe("a capture that has its document", () => {
  test("asks nothing, and says so in the mark", async () => {
    const { addon, error, mark } = await capture(undefined, "browse");
    expect(error).toBeNull();
    expect(addon.focusAsked).toBe(0);
    expect(mark).toMatchObject({ asked: false, answers: [], ended: "had one" });
  });

  test("guidepup is asked nothing and has no mark", async () => {
    const diag = createDiagnostics();
    const never = async () => { throw new Error("asked"); };
    await ensureDocumentFocus({}, diag, never, never);
    expect(diag.entries).toEqual([]);
  });
});

test("an add-on without focusCommand is refused, whether or not it has a document", async () => {
  for (const mode of ["browse", null] as const) {
    const addon = new FakeAddon();
    addon.sendsFocusCommand = false;
    addon.mode = mode;
    const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds: BOUNDS });
    const refused = await session.start().then(() => null, (thrown: unknown) => thrown);
    expect(faultCode(refused)).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
    const error = await ensureDocumentFocus(session, createDiagnostics(), async () => ({ ok: true }), async () => ({})).catch((thrown: Error) => thrown);
    expect(faultCode(error)).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
    expect(addon.focusAsked).toBe(0);
  }
});
