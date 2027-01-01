/**
 * A11-913: BROWSE MODE IS PROVEN BY NVDA. `proveBrowseMode` and guidepup's question (A11-1117) over `createNvdaModeModel()`,
 * NVDA's own rule for the two modes: Escape does not leave a focus mode turned on with NVDA+Space.
 */
import { strict as assert } from "node:assert";
import { test } from "@rstest/core";

import { askByModeSound, modeSoundQuestion, proveBrowseMode, type BrowseModeProofSeams, type ModeSoundSeams, type ProbeExit, type SoundAsk } from "./browse-mode-proof.ts";
import { captureFault, FAULT, faultCode } from "./capture-faults.ts";
import { createNvdaModeModel } from "./fixtures/nvda-mode-model.ts";
import { QueueHeldError } from "./guidepup-session.ts";
import type { ModeSounds } from "./mode-sound.ts";

type World = {
  /** The document's `timeOrigin`. */
  origin: number;
  /** The page focuses its field at the next anchors: how many times. */
  refocus: number;
  /** The keyboard is in the browser's own controls. */
  keyboardLost: boolean;
  /** NVDA takes no toggle: it stays in focus mode, and plays no sound. */
  stuck: boolean;
  /** A frame is the page's active element. */
  inFrame: boolean;
  /** The page's return to the front puts the focus into a frame. */
  frameTakesFocusOnFront: boolean;
  /** `leaveFrame` does not move the focus. */
  frameHeld: boolean;
  /** NVDA has no buffer and can make none. */
  noBuffer: boolean;
  /** NVDA+Space cannot be sent: an earlier guidepup action holds the queue. */
  queueHeld: boolean;
  /** NVDA's mode cannot be told from its sounds, so every ask presses. */
  untold: boolean;
};

/**
 * The model's sounds, as `mode-sound.ts` gives them. A sound it has not played is one that never comes. `told` false is
 * a connection that cannot tell NVDA's mode.
 */
function soundsOf(heard: readonly ("browse" | "focus")[], told = true): ModeSounds {
  const at = (index: number) => (heard[index] ? { mode: heard[index]!, atMs: 0 } : null);
  const last = () => at(heard.length - 1);
  const reported = () => (told ? { mode: last()?.mode ?? "browse", ageMs: last() ? 0 : null } : null);
  return { count: () => heard.length, next: async (since) => at(since), last, reported };
}

type Backend = "modeSound" | "readingMode";

const still = async () => ({ focusEvents: 0, scroll: "0,0" });
const free = async () => undefined;

function fake(over: Partial<World> = {}, backend: Backend = "modeSound") {
  const nvda = createNvdaModeModel();
  const world: World = {
    origin: 1, refocus: 0, keyboardLost: false, stuck: false, inFrame: false, frameTakesFocusOnFront: false, frameHeld: false,
    noBuffer: false, queueHeld: false, untold: false, ...over,
  };
  const sent: string[] = [];
  const marks: Array<[string, Record<string, unknown>]> = [];
  let focusInField = false;
  if (world.noBuffer) nvda.focusMoved(null);
  const toggle = async () => {
    if (world.queueHeld) throw new QueueHeldError("press Escape");
    sent.push("NVDA+Space");
    if (!world.stuck && !(world.noBuffer && nvda.buffer() === null)) nvda.toggle();
  };
  const question = backend === "modeSound"
    ? modeSoundQuestion({ queueFree: free, press: toggle, sounds: soundsOf(nvda.heard, !world.untold), page: still, now: () => 0 })
    : undefined;
  const seams: BrowseModeProofSeams = {
    provenBy: backend,
    question,
    ask: question ? question.ask : async () => { sent.push("current"); return nvda.mode(); },
    toggle,
    readDocumentOrigin: async () => world.origin,
    leaveFocusMode: toggle,
    readPage: async () => ({ held: !world.keyboardLost, inFrame: world.inFrame }),
    bringToFront: async () => {
      sent.push("front");
      world.keyboardLost = false;
      if (world.frameTakesFocusOnFront) { world.inFrame = true; nvda.focusMoved(null); }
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
  return { nvda, world, sent, marks, seams, question };
}

/** The marks without their time, which is checked to be one. */
function marked(run: ReturnType<typeof fake>) {
  return run.marks.map(([event, { ms, ...fields }]) => {
    assert.equal(typeof ms, "number");
    delete fields.asked; // what each ask heard has its own tests
    return [event, fields];
  });
}

const exit: ProbeExit = { probe: "typing", field: "Your email address, edit", toggledOn: { origin: 1 } };

const count = (sent: string[], key: string) => sent.filter((one) => one === key).length;
/** What each ask heard: the sound each press was answered with, `-` for none. */
const heardBy = (asked: unknown) => (asked as SoundAsk[]).map((ask) => ask.sounds.map((sound) => sound?.mode ?? "-"));

test("after a landing by NVDA+Space, Escape alone leaves focus mode on; one press of the question leaves it", async () => {
  const run = fake();
  run.nvda.toggle();
  assert.equal(run.nvda.escape(), "reached-page");
  assert.equal(run.nvda.inFocusMode(), true, "the defect: anchorToTop's Escape is not an exit");

  await proveBrowseMode("typing", exit, run.seams);

  assert.equal(run.nvda.inFocusMode(), false);
  assert.deepEqual(run.sent, ["NVDA+Space", "rebuild", "anchor"]);
  assert.deepEqual(marked(run), [["typingBrowseRestored", {
    via: "anchorToTop", asks: 1, mode: "browse", provenBy: "modeSound", wayBack: [],
  }]]);
  assert.deepEqual(heardBy(run.marks[0]![1].asked), [["browse"]]);
});

test("NVDA that has played no sound since it started is in browse mode: nothing is pressed", async () => {
  const run = fake();
  await proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams);
  assert.deepEqual(run.sent, ["rebuild", "anchor"]);
  assert.deepEqual(marked(run), [["dialogEscapeBrowseRestored", {
    via: "anchorToTop", asks: 1, mode: "browse", provenBy: "lastModeSound", wayBack: [],
  }]]);
  assert.deepEqual((run.marks[0]![1].asked as SoundAsk[])[0]!.lastModeSound, { ageMs: null });
  assert.deepEqual(heardBy(run.marks[0]![1].asked), [[]]);
});

test("NVDA whose last sound was browse mode is not pressed, and the sound's age is marked", async () => {
  const run = fake();
  run.nvda.focusEditable();
  run.nvda.escape();
  await proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams);
  assert.deepEqual(run.sent, ["rebuild", "anchor"]);
  assert.deepEqual((run.marks[0]![1].asked as SoundAsk[])[0]!.lastModeSound, { ageMs: 0 });
});

test("a mode that cannot be told is asked with NVDA+Space, and the ask is marked as one that can move the focus", async () => {
  const run = fake({ untold: true });
  await proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams);
  assert.equal(run.nvda.inFocusMode(), false);
  assert.deepEqual(run.sent, ["NVDA+Space", "NVDA+Space", "rebuild", "anchor"]);
  assert.deepEqual(heardBy(run.marks[0]![1].asked), [["focus", "browse"]]);
  assert.equal((run.marks[0]![1].asked as SoundAsk[])[0]!.modeUntold, true);
  assert.equal(run.marks[0]![1].provenBy, "modeSound");
});

test("focus mode NVDA turned on by itself is left by one press", async () => {
  const run = fake();
  run.nvda.focusEditable();
  await proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams);
  assert.deepEqual(run.sent, ["NVDA+Space", "rebuild", "anchor"]);
});

test("a focus sound a new document has outdated: a silent press, then the browse sound", async () => {
  const run = fake();
  run.nvda.toggle();
  run.nvda.newDocument();
  await proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams);
  assert.deepEqual(heardBy(run.marks[0]![1].asked), [["-", "browse"]]);
  assert.equal(run.nvda.inFocusMode(), false);
  assert.equal((run.marks[0]![1].asked as SoundAsk[])[0]!.modeUntold, undefined);
});

test("a held queue is waited for before the mode is read, and one that stays held is not-asked with no key", async () => {
  const run = scripted([]);
  const order: string[] = [];
  const reported = () => { order.push("read"); return { mode: "browse" as const, ageMs: null }; };
  const sounds = { ...run.seams.sounds, reported };
  await askByModeSound({ ...run.seams, sounds, queueFree: async () => { order.push("waited"); } });
  assert.deepEqual(order, ["waited", "read"]);

  const held = await askByModeSound({ ...run.seams, sounds, queueFree: async () => { throw new QueueHeldError("press Escape"); } });
  assert.deepEqual([held.outcome, held.heldBy, held.presses, held.modeUntold, run.presses()], ["not-sent", "press Escape", 0, undefined, 0]);
});

test("a key that could not be sent in a mode that cannot be told is not marked as one that can move the focus", async () => {
  const run = scripted([]);
  const asked = await askByModeSound({ ...run.seams, press: async () => { throw new QueueHeldError("press Escape"); } });
  assert.deepEqual([asked.outcome, asked.modeUntold], ["not-sent", undefined]);

  const failed = await askByModeSound({ ...run.seams, press: async () => { throw new Error("timed out"); } });
  assert.deepEqual([failed.error, "heldBy" in failed], ["timed out", false], "only a held queue names what held it");
});

/** NVDA answering each press with the next of `answers`; `null` is a press it says nothing to. */
function scripted(answers: ("browse" | "focus" | null)[]) {
  const heard: ("browse" | "focus")[] = [];
  let presses = 0;
  const seams: ModeSoundSeams = {
    queueFree: free, press: async () => { const answer = answers[presses++]; if (answer) heard.push(answer); },
    sounds: soundsOf(heard, false), page: still, now: () => 0,
  };
  return { seams, presses: () => presses };
}

test("presses end at browse mode, at two silent ones in a row, or at three", async () => {
  const cases: [("browse" | "focus" | null)[], string, number][] = [
    [[null, "focus", "browse"], "browse", 3],
    [["browse"], "browse", 1],
    [[null, null], "silent", 2],
    [["focus", null, null], "silent", 3],
    [[null, "focus", null], "focus", 3],
    [["focus", "focus", "focus"], "focus", 3],
  ];
  for (const [answers, outcome, presses] of cases) {
    const run = scripted([...answers, "browse"]);
    assert.deepEqual([(await askByModeSound(run.seams)).outcome, run.presses()], [outcome, presses], String(answers));
  }
});

test("a fault a step carries is the capture's, not an answer, and so is another cause of no answer", async () => {
  const closed = fake({}, "readingMode");
  closed.seams.ask = async () => { throw captureFault(FAULT.OWN_NVDA_SOCKET_CLOSED, "closed"); };
  await assert.rejects(proveBrowseMode("typing", exit, closed.seams), { code: "own-nvda-socket-closed" });
  const mute = fake({ stuck: true, untold: true });
  mute.seams.refuseOtherCause = async () => { throw captureFault(FAULT.SCREEN_READER_MUTE, "mute"); };
  await assert.rejects(proveBrowseMode("typing", exit, mute.seams), { code: "screen-reader-mute" });
});

test("a press that fails with a fault is the capture's own, not a key that was not sent", async () => {
  const run = fake();
  const question = modeSoundQuestion({
    queueFree: free, press: async () => { throw captureFault(FAULT.OWN_NVDA_SOCKET_CLOSED, "closed"); },
    sounds: soundsOf([], false), page: still, now: () => 0,
  });
  run.seams.ask = question.ask;
  await assert.rejects(proveBrowseMode("typing", exit, run.seams), { code: "own-nvda-socket-closed" });
});

/** The failure of a restore, with the reason its message and mark give and what `refuseOtherCause` was told. */
async function failure(run: ReturnType<typeof fake>) {
  let told: string | undefined;
  run.seams.refuseOtherCause = async (reason) => { told = reason; };
  let message = "";
  await assert.rejects(proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams), (error: Error) => {
    message = error.message;
    return faultCode(error) === "browse-mode-not-proven";
  });
  return { message, reason: run.marks[0]![1].reason, told };
}

test("no buffer that NVDA can make: two silent presses an ask, and the reason is no-buffer", async () => {
  const run = fake({ noBuffer: true, untold: true });
  assert.deepEqual(await failure(run), {
    message: "after the dialog probe on no field, NVDA is not known to be in browse mode after 3 checks (no-buffer)",
    reason: "no-buffer", told: "no-buffer",
  });
  assert.equal(count(run.sent, "NVDA+Space"), 6);
  assert.equal(run.marks[0]![1].mode, null);
});

test("no buffer until NVDA+Space makes one is proven", async () => {
  const run = fake({ untold: true });
  run.nvda.focusMoved(null);
  await proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams);
  assert.equal(run.nvda.buffer(), "page");
  assert.deepEqual(run.sent, ["NVDA+Space", "rebuild", "anchor"]);
});

/** NVDA that goes back to focus mode as soon as a press has left it. */
function focusComesBack() {
  const heard: ("browse" | "focus")[] = [];
  const run = fake();
  const question = modeSoundQuestion({
    queueFree: free, press: async () => { heard.push("focus"); }, sounds: soundsOf(heard, false), page: still, now: () => 0,
  });
  Object.assign(run.seams, { question, ask: question.ask });
  return { run, heard };
}

test("focus mode that comes back each time is focus-mode, and nothing was anchored", async () => {
  const { run, heard } = focusComesBack();
  assert.deepEqual(await failure(run), {
    message: "after the dialog probe on no field, NVDA is in focus mode after 3 checks (focus-mode)",
    reason: "focus-mode", told: "focus-mode",
  });
  assert.equal(heard.length, 9, "three presses an ask, three asks");
  assert.equal(run.sent.includes("anchor"), false);
});

test("a key that could not be sent is not-asked, naming what held the queue, not an answer of NVDA's", async () => {
  const run = fake({ queueHeld: true, untold: true });
  assert.deepEqual(await failure(run), {
    message: "after the dialog probe on no field, NVDA was not asked for its mode (not-asked): " +
      "guidepup's queue was still held by press Escape",
    reason: "not-asked", told: "not-asked",
  });
  assert.equal((run.marks[0]![1].asked as SoundAsk[])[0]!.heldBy, "press Escape");
});

test("a focus mode sound after the answer makes it void, and NVDA is asked again", async () => {
  const run = fake();
  const anchor = run.seams.anchor;
  let anchors = 0;
  // The page takes the focus back into a field and clears it again before the field check reads the page.
  run.seams.anchor = async () => { await anchor(); if (++anchors === 1) run.nvda.focusEditable(); };
  await proveBrowseMode("typing", exit, run.seams);
  assert.equal(run.nvda.inFocusMode(), false);
  assert.deepEqual([run.marks[0]![1].asks, anchors], [2, 2]);
});

test("a focus mode sound after the last anchor is not proven", async () => {
  const run = fake();
  const anchor = run.seams.anchor;
  // NVDA's Escape leaves a focus mode it turned on itself, so each anchor is followed by the page's own focus.
  run.seams.anchor = async () => { await anchor(); run.nvda.focusEditable(); };
  assert.equal((await failure(run)).reason, "focus-mode");
});

test("a field focused again after the anchor is caught and asked about again", async () => {
  const run = fake({ refocus: 1 });
  run.nvda.toggle();
  await proveBrowseMode("typing", exit, run.seams);
  assert.equal(run.nvda.inFocusMode(), false);
  assert.deepEqual(run.sent, ["NVDA+Space", "rebuild", "anchor", "NVDA+Space", "anchor"]);
  assert.deepEqual([run.marks[0]![1].asks, run.marks[0]![1].mode], [2, "browse"]);
});

test("a page that takes focus into a field after the last ask is not proven", async () => {
  const run = fake({ refocus: 1 }, "readingMode");
  let asked = 0;
  run.seams.ask = async () => (++asked < 3 ? "focus" : "browse");
  await assert.rejects(proveBrowseMode("typing", exit, run.seams), /NVDA is not known to be in browse mode after 3 checks$/);
});

test("a browse answer outdated by a field, with no ask left, says so", async () => {
  const run = fake({ refocus: 1 });
  const ask = run.seams.question!.ask;
  let asked = 0;
  run.seams.ask = async () => { const answer = await ask(); return ++asked < 3 ? null : answer; };
  // Automatic switching is off after a toggle by hand, so the field's focus plays no sound.
  run.seams.clearedAField = async () => true;
  run.seams.anchor = async () => undefined;
  assert.equal((await failure(run)).reason, "answer-outdated");
});

test("each ask records whether the page saw a focus event or scrolled", async () => {
  const signs = (focusEvents: number | null, scroll: string | null) => ({ focusEvents, scroll });
  const moved = async (before: ReturnType<typeof signs>, after: ReturnType<typeof signs>) => {
    const reads = [before, after];
    const seams: ModeSoundSeams = { queueFree: free, press: async () => undefined, sounds: soundsOf([]), page: async () => reads.shift()!, now: () => 0 };
    const asked = await askByModeSound(seams);
    return [asked.focusMoved, asked.scrolled];
  };
  assert.deepEqual(await moved(signs(4, "0,0"), signs(5, "0,0")), [true, false]);
  assert.deepEqual(await moved(signs(5, "0,0"), signs(5, "0,900")), [false, true]);
  assert.deepEqual(await moved(signs(5, "0,0"), signs(null, null)), [null, null]);
  assert.deepEqual(await moved(signs(null, null), signs(5, "0,0")), [null, null]);
});

test("each sound is recorded with how long after its press it came", async () => {
  const now = 100;
  const sounds: ModeSounds = { count: () => 0, reported: () => null, last: () => null, next: async () => ({ mode: "browse", atMs: now + 40 }) };
  const asked = await askByModeSound({ queueFree: free, press: async () => undefined, sounds, page: still, now: () => now });
  assert.deepEqual(asked.sounds, [{ mode: "browse", afterMs: 40 }]);
});

test("a screen reader that can be asked its mode is asked, and no sound is waited for", async () => {
  const run = fake({}, "readingMode");
  run.nvda.toggle();
  await proveBrowseMode("arrowNav", { probe: "arrow", field: "Yes, radio button" }, run.seams);
  assert.deepEqual(run.sent, ["current", "NVDA+Space", "current", "rebuild", "anchor"]);
  assert.equal(run.marks[0]![1].provenBy, "readingMode");
  assert.equal("asked" in run.marks[0]![1], false);
});

test("our NVDA: the probe's NVDA+Space is undone, except on a document that replaced the probe's", async () => {
  const run = fake({}, "readingMode");
  run.nvda.toggle();
  await proveBrowseMode("typing", exit, run.seams);
  assert.deepEqual([run.marks[0]![1].via, run.sent[0]], ["toggle", "NVDA+Space"]);

  const replaced = fake({ origin: 2 }, "readingMode");
  await proveBrowseMode("typing", exit, replaced.seams);
  assert.deepEqual([replaced.marks[0]![1].via, replaced.sent.includes("NVDA+Space")], ["anchorToTop", false]);
});

test("after 3 failed asks the fault names the probe, the field and the mode, and nothing was anchored", async () => {
  const run = fake({ stuck: true }, "readingMode");
  run.nvda.toggle();
  await assert.rejects(proveBrowseMode("typing", exit, run.seams), (error: Error) => {
    assert.equal(faultCode(error), "browse-mode-not-proven");
    assert.equal(error.message, "after the typing probe on \"Your email address, edit\", NVDA is in focus mode after 3 checks");
    return true;
  });
  assert.equal(run.sent.includes("anchor"), false);
  assert.deepEqual(marked(run), [["typingBrowseRestored", {
    via: "toggle", asks: 3, mode: "focus", provenBy: null,
    wayBack: [{ step: "undoToggle", mode: "focus" }, { step: "toggle", mode: "focus" }, { step: "toggle", mode: "focus" }],
  }]]);
});

test("a keyboard lost to the browser is brought back to the page before the question", async () => {
  const run = fake({ keyboardLost: true, untold: true });
  await proveBrowseMode("dialogEscape", { probe: "dialog", field: null }, run.seams);
  assert.deepEqual(run.sent, ["front", "NVDA+Space", "NVDA+Space", "rebuild", "anchor"]);
});

// ---- A11-1112: one way back, also from a frame with no buffer and from the browser's own controls ------------------

const dialog: ProbeExit = { probe: "dialog", field: null };
const READERS = ["modeSound", "readingMode"] as const;
const steps = (run: ReturnType<typeof fake>) => (run.marks[0]![1].wayBack as Array<{ step: string }>).map((one) => one.step);

/** The focus on the document of a frame, for which NVDA has no buffer. */
function inUnbufferedFrame(backend: (typeof READERS)[number], over: Partial<World> = {}) {
  const run = fake({ inFrame: true, ...over }, backend);
  run.nvda.focusMoved(null);
  return run;
}

for (const backend of READERS) {
  test(`${backend}: the focus in a frame with no buffer ends proven, in the page's own document`, async () => {
    const run = inUnbufferedFrame(backend);
    await proveBrowseMode("dialogEscape", dialog, run.seams);
    assert.equal(run.marks[0]![1].provenBy, backend === "modeSound" ? "lastModeSound" : backend);
    assert.deepEqual([run.world.inFrame, run.nvda.buffer()], [false, "page"]);
    assert.deepEqual(steps(run), ["leaveFrame"]);
  });

  test(`${backend}: a keyboard in the browser's tab bar ends proven`, async () => {
    const run = fake({ keyboardLost: true }, backend);
    run.nvda.focusMoved(null);
    run.seams.bringToFront = async () => { run.world.keyboardLost = false; run.nvda.focusMoved("page"); };
    await proveBrowseMode("dialogEscape", dialog, run.seams);
    assert.equal(run.marks[0]![1].provenBy, backend === "modeSound" ? "lastModeSound" : backend);
    assert.deepEqual(steps(run), ["front"]);
  });

  test(`${backend}: the tab bar, then a frame that takes the focus, ends proven`, async () => {
    const run = fake({ keyboardLost: true, frameTakesFocusOnFront: true }, backend);
    run.nvda.focusMoved(null);
    await proveBrowseMode("dialogEscape", dialog, run.seams);
    assert.equal(run.marks[0]![1].provenBy, backend === "modeSound" ? "lastModeSound" : backend);
    assert.deepEqual(steps(run), ["front", "leaveFrame"]);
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

test("guidepup presses nothing before the frame is left", async () => {
  const run = inUnbufferedFrame("modeSound");
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.equal(run.sent[0], "leaveFrame");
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

// ---- A11-1116: the page is reached before NVDA is asked, and NVDA is told whether it is there to be waited for -------

/** Our NVDA, with what each ask was told. */
function askedOfOurs(over: Partial<World> = {}) {
  const run = fake(over, "readingMode");
  const expected: boolean[] = [];
  const ask = run.seams.ask;
  run.seams.ask = async (told) => { expected.push(told.pageExpected); return ask(told); };
  return { ...run, expected };
}

test("our NVDA with the keyboard in the tab bar: the page is brought to the front, then one ask proves it", async () => {
  const run = askedOfOurs({ keyboardLost: true });
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.deepEqual(run.sent, ["front", "current", "rebuild", "anchor"]);
  assert.deepEqual(run.expected, [true]);
  assert.equal("askFailures" in run.marks[0]![1], false);
});

test("our NVDA with the focus in a frame: the frame is left before the first ask", async () => {
  const run = askedOfOurs({ inFrame: true });
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.deepEqual(run.sent.slice(0, 2), ["leaveFrame", "current"]);
});

test("a page that did not answer is not one NVDA is told to wait for", async () => {
  const run = askedOfOurs();
  run.seams.readPage = async () => null;
  await proveBrowseMode("dialogEscape", dialog, run.seams);
  assert.deepEqual(run.expected, [false]);
});

test("why each ask of our NVDA failed is in the mark", async () => {
  const run = fake({}, "readingMode");
  run.seams.ask = async () => { throw new Error("no document in 5000 ms: NVDA found no focus object"); };
  await assert.rejects(proveBrowseMode("dialogEscape", dialog, run.seams), { code: "browse-mode-not-proven" });
  assert.deepEqual(run.marks[0]![1].askFailures, Array(3).fill("no document in 5000 ms: NVDA found no focus object"));
});
