// A11-1049: `pressEnd` and `pressEndCheckMs`, from the request to the capture, and what a press records with and without
// them. The real request handler over HTTP, the real press probes over a stubbed screen reader and page watch.
import { afterAll, beforeAll, beforeEach, describe, expect, rs, test } from "@rstest/core";
import type { AddressInfo } from "node:net";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as captureSetup from "./capture-setup.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };
import * as endOfSpeech from "./end-of-speech.ts" with { rstest: "importActual" };

const world = rs.hoisted(() => {
  const state = {
    asked: [] as unknown[],
    /** What the fake NVDA says for the key, in order; the fixed wait's log takes only the first. */
    said: [] as string[],
    log: [] as string[],
    answersMarker: true,
    watches: 0,
    closed: 0,
  };
  const nvda = {
    keyboardCommands: { moveToNextLink: "link", moveToNextHeading: "heading" },
    act: async () => { state.log.push(state.said[0] ?? ""); },
    press: async () => undefined,
    perform: async (command: string) => { state.log.push(command === "link" ? "About, link" : "Shop, heading, level 1"); },
    lastSpokenPhrase: async () => state.log.at(-1) ?? "",
    spokenPhraseLog: async () => [...state.log],
    pressSpeech: {
      mark: async () => 0,
      since: async () => ({ phrases: [...state.said], keySentAtMs: null }),
      revision: async () => ({ speech: state.said.length, bufferChanges: 0 }),
      marker: async () => state.answersMarker,
      listen: async () => undefined,
    },
  };
  return { state, nvda };
});

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  endCaptureBrowser: async () => undefined,
  runningBrowserApp: () => captureSetup.runningBrowserApp(),
  prepareNextStart: async () => undefined,
  endPreparedStart: async () => undefined,
  captureWithNvda: async (_url: string, opts: { pressEnd?: string; pressEndCheckMs?: number }) => {
    world.state.asked.push([opts.pressEnd, opts.pressEndCheckMs]);
    return { transcript: ["a heading"], diagnostics: [] };
  },
}));
rs.mock("./capture-setup.ts", () => ({
  ...captureSetup,
  nvda: world.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => undefined,
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  reportedTitle: async () => "Shop",
  STATE_POLL_MS: 1,
  warmUpScreenReader: async () => ({ ok: false, error: "not warmed in a test" }),
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));
rs.mock("./page-after-press.ts", () => ({
  watchPageAfterPress: async () => {
    world.state.watches += 1;
    return { read: async () => ({ busy: false, revision: "1" }), close: async () => { world.state.closed += 1; } };
  },
}));
// The product's guard is 15 s; a press that reaches it here takes 100 ms.
rs.mock("./end-of-speech.ts", () => ({
  ...endOfSpeech,
  startPressWait: (deps: Parameters<typeof endOfSpeech.startPressWait>[0]) =>
    endOfSpeech.startPressWait({ ...deps, bounds: { quietMs: 5, guardMs: 100, pollMs: 1 } }),
}));

import { server } from "./server.ts";
import { activateAndCaptureDelta, probeRouteChange, recordIfLeftTheSite } from "./capture-probes.ts";
import { createDiagnostics, recordWhatWasAsked } from "./capture-pure.ts";
import { mustLoadAfterPressing } from "./press-last.ts";
import { forBackend } from "./screen-reader-backend.ts";

let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });
beforeEach(() => {
  Object.assign(world.state, { asked: [], said: ["About, link", "Loading page"], log: [], answersMarker: true, watches: 0, closed: 0 });
  forBackend(undefined);
});

async function capture(fields: Record<string, unknown>) {
  const response = await fetch(`${base}/capture`, { method: "POST", body: JSON.stringify({ url: "http://127.0.0.1/page", ...fields }) });
  return { status: response.status, body: await response.json() as { error?: string } };
}

describe("the request", () => {
  test.each<[Record<string, unknown>, unknown[]]>([
    [{}, [undefined, 0]],
    [{ screenReaderBackend: "own" }, [undefined, 0]],
    [{ screenReaderBackend: "own", pressEnd: "signals" }, ["signals", 0]],
    [{ screenReaderBackend: "own", pressEndCheckMs: 0 }, [undefined, 0]],
    [{ screenReaderBackend: "own", pressEnd: "signals", pressEndCheckMs: 5000 }, ["signals", 5000]],
  ])("%o reaches the capture", async (fields, reached) => {
    expect((await capture(fields)).status).toBe(200);
    expect(world.state.asked).toEqual([reached]);
  });

  test.each<[string, Record<string, unknown>]>([
    ["pressEnd", { pressEnd: "signals" }],
    ["pressEnd", { screenReaderBackend: "guidepup", pressEnd: "signals" }],
    ["pressEnd", { screenReaderBackend: "own", pressEnd: "fixed" }],
    ["pressEnd", { screenReaderBackend: "own", pressEnd: true }],
    ["pressEndCheckMs", { pressEndCheckMs: 100 }],
    ["pressEndCheckMs", { screenReaderBackend: "guidepup", pressEndCheckMs: 0 }],
    ["pressEndCheckMs", { screenReaderBackend: "own", pressEndCheckMs: 5001 }],
    ["pressEndCheckMs", { screenReaderBackend: "own", pressEndCheckMs: -1 }],
    ["pressEndCheckMs", { screenReaderBackend: "own", pressEndCheckMs: 1.5 }],
    ["pressEndCheckMs", { screenReaderBackend: "own", pressEndCheckMs: "3000" }],
  ])("a bad %s is a 400, and no capture starts: %o", async (name, fields) => {
    const { status, body } = await capture(fields);
    expect(status).toBe(400);
    expect(body.error).toContain(name);
    expect(world.state.asked).toEqual([]);
  });
});

const interaction = () => ({ sweepLog: [] as string[], stateChanges: [] as unknown[], formChanges: [] as Record<string, unknown>[], unmeasuredPresses: undefined as unknown[] | undefined });

/** A capture that asked for `pressEnd`, or did not. */
function asked(signals: boolean) {
  const marks: Record<string, unknown>[] = [];
  forBackend(undefined, 0, false, { signals, checkMs: 0, mark: (fields) => marks.push(fields) });
  return marks;
}

describe("a form press", () => {
  test("without the field, the entry is made as before: from the phrase log", async () => {
    const marks = asked(false);
    world.state.said = ["Bags, button", "3 results"];
    const into = interaction();
    await activateAndCaptureDelta("Bags, button", into, "taskButton");
    expect(into.formChanges).toMatchObject([{ control: "Bags, button", kind: "taskButton", after: "" }]);
    expect(into.sweepLog.join()).not.toContain("3 results");
    expect(world.state.watches).toBe(0);
    expect(marks).toMatchObject([{ mode: "fixed", endedBy: "fixed" }]);
  });

  test("with the signals, every utterance is read, the control's own words left out", async () => {
    const marks = asked(true);
    world.state.said = ["Bags, button", "3 results"];
    const into = interaction();
    await activateAndCaptureDelta("Bags, button", into, "taskButton");
    expect(into.formChanges).toMatchObject([{ after: "3 results" }]);
    expect(marks).toMatchObject([{ mode: "signals", endedBy: "signals" }]);
    expect([world.state.watches, world.state.closed]).toEqual([1, 1]);
  });

  test("at the guard it adds no entry, says why, and is still counted as a press", async () => {
    asked(true);
    world.state.answersMarker = false;
    const into = interaction();
    await activateAndCaptureDelta("Bags, button", into, "taskButton");
    expect(into.formChanges).toEqual([]);
    expect(into.sweepLog.join()).toContain("without the nvda signal");
    expect(into.unmeasuredPresses).toMatchObject([{ control: "Bags, button", kind: "taskButton" }]);
    expect(world.state.closed).toBe(1);
  });
});

describe("the followed link", () => {
  const follow = async () => await probeRouteChange({ interaction: interaction(), deadline: Date.now() + 60_000, diag: createDiagnostics() });

  test("with the signals, `announced` holds the words that came after the control's own", async () => {
    asked(true);
    expect(await follow()).toMatchObject({ announced: "Loading page" });
  });

  test("at the guard, `announced` is null with a reason, never \"\"", async () => {
    asked(true);
    world.state.answersMarker = false;
    const result = await follow();
    expect(result).toMatchObject({ announced: null, error: "not measured: the guard was reached without the nvda signal" });
    expect((result as { navigated?: boolean }).navigated).toBeUndefined();
  });

  test.each([[true, { announced: null, error: "not measured: the press did not complete" }], [false, { announced: "" }]])(
    "a press that timed out, signals %s", async (signals, recorded) => {
      asked(signals);
      const act = world.nvda.act;
      world.nvda.act = async () => { throw new Error("act timed out"); };
      try {
        const result = await follow();
        expect(result).toMatchObject(recorded);
        if (!signals) expect(result).not.toHaveProperty("error");
      } finally {
        world.nvda.act = act;
      }
    });
});

describe("what follows a press that was not measured", () => {
  const unmeasured = { formChanges: [], stateChanges: [], unmeasuredPresses: [{ control: "Send, button" }] };

  test("the page is loaded again, as after any press", () => {
    expect(mustLoadAfterPressing(unmeasured, false)).toBe(true);
    expect(mustLoadAfterPressing({ formChanges: [], stateChanges: [] }, false)).toBe(false);
  });

  test("an empty `formChanges` is not reported as asked, and the fields are still read again", () => {
    const observed: Record<string, { asked: boolean; why?: string; activated?: number }> = {};
    recordWhatWasAsked({ observed, probeForms: true, interaction: unmeasured });
    expect(observed.formChanges).toMatchObject({ asked: false, why: "1 press(es) not measured: the end of speech was never signalled" });
    expect(observed.postSubmitFields).toMatchObject({ asked: true });
  });

  test("a press that opened a new window leaves the site, on what was heard of it", async () => {
    asked(true);
    world.state.answersMarker = false;
    world.state.said = ["Help, link", "opening new window"];
    const into = { ...interaction(), leftSite: undefined as unknown, formChanges: [{ control: "Help, link", kind: "route", after: "" }] };
    await activateAndCaptureDelta("Help, link", into, "route");
    await recordIfLeftTheSite({ phrase: "Help, link", interaction: into, from: "http://127.0.0.1/page", phase: "press", heard: 1 });
    expect(into.leftSite).toBeTruthy();
  });
});
