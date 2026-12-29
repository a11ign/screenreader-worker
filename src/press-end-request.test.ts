// A11-1049: `pressEnd` and `pressEndCheckMs`, from the request to the capture, and what a press records with and without
// them. The real request handler over HTTP, the real press probes over a stubbed screen reader and page watch.
// First, so that the stand-in is there before anything below loads `node:timers/promises`.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
import { afterAll, beforeAll, beforeEach, describe, expect, rs, test } from "@rstest/core";
import type { AddressInfo } from "node:net";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as captureSetup from "./capture-setup.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };
import * as browserSession from "./browser-session.ts" with { rstest: "importActual" };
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
    /** The first read of speech after the Enter throws. */
    readFails: false,
    pressed: false,
    /** What the check before silence answers (A11-1133): why NVDA has not caught up, or `null`. */
    unsettled: null as string | null,
    /** Words that take the press's "" just after the check before silence has read the log again. */
    answersAfterCheck: "",
    checked: false,
    /** The check's own promise, and the label its time bound was given. */
    check: null as Promise<string | null> | null,
    checkedAs: "",
  };
  const readAfterPress = () => {
    if (!(state.readFails && state.pressed)) return;
    state.readFails = false;
    throw new Error("the read timed out");
  };
  const nvda = {
    keyboardCommands: { moveToNextLink: "link", moveToNextHeading: "heading" },
    act: async () => { state.pressed = true; state.log.push(state.said[0] ?? ""); },
    press: async () => undefined,
    perform: async (command: string) => { state.log.push(command === "link" ? "About, link" : "Shop, heading, level 1"); },
    lastSpokenPhrase: async () => state.log.at(-1) ?? "",
    spokenPhraseLog: async () => {
      readAfterPress();
      const read = [...state.log];
      if (state.checked && state.answersAfterCheck) state.log[state.log.length - 1] = state.answersAfterCheck;
      return read;
    },
    pressSpeech: {
      mark: async () => 0,
      since: async () => { readAfterPress(); return { phrases: [...state.said], keySentAtMs: null }; },
      revision: async () => ({ speech: state.said.length, bufferChanges: 0 }),
      marker: async () => state.answersMarker,
      listen: async () => undefined,
      unsettled: () => { state.checked = true; return (state.check = Promise.resolve(state.unsettled)); },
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
  withTimeout: <T>(promise: Promise<T>, _ms: number, label: string) => {
    if (promise === world.state.check) world.state.checkedAs = label;
    return promise;
  },
  errMsg: (error: Error) => error.message,
  anchorToTop: async () => undefined,
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  reportedTitle: async () => "Shop",
  refuseForeignWindow: async () => undefined,
  STATE_POLL_MS: 1,
  warmUpScreenReader: async () => ({ ok: false, error: "not warmed in a test" }),
}));
// A silent press waits out the fixed wait's whole limit (`PRESS_WAIT`): on the stand-in clock, never the real one.
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
// What a focus-riding probe owes on its way out is not under test here, and it needs a page.
rs.mock("./browse-mode-proof.ts", () => ({ proveBrowseMode: async () => undefined, modeSoundQuestion: () => undefined }));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));
rs.mock("./page-after-press.ts", () => ({
  watchPageAfterPress: async () => {
    world.state.watches += 1;
    return { read: async () => ({ busy: false, revision: "1" }), close: async () => { world.state.closed += 1; } };
  },
}));
// The wait on a clock of its own, with the product's bounds: the 15 s guard passes at once, and so does a broken wait.
rs.mock("./end-of-speech.ts", () => ({
  ...endOfSpeech,
  startPressWait: (deps: Parameters<typeof endOfSpeech.startPressWait>[0]) => {
    let at = 0;
    const sleep = async (ms: number) => {
      at += ms;
      if (!(at < 4 * endOfSpeech.END_OF_SPEECH_BOUNDS.guardMs)) throw new Error(`the wait ran past its guard: ${at}`);
    };
    return endOfSpeech.startPressWait({ ...deps, now: () => at, sleep });
  },
}));
// The probes' own page reads. With no browser to answer, each one waits out its connection.
rs.mock("./browser-session.ts", () => ({
  ...browserSession,
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  currentPageUrl: async () => "http://127.0.0.1/page",
  documentTitle: async () => "Shop",
  keepDialogWatchLog: async () => undefined,
  readLiveTextSnapshot: async () => null,
  installSubmitEventLog: async () => ({ installed: false }),
  collectSubmitEventLog: async () => ({ count: 0 }),
  focusedElementIdentity: async () => ({ inPage: true, identity: null, pageAnswered: true }),
  documentOrigin: async () => 1,
  restoreTopDocumentFocus: async () => null,
  readOpenDialog: async () => null,
  domCensus: async () => null,
  structuralCensus: async () => null,
  msSinceScroll: async () => null,
  openPageSession: () => ({
    evaluate: async () => null,
    // The settled focus read of the landing's key guard: no field has the focus.
    send: async () => ({ result: { value: { focus: { tag: "body" }, waitedMs: 0, scroll: null } } }),
    onEvent: () => undefined, dropped: () => false, close: () => undefined,
  }),
}));

import { server } from "./server.ts";
import {
  activateAndCaptureDelta, probeArrowNavigation, probeDialogEscape, probeRouteChange, probeTypedFeedback,
  recordIfLeftTheSite, recordLandingsNotMade,
} from "./capture-probes.ts";
import { createDiagnostics, recordWhatWasAsked } from "./capture-pure.ts";
import { mustLoadAfterPressing } from "./press-last.ts";
import { forBackend } from "./screen-reader-backend.ts";

let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });
/** A test may stand in a key of its own; the next one gets these back. */
const stockReader = { ...world.nvda };
beforeEach(() => {
  Object.assign(world.nvda, stockReader);
  Object.assign(world.state, { asked: [], said: ["About, link", "Loading page"], log: [], answersMarker: true, watches: 0, closed: 0, readFails: false, pressed: false,
    unsettled: null, answersAfterCheck: "", checked: false, check: null, checkedAs: "" });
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
  forBackend(undefined, 0, false, { press: { signals, checkMs: 0, mark: (fields) => marks.push(fields) } });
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

standInTimers.useStandInClockForEachTest();

// `signals` is our NVDA's `pressEnd`; without it is what guidepup, and our NVDA by default, do.
describe("the followed link", () => {
  const follow = async () => {
    const diag = createDiagnostics();
    const result = await probeRouteChange({ interaction: interaction(), deadline: Date.now() + 60_000, diag });
    const observed: Parameters<typeof recordLandingsNotMade>[0] = {};
    recordLandingsNotMade(observed, diag.entries);
    return { result, failed: (observed.routeChange as { failed?: unknown } | undefined)?.failed };
  };
  /** Not measured: `null` with why, no claim about navigating, what was read around the press kept, and `failed`. */
  const notMeasured = ({ result, failed }: Awaited<ReturnType<typeof follow>>, message: string, error: string) => {
    expect(result).toMatchObject({ control: "About, link", announced: null, error, titleBefore: "Shop", titleAfter: "Shop",
      headingBefore: "Shop, heading, level 1", headingAfter: "Shop, heading, level 1" });
    expect(result).toHaveProperty("nextFocusAfter", expect.any(String));
    expect((result as { navigated?: boolean }).navigated).toBeUndefined();
    expect(failed).toEqual({ step: "the routeChange probe", message });
  };

  test("with the signals, `announced` holds the words that came after the control's own", async () => {
    asked(true);
    expect((await follow()).result).toMatchObject({ announced: "Loading page" });
  });

  test.each([true, false])("a press after which nothing was said is \"\", with no `error` and no `failed`, signals %s", async (signals) => {
    asked(signals);
    world.state.said = ["About, link"];
    const { result, failed } = await follow();
    expect(result).toMatchObject({ announced: "", navigated: false });
    expect(result).not.toHaveProperty("error");
    expect(failed).toBeUndefined();
  });

  test("an answer that could not be settled is null with its reason, never \"\" (A11-1133)", async () => {
    asked(false);
    world.state.said = [""];
    world.state.unsettled = "a document was still loading";
    const why = "not measured: a document was still loading";
    notMeasured(await follow(), why, why);
  });

  test("an unresolved title that comes before the Tab is marked as that (A11-1133)", async () => {
    asked(false);
    world.state.said = [""];
    world.state.answersAfterCheck = "unknown";
    const into = interaction();
    await probeRouteChange({ interaction: into, deadline: Date.now() + 60_000, diag: createDiagnostics() });
    expect(into.formChanges).toMatchObject([{ kind: "route", after: "unknown", afterUnresolved: true }]);
  });

  test("an answer that comes after the wait, before the Tab, is the link's (A11-1133)", async () => {
    asked(false);
    world.state.said = [""];
    world.state.answersAfterCheck = "Loading page";
    expect((await follow()).result).toMatchObject({ announced: "Loading page" });
  });

  test("at the guard, `announced` is null with a reason, never \"\", and the probe failed", async () => {
    asked(true);
    world.state.answersMarker = false;
    const why = "not measured: the guard was reached without the nvda signal";
    notMeasured(await follow(), why, why);
  });

  test.each([true, false])("a press that timed out is null with its own message, signals %s", async (signals) => {
    asked(signals);
    const act = world.nvda.act;
    world.nvda.act = async () => { throw new Error("act timed out"); };
    try {
      notMeasured(await follow(), "act timed out", "not measured: act timed out");
    } finally {
      world.nvda.act = act;
    }
  });

  test.each([true, false])("a read after the Enter that throws is null too, signals %s", async (signals) => {
    asked(signals);
    world.state.readFails = true;
    notMeasured(await follow(), "the read timed out", "not measured: the read timed out");
  });
});

describe("another probe's silence (A11-1133)", () => {
  const escape = async () => {
    const diag = createDiagnostics();
    const result = await probeDialogEscape({ interaction: interaction(), deadline: Date.now() + 60_000, diag });
    return { result, mark: diag.entries.find((entry) => entry.event === "dialogEscape") };
  };

  test("an Escape that cannot be settled is not measured, with the reason, never \"\"", async () => {
    world.nvda.press = async () => { world.state.log.push(""); return undefined; };
    world.state.unsettled = "NVDA's queue was not empty";
    const { result, mark } = await escape();
    expect(result).toBeNull();
    expect(mark).toMatchObject({ error: "not measured: NVDA's queue was not empty" });
  });

  test("a settled silent one is \"\"", async () => {
    world.nvda.press = async () => { world.state.log.push(""); return undefined; };
    expect((await escape()).result).toMatchObject({ announced: "" });
  });
});

// The two probes that land on a control first, then send keys of their own.
describe.each([
  { name: "arrow navigation", probe: probeArrowNavigation, event: "arrowNavigation", landed: "Small, radio button", label: "arrowNav" },
  { name: "typed feedback", probe: probeTypedFeedback, event: "typedFeedback", landed: "Name, edit", label: "typing" },
])("the silence after $name (A11-1133)", ({ probe, event, landed, label }) => {
  let keysSay = "";
  const run = async () => {
    const diag = createDiagnostics();
    const sends = async () => { world.state.log.push(keysSay); };
    Object.assign(world.nvda, {
      press: sends, type: sends,
      perform: async () => { world.state.log.push(landed); },
    });
    const result = await probe({ interaction: interaction(), deadline: Date.now() + 60_000, diag });
    return { result, mark: diag.entries.find((entry) => entry.event === event) };
  };

  test("what was said is recorded", async () => {
    keysSay = "Too short";
    expect((await run()).result).toMatchObject({ announced: expect.stringContaining("Too short") });
  });

  test("a silence that is settled is \"\"", async () => {
    keysSay = "";
    expect((await run()).result).toMatchObject({ announced: "" });
    expect(world.state.checkedAs).toBe(label);
  });

  test("a silence that cannot be settled is not measured, with the reason, never \"\"", async () => {
    keysSay = "";
    world.state.unsettled = "NVDA's queue was not empty";
    const { result, mark } = await run();
    expect(result).toBeNull();
    expect(mark).toMatchObject({ error: "not measured: NVDA's queue was not empty" });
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

describe("what a press that changed nothing does not do", () => {
  test("the site is not asked about, whatever the last entry says", async () => {
    const into = { ...interaction(), leftSite: undefined as unknown, formChanges: [{ control: "Help, link", kind: "route", after: "opening new window" }] };
    await recordIfLeftTheSite({ phrase: "Help, link", interaction: into, from: "http://127.0.0.1/page", phase: "press", heard: 1 });
    expect(into.leftSite).toBeUndefined();
  });

  test("a capture that pressed nothing says it asked and activated nothing, not that a press was unmeasured", () => {
    const observed: Record<string, { asked: boolean; why?: string; activated?: number }> = {};
    recordWhatWasAsked({ observed, probeForms: true, interaction: { formChanges: [] } });
    expect(observed.formChanges).toMatchObject({ asked: true, activated: 0 });
  });
});
