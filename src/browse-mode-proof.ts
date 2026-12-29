/**
 * BROWSE MODE IS PROVEN BY NVDA AFTER A PROBE THAT CAN LEAVE FOCUS MODE ON (A11-913).
 *
 * `anchorToTop`'s Escape does not leave a focus mode turned on with NVDA+Space, and the page's focus read says nothing
 * about NVDA's mode. So the dialog, arrow and typing probes ask NVDA, over seams so it is tested without NVDA: our own
 * NVDA says its mode, and guidepup's is heard answering NVDA+F5 with "Refreshed", which it does in browse mode only.
 * A capture that cannot prove it fails before any further key.
 *
 * THERE IS ONE WAY BACK, FOR EVERY PROBE AND BOTH READERS (A11-1112). The page is brought to the front, the focus is put
 * back on the page's own document when a frame has it, and only then is focus mode left. NVDA's answer proves browse
 * mode only while the page says that no frame has the focus: a frame can have a buffer of its own, or none.
 */
import { captureFault, FAULT, faultCode } from "./capture-faults.ts";
import { BUFFER_READY_BUDGET_MS } from "./capture-pure.ts";
import type { ReadingMode } from "./screen-reader-session.ts";

/**
 * NVDA's OWN signals for "the virtual buffer is still building" and "it finished".
 *
 * Read out of NVDA's source rather than inferred from behaviour (`source/virtualBuffers/__init__.py`):
 *
 *   def _loadProgress(self):
 *     # Translators: Reported while loading a document.
 *     ui.message(_("Loading document..."))
 *
 *   def _get_isReady(self):
 *     return bool(self.VBufHandle and not self.isLoading)
 *
 * and in `_loadBufferDone`, `ui.message(_("Refreshed"))` followed by `event_treeInterceptor_gainFocus()`.
 *
 * Two facts that change what a capture should do. The buffer is filled by a **daemon thread with no timeout**,
 * so on a large DOM `isLoading` simply stays true for as long as it takes — and NVDA says so out loud after one
 * second. A blank title during that window is not a broken page, it is "we asked too early", and this project's
 * own first rule is that those must never be the same observation. Reactivating Edge in that window, which is
 * what the code did, cannot help: the browser is fine and NVDA is busy.
 *
 * **These strings are translated.** The guests run English NVDA, so matching them is sound here and stated as a
 * limitation rather than pretended away; a non-English guest falls back to the budget, which is why the budget
 * still exists.
 */
export const NVDA_LOADING_RE = /loading document/i;
export const NVDA_REFRESHED_RE = /\brefreshed\b/i;

/** How long NVDA+F5 waits for the first phrase of its answer. NVDA says "Loading document..." after one second. */
export const REFRESH_ANSWER_MS = 3_000;
/** One wait for the end of a load that was announced. */
export const LOAD_LISTEN_MS = 5_000;

/** How many times NVDA is asked, at most, in one restore. */
const MAX_ASKS = 3;

/**
 * guidepup logs what is heard DURING one of its actions, and by default only the first phrase within 500 ms. Both
 * actions below log every phrase instead: an answer behind a live region, or a slow one, is still heard.
 */
export const hearingFor = (ms: number) => ({ capture: true, captureOptions: { initialTimeout: ms } });

export type RefreshSeams = {
  /** NVDA+F5, hearing its answer. In focus mode NVDA has no script for it, so the browser gets F5. */
  refresh: () => Promise<{ documentReplaced: boolean | null } | void>;
  /** Press nothing and log what is said meanwhile. */
  listen: () => Promise<unknown>;
  spokenLog: () => Promise<string[]>;
  now: () => number;
};

/** Ask a screen reader that cannot say its mode: "Refreshed" in the speech that is new since NVDA+F5. */
export async function askByRefresh(seams: RefreshSeams): Promise<ReadingMode | null> {
  const before = (await seams.spokenLog()).length;
  const startedAt = seams.now();
  const sent = await seams.refresh();
  // The browser took the key and loaded the page again (A11-1112): nothing was answered about the document now there.
  if (sent && sent.documentReplaced === true) return null;
  for (;;) {
    const heard = (await seams.spokenLog()).slice(before).join(" | ");
    if (NVDA_REFRESHED_RE.test(heard)) return "browse";
    if (!NVDA_LOADING_RE.test(heard) || seams.now() - startedAt >= BUFFER_READY_BUDGET_MS) return "focus";
    await seams.listen();
  }
}

/**
 * `held` is `false` only when the document says it does not hold the keyboard; `inFrame`, when a frame is its active
 * element; `inField`, when a key sent now would be typed into the page.
 */
export type PageFocus = { held: boolean; inFrame: boolean; inField: boolean };

/** A step of the way back, and the mode NVDA gave at the next ask; `null` when it gave none, or was not asked again. */
export type WayBackStep = { step: "undoToggle" | "front" | "leaveFrame" | "leaveField" | "toggle"; mode: ReadingMode | null };

export type BrowseModeProofSeams = {
  /** NVDA's mode, or `null` when it cannot be told. */
  ask: () => Promise<ReadingMode | null>;
  provenBy: "readingMode" | "refreshed";
  /** NVDA+Space: the probe's own toggle into focus mode, undone. */
  toggle: () => Promise<unknown>;
  /** `performance.timeOrigin`, which differs once the document is replaced; `null` when it cannot be read. */
  readDocumentOrigin: () => Promise<number | null>;
  /** The remedy between two asks when NVDA says focus mode. */
  leaveFocusMode: () => Promise<unknown>;
  /** Where the focus is, as the page says it; `null` when it did not say. */
  readPage: () => Promise<PageFocus | null>;
  bringToFront: () => Promise<unknown>;
  /** Put the focus back on the page's own document, out of a frame or a field. It presses no key. */
  focusDocument: () => Promise<unknown>;
  /** Rebuild the buffer where the ask did not. */
  rebuild: () => Promise<unknown>;
  anchor: () => Promise<unknown>;
  /** Throws the fault of another cause of no answer (a mute screen reader, another window), which a retry can cure. */
  refuseOtherCause: () => Promise<unknown>;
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

/** NVDA+Space again, except where it could turn focus mode ON: a new document already starts in browse mode. */
async function undoToggle(toggledOn: ProbeExit["toggledOn"], seams: BrowseModeProofSeams): Promise<boolean> {
  if (!toggledOn) return false;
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
  // NVDA+Space for a missing mode is pressed once: a second press could undo the first.
  let toggledForNoMode = false;
  let unanswered = false;

  /**
   * Guidepup's question is a key the browser takes where NVDA has no buffer or is in focus mode, so the page is reached
   * before it. A page that was loaded again for it can focus its field at every load: that field is left, or each question
   * would load the page once more.
   */
  async function reachPageForTheKey() {
    const { page } = await reachPage(seams, record);
    if (!unanswered || !page?.inField || page.inFrame) return;
    await seams.focusDocument().catch(unlessFault(undefined));
    record.took("leaveField");
  }

  /** `undefined` for an ask that failed, which says nothing about NVDA's mode. */
  async function ask() {
    if (seams.provenBy === "refreshed") await reachPageForTheKey();
    state.asks += 1;
    const answer = await seams.ask().catch(unlessFault(undefined));
    unanswered = answer === null;
    state.mode = answer ?? null;
    record.answer(state.mode);
    return answer;
  }

  async function remedy(answer: ReadingMode | null | undefined) {
    const { page, moved } = await reachPage(seams, record);
    if (moved) return;
    if (answer === "focus") {
      await seams.leaveFocusMode().catch(unlessFault(undefined));
      record.took("toggle");
      return;
    }
    // Our NVDA says `null` where the focus has no buffer, and NVDA+Space makes it find one. Guidepup's `null` is no answer.
    if (answer !== null || seams.provenBy !== "readingMode" || !page || toggledForNoMode) return;
    toggledForNoMode = true;
    await seams.toggle().catch(unlessFault(undefined));
    record.took("toggle");
  }

  return {
    state,
    record,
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
  if (!field && !frame) return true;
  // Out of asks means the last answer predates the field or the frame.
  if (nvda.state.asks >= MAX_ASKS || !(await nvda.untilBrowse())) return false;
  await seams.anchor();
  return !(await readPage(seams))?.inFrame;
}

const MODE_WORDS: Record<ReadingMode, string> = { browse: "browse mode", focus: "focus mode" };

function notProvenMessage(exit: ProbeExit, asks: number, mode: ReadingMode | null): string {
  const where = exit.field ? `on "${exit.field}"` : "on no field";
  // A "browse" answer that a field focused since has outdated is not a mode NVDA is known to be in.
  const state = mode === "focus" ? `is in ${MODE_WORDS.focus}` : "is not known to be in browse mode";
  return `after the ${exit.probe} probe ${where}, NVDA ${state} after ${asks} checks`;
}

/**
 * Leave the probe in browse mode, proven by NVDA, with the cursor at the top. Marks `<label>BrowseRestored` with what
 * was proven, the way back's steps and its time, and throws `browse-mode-not-proven` when nothing was.
 */
export async function proveBrowseMode(label: string, exit: ProbeExit, seams: BrowseModeProofSeams): Promise<void> {
  const startedAt = Date.now();
  const toggled = await undoToggle(exit.toggledOn, seams);
  const nvda = asker(seams);
  if (toggled) nvda.record.took("undoToggle");
  const proven = await anchorInBrowseMode(nvda, seams);
  const { asks, mode } = nvda.state;
  seams.mark(`${label}BrowseRestored`, {
    via: toggled ? "toggle" : "anchorToTop", asks, mode, provenBy: proven ? seams.provenBy : null,
    wayBack: nvda.record.steps, ms: Date.now() - startedAt,
  });
  if (proven) return;
  await seams.refuseOtherCause();
  throw captureFault(FAULT.BROWSE_MODE_NOT_PROVEN, notProvenMessage(exit, asks, mode));
}

/**
 * The request's `browseModeWayBack` (A11-1112), for measuring only: `"toggle"` leaves the focus in a frame, so that
 * NVDA+Space meets the frame's focus object. Refused for guidepup, whose question would reload the page there.
 */
export function requestedWayBack(value: unknown, backend: string): "toggle" | undefined {
  if (value === undefined || value === null) return undefined;
  if (backend !== "own") throw new Error('browseModeWayBack needs screenReaderBackend "own"');
  if (value === "toggle") return value;
  throw new Error(`browseModeWayBack is "toggle", got ${JSON.stringify(value)}`);
}
