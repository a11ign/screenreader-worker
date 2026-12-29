/**
 * A11-913: BROWSE MODE IS PROVEN BY NVDA. `proveBrowseMode` and `askByRefresh` over `createNvdaModeModel()`, NVDA's own
 * rule for the two modes: Escape does not leave a focus mode turned on with NVDA+Space.
 */
import { strict as assert } from "node:assert";
import test from "node:test";

import { askByRefresh, proveBrowseMode, requestedWayBack, type BrowseModeProofSeams, type ProbeExit } from "./browse-mode-proof.ts";
import { captureFault, FAULT, faultCode } from "./capture-faults.ts";
import { createNvdaModeModel } from "./fixtures/nvda-mode-model.ts";

type World = {
  /** The document's `timeOrigin`. */
  origin: number;
  /** The page focuses its field at the next anchors: how many times. */
  refocus: number;
  /** The keyboard is in the browser's own controls. */
  keyboardLost: boolean;
  /** NVDA takes no toggle: it stays in focus mode. */
  stuck: boolean;
  /** A frame is the page's active element. */
  inFrame: boolean;
  /** What takes the focus into the frame: a load of the page, or the page's return to the front. */
  frameTakesFocusOn: "load" | "front" | null;
  /** `leaveFrame` does not move the focus. */
  frameHeld: boolean;
};

function fake(over: Partial<World> = {}, backend: "refreshed" | "readingMode" = "refreshed") {
  const nvda = createNvdaModeModel();
  const world: World = {
    origin: 1, refocus: 0, keyboardLost: false, stuck: false, inFrame: false, frameTakesFocusOn: null, frameHeld: false, ...over,
  };
  const log: string[] = [];
  const sent: string[] = [];
  const marks: Array<[string, Record<string, unknown>]> = [];
  let focusInField = false;
  const frameTakesFocus = () => { world.inFrame = true; nvda.focusMoved(null); };
  const refresh = async () => {
    sent.push("NVDA+F5");
    if (world.keyboardLost) return;
    if (nvda.refreshKey() === "browser") {
      world.origin += 1;
      nvda.focusMoved("page");
      if (world.frameTakesFocusOn === "load") frameTakesFocus(); else world.inFrame = false;
      return { documentReplaced: true };
    }
    if (!nvda.inFocusMode()) log.push("Refreshed");
  };
  const toggle = async () => { sent.push("NVDA+Space"); if (!world.stuck) nvda.toggle(); };
  const seams: BrowseModeProofSeams = {
    provenBy: backend,
    ask: backend === "readingMode"
      ? async () => { sent.push("current"); return nvda.mode(); }
      : () => askByRefresh({ refresh, listen: async () => undefined, spokenLog: async () => [...log], now: () => 0 }),
    toggle,
    readDocumentOrigin: async () => world.origin,
    leaveFocusMode: toggle,
    readPage: async () => ({ held: !world.keyboardLost, inFrame: world.inFrame, inField: focusInField }),
    bringToFront: async () => {
      sent.push("front");
      world.keyboardLost = false;
      if (world.frameTakesFocusOn === "front") frameTakesFocus();
    },
    focusDocument: async () => {
      sent.push("leaveFrame");
      focusInField = false;
      if (world.frameHeld) return;
      world.inFrame = false;
      nvda.focusMoved("page");
    },
    rebuild: async () => { sent.push("rebuild"); },
    refuseOtherCause: async () => undefined,
    anchor: async () => {
      sent.push("anchor");
      nvda.escape();
      if (world.refocus > 0) { world.refocus -= 1; focusInField = true; nvda.focusEditable(); }
    },
    clearedAField: async () => { const was = focusInField; focusInField = false; return was; },
    mark: (event, fields) => { marks.push([event, fields]); },
  };
  return { nvda, world, log, sent, marks, seams };
}

/** The marks without their time, which is checked to be one. */
function marked(run: ReturnType<typeof fake>) {
  return run.marks.map(([event, { ms, ...fields }]) => {
    assert.equal(typeof ms, "number");
    return [event, fields];
  });
}

const exit: ProbeExit = { probe: "typing", field: "Your email address, edit", toggledOn: { origin: 1 } };

test("after a landing by NVDA+Space, Escape alone leaves focus mode on; the exit toggles back and asks once", async () => {
  const run = fake();
  run.nvda.toggle();
  assert.equal(run.nvda.escape(), "reached-page");
  assert.equal(run.nvda.inFocusMode(), true, "the defect: anchorToTop's Escape is not an exit");

  await proveBrowseMode("typing", exit, run.seams);

  assert.equal(run.nvda.inFocusMode(), false);
  assert.deepEqual(run.sent, ["NVDA+Space", "NVDA+F5", "rebuild", "anchor"]);
  assert.deepEqual(marked(run), [["typingBrowseRestored", {
    via: "toggle", asks: 1, mode: "browse", provenBy: "refreshed", wayBack: [{ step: "undoToggle", mode: "browse" }],
  }]]);
});

test("a document replaced during the probe is not toggled into focus mode", async () => {
  const run = fake({ origin: 2 });
  await proveBrowseMode("typing", exit, run.seams);
  assert.equal(run.sent.includes("NVDA+Space"), false);
  assert.equal(run.nvda.inFocusMode(), false);
  assert.equal(run.marks[0]![1].via, "anchorToTop");
});

test("an old \"Refreshed\" in the log is not a proof", async () => {
  const mode = await askByRefresh({
    refresh: async () => undefined, listen: async () => undefined, spokenLog: async () => ["Refreshed"], now: () => 0,
  });
  assert.equal(mode, "focus");
});

test("an announced load is listened to until NVDA says Refreshed; silence is not listened to", async () => {
  const log: string[] = [];
  let listened = 0;
  const ask = (first: string) => askByRefresh({
    refresh: async () => { log.push(first); }, spokenLog: async () => [...log], now: () => 0,
    listen: async () => { listened += 1; log.push(listened === 2 ? "Refreshed" : ""); },
  });
  assert.equal(await ask("Loading document..."), "browse");
  assert.equal(listened, 2);
  assert.equal(await ask(""), "focus");
  assert.equal(listened, 2);
});

test("a fault a step carries is the capture's, not an answer, and so is another cause of no answer", async () => {
  const closed = fake({}, "readingMode");
  closed.seams.ask = async () => { throw captureFault(FAULT.OWN_NVDA_SOCKET_CLOSED, "closed"); };
  await assert.rejects(proveBrowseMode("typing", exit, closed.seams), { code: "own-nvda-socket-closed" });
  const mute = fake({ stuck: true });
  mute.nvda.toggle();
  mute.seams.refuseOtherCause = async () => { throw captureFault(FAULT.SCREEN_READER_MUTE, "mute"); };
  await assert.rejects(proveBrowseMode("typing", exit, mute.seams), { code: "screen-reader-mute" });
});

test("a mode that stays untold is asked three times and toggled once", async () => {
  const run = fake({}, "readingMode");
  run.seams.ask = async () => null;
  await assert.rejects(proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams),
    /after the dialog probe on no field, NVDA is not known to be in browse mode after 3 checks/);
  assert.equal(run.sent.filter((key) => key === "NVDA+Space").length, 1);
});

test("a field focused again after the anchor is caught and asked about again", async () => {
  const run = fake({ refocus: 1 });
  run.nvda.toggle();
  await proveBrowseMode("typing", exit, run.seams);
  assert.equal(run.nvda.inFocusMode(), false);
  // The second ask hears the field's focus mode, the third follows the toggle out of it; then the anchor again.
  assert.deepEqual(run.sent, ["NVDA+Space", "NVDA+F5", "rebuild", "anchor", "NVDA+F5", "NVDA+Space", "NVDA+F5", "anchor"]);
  assert.deepEqual([run.marks[0]![1].asks, run.marks[0]![1].mode], [3, "browse"]);
});

test("a page that takes focus into a field after the last ask is not proven", async () => {
  const run = fake({ refocus: 1 });
  let asked = 0;
  run.seams.ask = async () => (++asked < 3 ? "focus" : "browse");
  await assert.rejects(proveBrowseMode("typing", exit, run.seams), /NVDA is not known to be in browse mode after 3 checks/);
});

test("after 3 failed asks the fault names the probe, the field and the mode, and nothing was anchored", async () => {
  const run = fake({ stuck: true });
  run.nvda.toggle();
  await assert.rejects(proveBrowseMode("typing", exit, run.seams), (error: Error) => {
    assert.equal(faultCode(error), "browse-mode-not-proven");
    assert.equal(error.message, "after the typing probe on \"Your email address, edit\", NVDA is in focus mode after 3 checks");
    return true;
  });
  assert.equal(run.sent.filter((key) => key === "NVDA+F5").length, 3);
  assert.equal(run.sent.includes("anchor"), false);
  assert.deepEqual(marked(run), [["typingBrowseRestored", {
    via: "toggle", asks: 3, mode: "focus", provenBy: null,
    wayBack: [{ step: "undoToggle", mode: "focus" }, { step: "toggle", mode: "focus" }, { step: "toggle", mode: "focus" }],
  }]]);
});

test("a keyboard lost to the browser is brought back to the page, not toggled", async () => {
  const run = fake({ keyboardLost: true });
  await proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams);
  assert.deepEqual(run.sent, ["front", "NVDA+F5", "rebuild", "anchor"]);
});

test("a screen reader that can be asked its mode is asked, and no F5 is sent", async () => {
  const run = fake({}, "readingMode");
  run.nvda.toggle();
  await proveBrowseMode("arrowNav", { probe: "arrow", field: "Yes, radio button" }, run.seams);
  assert.deepEqual(run.sent, ["current", "NVDA+Space", "current", "rebuild", "anchor"]);
  assert.equal(run.marks[0]![1].provenBy, "readingMode");
});

// ---- A11-1112: one way back, also from a frame with no buffer and from the browser's own controls ------------------

const dialog: ProbeExit = { probe: "dialog", field: null };
const READERS = ["refreshed", "readingMode"] as const;
const count = (sent: string[], key: string) => sent.filter((one) => one === key).length;
const steps = (run: ReturnType<typeof fake>) => (run.marks[0]![1].wayBack as Array<{ step: string }>).map((one) => one.step);

/** The focus on the document of a frame, for which NVDA has no buffer. */
function inUnbufferedFrame(backend: (typeof READERS)[number], over: Partial<World> = {}) {
  const run = fake({ inFrame: true, ...over }, backend);
  run.nvda.focusMoved(null);
  return run;
}

for (const backend of READERS) {
  test(`${backend}: the focus in a frame with no buffer ends proven, in the page's own document`, async () => {
    const run = inUnbufferedFrame(backend, { frameTakesFocusOn: "load" });
    await proveBrowseMode("dialogEscape", dialog, run.seams);
    assert.equal(run.marks[0]![1].provenBy, backend);
    assert.deepEqual([run.world.inFrame, run.nvda.buffer()], [false, "page"]);
    assert.equal(run.world.origin, 1, "the page was not loaded again");
    assert.equal(run.sent.includes("NVDA+Space"), false);
    assert.deepEqual(steps(run), ["leaveFrame"]);
  });

  test(`${backend}: a keyboard in the browser's tab bar ends proven`, async () => {
    const run = fake({ keyboardLost: true }, backend);
    run.nvda.focusMoved(null);
    run.seams.bringToFront = async () => { run.world.keyboardLost = false; run.nvda.focusMoved("page"); };
    await proveBrowseMode("dialogEscape", dialog, run.seams);
    assert.equal(run.marks[0]![1].provenBy, backend);
    assert.deepEqual(steps(run), ["front"]);
    assert.equal(run.sent.includes("NVDA+Space"), false);
  });

  test(`${backend}: the tab bar, then a frame that takes the focus, ends proven`, async () => {
    const run = fake({ keyboardLost: true, frameTakesFocusOn: "front" }, backend);
    run.nvda.focusMoved(null);
    await proveBrowseMode("dialogEscape", dialog, run.seams);
    assert.equal(run.marks[0]![1].provenBy, backend);
    assert.deepEqual(steps(run), ["front", "leaveFrame"]);
    assert.equal(run.world.origin, 1);
    assert.equal(run.nvda.inFocusMode(), false);
  });

  test(`${backend}: browse mode in a second buffer for the frame alone is not proof`, async () => {
    const stays = fake({ inFrame: true, frameHeld: true }, backend);
    stays.nvda.focusMoved("frame");
    await assert.rejects(proveBrowseMode("dialogEscape", dialog, stays.seams), { code: "browse-mode-not-proven" });
    assert.equal(stays.marks[0]![1].provenBy, null);

    const leaves = fake({ inFrame: true }, backend);
    leaves.nvda.focusMoved("frame");
    await proveBrowseMode("dialogEscape", dialog, leaves.seams);
    assert.deepEqual([leaves.world.inFrame, leaves.nvda.buffer()], [false, "page"]);
  });

  test(`${backend}: a frame that takes the focus at the anchor is left, and NVDA is asked again`, async () => {
    const run = fake({}, backend);
    const anchor = run.seams.anchor;
    let anchors = 0;
    run.seams.anchor = async () => { await anchor(); if (++anchors === 1) { run.world.inFrame = true; run.nvda.focusMoved(null); } };
    await proveBrowseMode("dialogEscape", dialog, run.seams);
    assert.deepEqual([run.marks[0]![1].asks, anchors, run.world.inFrame], [2, 2, false]);
  });
}

test("guidepup presses no NVDA+F5 before the frame is left", async () => {
  const run = inUnbufferedFrame("refreshed", { frameTakesFocusOn: "load" });
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.deepEqual(run.sent, ["leaveFrame", "NVDA+F5", "rebuild", "anchor"]);
});

test("our NVDA with no mode and the focus in no frame gets one NVDA+Space", async () => {
  const run = fake({}, "readingMode");
  run.nvda.focusMoved(null);
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.deepEqual(run.sent, ["current", "NVDA+Space", "current", "rebuild", "anchor"]);
});

test("NVDA that stays without a mode fails after three asks and one NVDA+Space", async () => {
  const run = fake({ stuck: true }, "readingMode");
  run.nvda.focusMoved(null);
  await assert.rejects(proveBrowseMode("dialogEscape", dialog, run.seams), { code: "browse-mode-not-proven" });
  assert.deepEqual(run.sent, ["current", "NVDA+Space", "current", "current"]);
});

test("a page that did not answer is not toggled for a missing mode", async () => {
  const run = fake({}, "readingMode");
  run.nvda.focusMoved(null);
  run.seams.readPage = async () => null;
  await assert.rejects(proveBrowseMode("dialogEscape", dialog, run.seams), { code: "browse-mode-not-proven" });
  assert.equal(count(run.sent, "NVDA+Space"), 0);
});

test("an ask that failed is not a missing mode: it is not toggled", async () => {
  const run = fake({}, "readingMode");
  run.seams.ask = async () => { throw new Error("timed out"); };
  await assert.rejects(proveBrowseMode("dialogEscape", dialog, run.seams), { code: "browse-mode-not-proven" });
  assert.equal(run.marks[0]![1].mode, null);
  assert.equal(count(run.sent, "NVDA+Space"), 0);
});

test("an NVDA+F5 that replaced the document is not followed by NVDA+Space", async () => {
  const run = fake({}, "refreshed");
  // NVDA has no buffer although the page says no frame has the focus, so the browser takes the key and reloads.
  run.nvda.focusMoved(null);
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.equal(run.world.origin, 2);
  assert.deepEqual(run.sent, ["NVDA+F5", "NVDA+F5", "rebuild", "anchor"]);
});

test("askByRefresh gives no mode for a key that replaced the document, whatever was heard", async () => {
  const log: string[] = [];
  const mode = await askByRefresh({
    refresh: async () => { log.push("Refreshed"); return { documentReplaced: true }; },
    listen: async () => undefined, spokenLog: async () => [...log], now: () => 0,
  });
  assert.equal(mode, null);
});

test("requestedWayBack takes \"toggle\" with our NVDA only", () => {
  assert.equal(requestedWayBack(undefined, "guidepup"), undefined);
  assert.equal(requestedWayBack(null, "own"), undefined);
  assert.equal(requestedWayBack("toggle", "own"), "toggle");
  assert.throws(() => requestedWayBack("toggle", "guidepup"), /browseModeWayBack needs screenReaderBackend "own"/);
  assert.throws(() => requestedWayBack("escape", "own"), /browseModeWayBack is "toggle", got "escape"/);
});

test("guidepup leaves a field that the reload focused, rather than reload the page at every ask", async () => {
  const run = fake();
  let inField = false;
  run.seams.ask = async () => {
    run.sent.push("NVDA+F5");
    if (inField) return null;
    if (run.sent.length > 1) return "browse";
    inField = true; // the first key reloads the page, which focuses its field
    return null;
  };
  run.seams.readPage = async () => ({ held: true, inFrame: false, inField });
  run.seams.focusDocument = async () => { run.sent.push("blur"); inField = false; };
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.deepEqual(run.sent, ["NVDA+F5", "blur", "NVDA+F5", "rebuild", "anchor"]);
  assert.deepEqual(steps(run), ["leaveField"]);
});

test("a field that had the focus at an ask that was answered is not left by it", async () => {
  const run = fake();
  run.nvda.focusEditable();
  run.seams.readPage = async () => ({ held: true, inFrame: false, inField: true });
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.equal(run.sent.includes("leaveFrame"), false);
});

test("a field inside a frame is left once, with the frame", async () => {
  const run = fake();
  let asked = 0;
  run.seams.ask = async () => (++asked === 1 ? null : "browse");
  let reads = 0;
  // The frame and its field take the focus with the load the first key made.
  run.seams.readPage = async () => {
    const framed = asked === 1 && ++reads === 2;
    return { held: true, inFrame: framed, inField: framed };
  };
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.deepEqual(steps(run), ["leaveFrame"]);
});
