/**
 * BROWSE MODE IS PROVEN BY NVDA AFTER A PROBE THAT CAN LEAVE FOCUS MODE ON (A11-913).
 *
 * `anchorToTop`'s Escape does not leave a focus mode turned on with NVDA+Space, and the page's focus read says nothing
 * about NVDA's mode. So the dialog, arrow and typing probes ask NVDA, over seams so it is tested without NVDA: our own
 * NVDA says its mode, and guidepup's says it with its mode sounds (`mode-sound.ts`).
 * A capture that cannot prove it fails before any further key.
 *
 * GUIDEPUP'S NVDA IS NOT PRESSED WHEN IT HAS ALREADY SAID BROWSE MODE (A11-1117). A press from browse mode goes into
 * focus mode, and NVDA then focuses the control under its cursor (`browseMode.py`, `_set_disableAutoPassThrough`), which
 * the probes after it read. So the last mode sound is the answer. NVDA+Space is pressed when that was focus mode, and
 * when it cannot be told, until the browse mode sound is heard: it is a global command (`globalCommands.py`,
 * `script_toggleVirtualBufferPassThrough`), so no key of it loads, scrolls or types into the page.
 *
 * THERE IS ONE WAY BACK, FOR EVERY PROBE AND BOTH READERS (A11-1112). The page is brought to the front, the focus is put
 * back on the page's own document when a frame has it, and only then is focus mode left. NVDA's answer proves browse
 * mode only while the page says that no frame has the focus: a frame can have a buffer of its own, or none.
 * The page is reached before NVDA is asked at all, and NVDA is told whether the page is there to be waited for
 * (A11-1116).
 */
import { captureFault, FAULT, faultCode } from "./capture-faults.ts";
import { errorText } from "./error-text.ts";
import { QueueHeldError } from "./guidepup-session.ts";
import type { ModeSounds } from "./mode-sound.ts";
import type { ReadingMode } from "./screen-reader-session.ts";

/** The last guard on the wait for one mode sound; the sound itself ends it. */
export const MODE_SOUND_MS = 3_000;

/** NVDA+Space is pressed at most this often in one ask: a silent first press, then focus mode, then browse mode. */
const MAX_PRESSES = 3;
/** With a buffer a press that says nothing is followed by one that sounds, because it flips the mode. */
const SILENT_PRESSES_FOR_NO_ANSWER = 2;

/** How many times NVDA is asked, at most, in one restore. */
const MAX_ASKS = 3;

/** `null` where the page did not say. */
export type PageSigns = { focusEvents: number | null; scroll: string | null };

export type ModeSoundSeams = {
  /** Wait for an earlier guidepup action that has not ended; throws `QueueHeldError` when it still has not. */
  queueFree: () => Promise<void>;
  /** NVDA+Space, sent without waiting for NVDA to stop speaking or to start. */
  press: () => Promise<unknown>;
  sounds: ModeSounds;
  /** What NVDA's focus sync can change on the page: its count of focus events and its scroll position. */
  page: () => Promise<PageSigns>;
  now: () => number;
};

/** `silent`: NVDA answered nothing. `not-sent`: the key never left, so NVDA was asked nothing. */
type SoundOutcome = ReadingMode | "silent" | "not-sent";

/**
 * One ask: what each sent press was answered with (`null` when the limit passed), and whether the page saw a focus event
 * or moved its scroll. `lastModeSound` is set when nothing was pressed because NVDA had said browse mode, with that
 * sound's age (`null`: none since NVDA started). `modeUntold` marks a press made without knowing the mode, which can
 * move the focus. `heldBy` names the guidepup action a key that was not sent waited for.
 */
export type SoundAsk = {
  outcome: SoundOutcome;
  presses: number;
  sounds: ({ mode: ReadingMode; afterMs: number } | null)[];
  focusMoved: boolean | null;
  scrolled: boolean | null;
  error?: string;
  heldBy?: string;
  lastModeSound?: { ageMs: number | null };
  modeUntold?: true;
};

/** The ask that sent nothing more, because `error` kept it from going out. A fault is the capture's own. */
function notSent(error: unknown, sounds: SoundAsk["sounds"]): Omit<SoundAsk, "focusMoved" | "scrolled"> {
  if (faultCode(error)) throw error;
  return {
    outcome: "not-sent", presses: sounds.length, sounds, error: String((error as Error).message ?? error),
    ...(error instanceof QueueHeldError && { heldBy: error.action }),
  };
}

async function pressUntilBrowse(seams: ModeSoundSeams): Promise<Omit<SoundAsk, "focusMoved" | "scrolled">> {
  const sounds: SoundAsk["sounds"] = [];
  let silentInARow = 0;
  let lastHeard: ReadingMode | null = null;
  const noAnswer = () => silentInARow >= SILENT_PRESSES_FOR_NO_ANSWER;
  while (sounds.length < MAX_PRESSES && !noAnswer() && lastHeard !== "browse") {
    const since = seams.sounds.count();
    const pressedAt = seams.now();
    try {
      await seams.press();
    } catch (error) {
      return notSent(error, sounds);
    }
    const heard = await seams.sounds.next(since, MODE_SOUND_MS);
    sounds.push(heard && { mode: heard.mode, afterMs: heard.atMs - pressedAt });
    silentInARow = heard ? 0 : silentInARow + 1;
    lastHeard = heard?.mode ?? lastHeard;
  }
  return { outcome: (noAnswer() ? null : lastHeard) ?? "silent", presses: sounds.length, sounds };
}

const changed = <T>(before: T | null, after: T | null): boolean | null =>
  before === null || after === null ? null : before !== after;

/** NVDA's last word when it was browse mode, and otherwise the presses that bring it there. */
async function answerBrowse(seams: ModeSoundSeams): Promise<Omit<SoundAsk, "focusMoved" | "scrolled">> {
  // A key still queued would change the mode after it was read.
  try {
    await seams.queueFree();
  } catch (error) {
    return notSent(error, []);
  }
  const reported = seams.sounds.reported();
  if (reported?.mode === "browse") return { outcome: "browse", presses: 0, sounds: [], lastModeSound: { ageMs: reported.ageMs } };
  const pressed = await pressUntilBrowse(seams);
  return { ...pressed, ...(!reported && pressed.presses > 0 && { modeUntold: true as const }) };
}

export async function askByModeSound(seams: ModeSoundSeams): Promise<SoundAsk> {
  const unread: PageSigns = { focusEvents: null, scroll: null };
  const before = await seams.page().catch(() => unread);
  const asked = await answerBrowse(seams);
  const after = await seams.page().catch(() => unread);
  return { ...asked, focusMoved: changed(before.focusEvents, after.focusEvents), scrolled: changed(before.scroll, after.scroll) };
}

/** guidepup's question as the proof asks it, with what each ask heard. */
export function modeSoundQuestion(seams: ModeSoundSeams) {
  const asks: SoundAsk[] = [];
  return {
    asks,
    /** `null` when NVDA answered nothing. Throws when the key could not be sent. */
    async ask(): Promise<ReadingMode | null> {
      const asked = await askByModeSound(seams);
      asks.push(asked);
      if (asked.outcome === "not-sent") throw new Error(asked.error);
      return asked.outcome === "silent" ? null : asked.outcome;
    },
    /** NVDA played its focus mode sound after the last answer: a page that took the focus back into a field. */
    focusSoundSinceAnswer: (): boolean => asks.at(-1)?.outcome === "browse" && seams.sounds.last()?.mode === "focus",
  };
}

export type ModeSoundQuestion = ReturnType<typeof modeSoundQuestion>;

/** Why guidepup's browse mode was not proven. `answer-outdated`: a frame or a field took the focus after a browse answer. */
export type NotProvenReason = "focus-mode" | "no-buffer" | "not-asked" | "answer-outdated";

function whyNotProven(question: ModeSoundQuestion): NotProvenReason {
  const outcome = question.asks.at(-1)?.outcome;
  if (outcome === "not-sent") return "not-asked";
  if (outcome === "silent") return "no-buffer";
  return outcome === "focus" || question.focusSoundSinceAnswer() ? "focus-mode" : "answer-outdated";
}

/**
 * `held` is `false` only when the document says it does not hold the keyboard; `inFrame`, when a frame is its active
 * element.
 */
export type PageFocus = { held: boolean; inFrame: boolean };

/** A step of the way back, and the mode NVDA gave at the next ask; `null` when it gave none, or was not asked again. */
export type WayBackStep = { step: "undoToggle" | "front" | "leaveFrame" | "toggle"; mode: ReadingMode | null };

export type BrowseModeProofSeams = {
  /**
   * NVDA's mode, or `null` when it cannot be told. `pageExpected`: the page answered, and holds the keyboard or was
   * just brought to the front.
   */
  ask: (expected: { pageExpected: boolean }) => Promise<ReadingMode | null>;
  /** A `modeSound` proof that pressed nothing is marked `lastModeSound`. */
  provenBy: "readingMode" | "modeSound";
  /** Set for `modeSound`: the question `ask` puts, with what it heard. */
  question?: ModeSoundQuestion | undefined;
  /** NVDA+Space: the probe's own toggle into focus mode, undone. */
  toggle: () => Promise<unknown>;
  /** `performance.timeOrigin`, which differs once the document is replaced; `null` when it cannot be read. */
  readDocumentOrigin: () => Promise<number | null>;
  /** The remedy between two asks when our NVDA says focus mode. */
  leaveFocusMode: () => Promise<unknown>;
  /** Where the focus is, as the page says it; `null` when it did not say. */
  readPage: () => Promise<PageFocus | null>;
  bringToFront: () => Promise<unknown>;
  /** Put the focus back on the page's own document, out of a frame. It presses no key. */
  focusDocument: () => Promise<unknown>;
  /** Rebuild the buffer of a reused window. */
  rebuild: () => Promise<unknown>;
  anchor: () => Promise<unknown>;
  /** Throws the fault of another cause of no answer (a mute screen reader, another window), which a retry can cure. */
  refuseOtherCause: (reason?: NotProvenReason) => Promise<unknown>;
  /** The focus read after the anchor. True when it found focus not clear and ran the check that takes it out. */
  clearedAField: () => Promise<boolean>;
  mark: (event: string, fields: Record<string, unknown>) => void;
};

/** What the probe leaves behind: its name for the message, where it was, and whether it toggled focus mode on. */
export type ProbeExit = {
  probe: string;
  field: string | null;
  /** Set when the probe pressed NVDA+Space: the document it did that on. */
  toggledOn?: { origin: number | null } | undefined;
};

/** A step that failed is not an answer, but a fault it carries is the capture's own (our NVDA's, which a retry cures). */
function unlessFault<T>(fallback: T) {
  return (error: unknown): T => {
    if (faultCode(error)) throw error;
    return fallback;
  };
}

/**
 * NVDA+Space again, except where it could turn focus mode ON: a new document already starts in browse mode. Guidepup's
 * question presses NVDA+Space until browse mode is heard, so it undoes the toggle itself.
 */
async function undoToggle(toggledOn: ProbeExit["toggledOn"], seams: BrowseModeProofSeams): Promise<boolean> {
  if (!toggledOn || seams.provenBy !== "readingMode") return false;
  const now = await seams.readDocumentOrigin().catch(() => null);
  if (toggledOn.origin !== null && now !== null && now !== toggledOn.origin) return false;
  return seams.toggle().then(() => true, unlessFault(false));
}

/** The steps of one restore, each given the mode NVDA answered next. */
function wayBackRecord() {
  const steps: WayBackStep[] = [];
  let answered = 0;
  return {
    steps,
    took(step: WayBackStep["step"]): void { steps.push({ step, mode: null }); },
    answer(mode: ReadingMode | null): void {
      for (const taken of steps.slice(answered)) taken.mode = mode;
      answered = steps.length;
    },
  };
}

type WayBack = ReturnType<typeof wayBackRecord>;

const readPage = (seams: BrowseModeProofSeams) => seams.readPage().catch(() => null);

/** Put the focus back on the page's own document when a frame has it. True when it did. */
async function leftFrame(page: PageFocus | null, seams: BrowseModeProofSeams, record: WayBack): Promise<boolean> {
  if (!page?.inFrame) return false;
  await seams.focusDocument().catch(unlessFault(undefined));
  record.took("leaveFrame");
  return true;
}

/** Bring the keyboard to the page's own document. `moved` when a step was needed, which NVDA is asked about first. */
async function reachPage(seams: BrowseModeProofSeams, record: WayBack) {
  let page = await readPage(seams);
  const lost = page !== null && !page.held;
  if (lost) {
    await seams.bringToFront().catch(unlessFault(undefined));
    record.took("front");
    page = await readPage(seams);
  }
  return { page, moved: await leftFrame(page, seams, record) || lost };
}

/** The asks of one restore, shared by the two places that ask, so they are `MAX_ASKS` in all. */
function asker(seams: BrowseModeProofSeams) {
  const state = { asks: 0, mode: null as ReadingMode | null };
  const record = wayBackRecord();
  /** Why each ask that failed did. guidepup's are in what each ask heard. */
  const askFailures: string[] = [];
  // NVDA+Space for a missing mode is pressed once: a second press could undo the first.
  let toggledForNoMode = false;

  /** `undefined` for an ask that failed, which says nothing about NVDA's mode. */
  async function ask() {
    // A frame can have a buffer of its own, so it is left before NVDA is asked (A11-1112), and NVDA has none to give
    // while the keyboard is outside the page (A11-1116).
    const { page } = await reachPage(seams, record);
    state.asks += 1;
    const answer = await seams.ask({ pageExpected: page !== null }).catch((error: unknown) => {
      if (faultCode(error)) throw error;
      askFailures.push(errorText(error));
      return undefined;
    });
    state.mode = answer ?? null;
    record.answer(state.mode);
    return answer;
  }

  /** Guidepup's question is its own remedy: only the page is reached again for it. */
  async function remedy(answer: ReadingMode | null | undefined) {
    const { page, moved } = await reachPage(seams, record);
    if (moved || seams.provenBy !== "readingMode") return;
    if (answer === "focus") {
      await seams.leaveFocusMode().catch(unlessFault(undefined));
      record.took("toggle");
      return;
    }
    // Our NVDA says `null` where the focus has no buffer, and NVDA+Space makes it find one.
    if (answer !== null || !page || toggledForNoMode) return;
    toggledForNoMode = true;
    await seams.toggle().catch(unlessFault(undefined));
    record.took("toggle");
  }

  return {
    state,
    record,
    askFailures,
    async untilBrowse(): Promise<boolean> {
      while (state.asks < MAX_ASKS) {
        const answer = await ask();
        if (answer === "browse") return true;
        if (state.asks < MAX_ASKS) await remedy(answer);
      }
      return false;
    },
  };
}

/**
 * Ask, anchor, and ask again when the page had put focus back in a field or a frame: NVDA's earlier answer predates that.
 * Proven only while no frame has the focus.
 */
async function anchorInBrowseMode(nvda: ReturnType<typeof asker>, seams: BrowseModeProofSeams): Promise<boolean> {
  if (!(await nvda.untilBrowse())) return false;
  await seams.rebuild();
  await seams.anchor();
  const field = await seams.clearedAField();
  const frame = await leftFrame(await readPage(seams), seams, nvda.record);
  const focusSound = seams.question?.focusSoundSinceAnswer() === true;
  if (!field && !frame && !focusSound) return true;
  // Out of asks means the last answer predates the field or the frame.
  if (nvda.state.asks >= MAX_ASKS || !(await nvda.untilBrowse())) return false;
  await seams.anchor();
  return !(await readPage(seams))?.inFrame && seams.question?.focusSoundSinceAnswer() !== true;
}

const MODE_WORDS: Record<ReadingMode, string> = { browse: "browse mode", focus: "focus mode" };

type Failure = { asks: number; mode: ReadingMode | null; reason?: NotProvenReason | undefined; notSent?: SoundAsk | undefined };

function notProvenMessage(exit: ProbeExit, { asks, mode, reason, notSent }: Failure): string {
  const where = exit.field ? `on "${exit.field}"` : "on no field";
  if (reason === "not-asked") {
    return `after the ${exit.probe} probe ${where}, NVDA was not asked for its mode (not-asked): ${notSent?.error}`;
  }
  // A "browse" answer that a field focused since has outdated is not a mode NVDA is known to be in.
  const state = mode === "focus" ? `is in ${MODE_WORDS.focus}` : "is not known to be in browse mode";
  const why = reason ? ` (${reason})` : "";
  return `after the ${exit.probe} probe ${where}, NVDA ${state} after ${asks} checks${why}`;
}

const proofSource = ({ provenBy, question }: BrowseModeProofSeams) =>
  question?.asks.at(-1)?.lastModeSound ? "lastModeSound" : provenBy;

/**
 * Leave the probe in browse mode, proven by NVDA, with the cursor at the top. Marks `<label>BrowseRestored` with what
 * was proven, the way back's steps and its time, and throws `browse-mode-not-proven` when nothing was. guidepup's mark
 * also holds what each ask heard, and why nothing was proven.
 */
export async function proveBrowseMode(label: string, exit: ProbeExit, seams: BrowseModeProofSeams): Promise<void> {
  const startedAt = Date.now();
  const toggled = await undoToggle(exit.toggledOn, seams);
  const nvda = asker(seams);
  if (toggled) nvda.record.took("undoToggle");
  const proven = await anchorInBrowseMode(nvda, seams);
  const { asks, mode } = nvda.state;
  const { question } = seams;
  const reason = proven || !question ? undefined : whyNotProven(question);
  seams.mark(`${label}BrowseRestored`, {
    via: toggled ? "toggle" : "anchorToTop", asks, mode, provenBy: proven ? proofSource(seams) : null,
    wayBack: nvda.record.steps, ms: Date.now() - startedAt,
    ...(question ? { asked: question.asks } : nvda.askFailures.length > 0 && { askFailures: nvda.askFailures }),
    ...(reason && { reason }),
  });
  if (proven) return;
  await seams.refuseOtherCause(reason);
  throw captureFault(FAULT.BROWSE_MODE_NOT_PROVEN, notProvenMessage(exit, { ...nvda.state, reason, notSent: question?.asks.at(-1) }));
}
