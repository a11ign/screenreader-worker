// The per-capture choice between guidepup and our NVDA (A11-814, step 6).
import { describe, expect, rs, test } from "@rstest/core";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureFault, faultCode, FAULT } from "./capture-faults.ts";
import { backendEnvironment, defaultBackend, ownNvdaInstall, readingWith, requestedBackend, runOnScreenReader, forBackend } from "./screen-reader-backend.ts";
import type { OwnSession } from "./own-nvda/session.ts";

describe("the request's screenReaderBackend", () => {
  test("is our NVDA unless it asks for guidepup", () => {
    expect([requestedBackend(undefined), requestedBackend("guidepup"), requestedBackend("own")]).toEqual(["own", "guidepup", "own"]);
  });

  test("without the field is what the machine's setting names, and a misspelled setting is refused", () => {
    expect([{}, { A11Y_SCREEN_READER_BACKEND: "" }, { A11Y_SCREEN_READER_BACKEND: "guidepup" }].map((env) => defaultBackend(env))).toEqual(["own", "own", "guidepup"]);
    expect(() => defaultBackend({ A11Y_SCREEN_READER_BACKEND: "Own" })).toThrow(/A11Y_SCREEN_READER_BACKEND is "guidepup" or "own"/);
  });

  test("refuses any other name, so a misspelling never runs the other stack", () => {
    expect(() => requestedBackend("Own")).toThrow(/screenReaderBackend is "guidepup" or "own"/);
  });
});

describe("our NVDA's install", () => {
  test("is refused by name where there is none", () => {
    for (const env of [{}, { A11Y_OWN_NVDA_DIR: "/nowhere/own-nvda" }]) {
      let refusal: unknown;
      try { ownNvdaInstall(env); } catch (error) { refusal = error; }
      expect(faultCode(refusal)).toBe(FAULT.OWN_NVDA_NOT_INSTALLED);
      expect((refusal as Error).message).toMatch(/our NVDA is not installed/);
    }
  });

  test("is the folder that holds nvda.exe, with its sessions' folder beside it", () => {
    const dir = mkdtempSync(join(tmpdir(), "own-nvda-"));
    try {
      writeFileSync(join(dir, "nvda.exe"), "");
      expect(ownNvdaInstall({ A11Y_OWN_NVDA_DIR: dir })).toEqual({ installDir: dir, stateDir: `${dir}-state`, expectedVersion: "2026.3.2", startTimeoutMs: 45_000, quitTimeoutMs: 20_000 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the capture's environment", () => {
  const worker = { screenReader: "NVDA", screenReaderVersion: "2026.3.2", guidepupVersion: "0.41.1" };

  test("says which backend ran", () => {
    expect(backendEnvironment(worker, "guidepup")).toEqual({ ...worker, screenReaderBackend: "guidepup" });
    expect(backendEnvironment(worker)).toMatchObject({ screenReaderBackend: "own", guidepupVersion: "none" });
  });

  test("of our NVDA names no guidepup, so a cache never takes it for a guidepup capture", () => {
    expect(backendEnvironment(worker, "own")).toMatchObject({ screenReaderBackend: "own", screenReaderVersion: "2026.3.2", guidepupVersion: "none" });
  });
});

describe("what the screen reader says of a capture", () => {
  const fault = captureFault(FAULT.OWN_NVDA_FROZEN, "frozen");
  const sessionWith = (ended: Error | null) => ({
    beginCapture: rs.fn(), record: () => ({ steps: [], late: [] }), endCapture: rs.fn(), fault: () => ended,
  }) as unknown as OwnSession;
  const diag = () => ({ mark: rs.fn() });

  test("our session is given the pause the capture's request asked for, and none for the next", () => {
    const session = sessionWith(null);
    forBackend("guidepup", 500);
    readingWith(session);
    expect(session.beginCapture).toHaveBeenLastCalledWith({ stepPauseMs: 500, pressAtOnce: false, catchUp: true, focusPlace: "off", page: null, liveText: null });
    forBackend(undefined);
    readingWith(session);
    expect(session.beginCapture).toHaveBeenLastCalledWith({ stepPauseMs: 0, pressAtOnce: false, catchUp: true, focusPlace: "off", page: null, liveText: null });
  });

  test("our session is given the way to read the page's live text (A11-1122)", () => {
    const session = sessionWith(null);
    const liveText = rs.fn(async () => null);
    readingWith(session, undefined, liveText);
    expect(session.beginCapture).toHaveBeenLastCalledWith(expect.objectContaining({ liveText }));
  });

  test("our session is given a page watch to wait with, unless the request said ownCatchUp: false (A11-1091)", () => {
    const session = sessionWith(null);
    const page = { ask: rs.fn(), focused: rs.fn(), ignore: rs.fn(), close: rs.fn() };
    const watchPage = rs.fn(() => page);
    forBackend(undefined);
    readingWith(session, watchPage);
    expect(session.beginCapture).toHaveBeenLastCalledWith({ stepPauseMs: 0, pressAtOnce: false, catchUp: true, focusPlace: "off", page, liveText: null });
    forBackend(undefined, 0, false, { catchUp: false });
    readingWith(session, watchPage);
    expect(session.beginCapture).toHaveBeenLastCalledWith({ stepPauseMs: 0, pressAtOnce: false, catchUp: false, focusPlace: "off", page: null, liveText: null });
    expect(watchPage).toHaveBeenCalledTimes(1);
    forBackend(undefined); // the next capture's waits are on again
    readingWith(session, watchPage);
    expect(watchPage).toHaveBeenCalledTimes(2);
  });

  test("a capture that asked for its focus place has a page watch even with ownCatchUp: false (A11-1124)", () => {
  const session = sessionWith(null);
  const page = { ask: rs.fn(), focused: rs.fn(), ignore: rs.fn(), close: rs.fn() };
  forBackend(undefined, 0, false, { catchUp: false, focusPlace: "record" });
  readingWith(session, () => page);
  expect(session.beginCapture).toHaveBeenLastCalledWith(expect.objectContaining({ catchUp: false, focusPlace: "record", page }));
});

test("the page watch is closed when the capture ends, also when it fails (A11-1091)", async () => {
    const session = sessionWith(null);
    readingWith(session);
    await runOnScreenReader(async () => "a transcript", diag());
    await expect(runOnScreenReader(async () => { throw new Error("its own"); }, diag())).rejects.toThrow("its own");
    expect(session.endCapture).toHaveBeenCalledTimes(2);
  });

  test("a fault the phases swallowed fails the capture", async () => {
    readingWith(sessionWith(fault));
    const marks = diag();
    await expect(runOnScreenReader(async () => "a transcript", marks)).rejects.toBe(fault);
    expect(marks.mark).toHaveBeenCalledWith("ownNvdaRecord", { steps: [], late: [] });
  });

  test("a fault is what a capture that failed for it fails with", async () => {
    readingWith(sessionWith(fault));
    await expect(runOnScreenReader(async () => { throw new Error("screen reader is mute"); }, diag())).rejects.toBe(fault);
  });

  test("with guidepup, the phases' own result and error pass through, unmarked", async () => {
    readingWith(null);
    const marks = diag();
    await expect(runOnScreenReader(async () => "a transcript", marks)).resolves.toBe("a transcript");
    await expect(runOnScreenReader(async () => { throw new Error("its own"); }, marks)).rejects.toThrow("its own");
    expect(marks.mark).not.toHaveBeenCalled();
  });
});

// The wiring no unit test reaches: `ensureGuidepup` needs a screen reader to run.
test("the capture hands our reader the way to read the page's live text (A11-1122)", () => {
  expect(readFileSync(new URL("./capture-setup.ts", import.meta.url), "utf8")).toContain("readingWith(own, watchPageChanges, readLiveTextSnapshot);");
});

test("a capture asked for the tree record has its order collected, and says whether the record is whole (A11-1296)", async () => {
  const recordOf = { steps: [{ key: "h", utterances: [] }], late: [] };
  const closeRecord = rs.fn(async () => undefined);
  const session = { beginCapture: rs.fn(), record: () => recordOf, closeRecord, endCapture: rs.fn(), fault: () => null } as unknown as OwnSession;
  const marks = async (asked: Parameters<typeof forBackend>[3]) => {
    const mark = rs.fn();
    forBackend(undefined, 0, false, asked);
    readingWith(session);
    await runOnScreenReader(async () => "a transcript", { mark });
    return mark.mock.calls.map(([event]) => event);
  };
  const mark = rs.fn();
  forBackend(undefined, 0, false, { treeRecording: true });
  readingWith(session);
  await runOnScreenReader(async () => "a transcript", { mark });
  expect(mark).toHaveBeenLastCalledWith("treeRecording", expect.objectContaining({ complete: false, keysWithNoBuffer: { count: 1, of: 1 } }));
  closeRecord.mockClear();
  expect(await marks({ treeRecording: true })).toEqual(["ownNvdaRecord", "treeRecording"]);
  expect(session.beginCapture).toHaveBeenLastCalledWith(expect.objectContaining({ treeRecording: true }));
  expect(closeRecord).toHaveBeenCalledTimes(1);
  expect(await marks({ treeRecording: false })).toEqual(["ownNvdaRecord"]);
  expect(session.beginCapture).toHaveBeenLastCalledWith(expect.not.objectContaining({ treeRecording: expect.anything() }));
  expect(closeRecord).toHaveBeenCalledTimes(1);
  readingWith(null);
});
