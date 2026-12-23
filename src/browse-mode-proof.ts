/**
 * BROWSE MODE IS PROVEN BY NVDA AFTER A PROBE THAT CAN LEAVE FOCUS MODE ON (A11-913).
 *
 * `anchorToTop`'s Escape does not leave a focus mode turned on with NVDA+Space, and the page's focus read says nothing
 * about NVDA's mode. So the dialog, arrow and typing probes ask NVDA, over seams so it is tested without NVDA: our own
 * NVDA says its mode, and guidepup's is heard answering NVDA+F5 with "Refreshed", which it does in browse mode only.
 * A capture that cannot prove it fails before any further key.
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
  /** NVDA+F5, hearing its answer. In focus mode NVDA has no script for it, so it reaches the page. */
  refresh: () => Promise<unknown>;
  /** Press nothing and log what is said meanwhile. */
  listen: () => Promise<unknown>;
  spokenLog: () => Promise<string[]>;
  now: () => number;
};

/** Ask a screen reader that cannot say its mode: "Refreshed" in the speech that is new since NVDA+F5. */
export async function askByRefresh(seams: RefreshSeams): Promise<ReadingMode> {
  const before = (await seams.spokenLog()).length;
  const startedAt = seams.now();
  await seams.refresh();
  for (;;) {
    const heard = (await seams.spokenLog()).slice(before).join(" | ");
    if (NVDA_REFRESHED_RE.test(heard)) return "browse";
    if (!NVDA_LOADING_RE.test(heard) || seams.now() - startedAt >= BUFFER_READY_BUDGET_MS) return "focus";
    await seams.listen();
  }
}

export type BrowseModeProofSeams = {
  /** NVDA's mode, or `null` when it cannot be told. */
  ask: () => Promise<ReadingMode | null>;
  provenBy: "readingMode" | "refreshed";
  /** NVDA+Space: the probe's own toggle into focus mode, undone. */
  toggle: () => Promise<unknown>;
  /** `performance.timeOrigin`, which differs once the document is replaced; `null` when it cannot be read. */
  readDocumentOrigin: () => Promise<number | null>;
  /** The remedy between two asks while the document holds the keyboard. */
  leaveFocusMode: () => Promise<unknown>;
  /** `false` only when the document says it does not hold the keyboard. */
  holdsKeyboard: () => Promise<boolean>;
  bringToFront: () => Promise<unknown>;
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

/** Bring the page to the front when it lost the keyboard, else leave focus mode. An unknown mode is not toggled. */
async function remedy(mode: ReadingMode | null, seams: BrowseModeProofSeams) {
  const held = await seams.holdsKeyboard().catch(() => true);
  if (!held) await seams.bringToFront().catch(unlessFault(undefined));
  else if (mode === "focus") await seams.leaveFocusMode().catch(unlessFault(undefined));
}

/** The asks of one restore, shared by the two places that ask, so they are `MAX_ASKS` in all. */
function asker(seams: BrowseModeProofSeams) {
  const state = { asks: 0, mode: null as ReadingMode | null };
  return {
    state,
    async untilBrowse(): Promise<boolean> {
      while (state.asks < MAX_ASKS) {
        state.asks += 1;
        state.mode = await seams.ask().catch(unlessFault(null));
        if (state.mode === "browse") return true;
        if (state.asks < MAX_ASKS) await remedy(state.mode, seams);
      }
      return false;
    },
  };
}

/** Ask, anchor, and ask again when the page had put focus back in a field: NVDA's earlier answer predates that. */
async function anchorInBrowseMode(nvda: ReturnType<typeof asker>, seams: BrowseModeProofSeams): Promise<boolean> {
  if (!(await nvda.untilBrowse())) return false;
  await seams.rebuild();
  await seams.anchor();
  if (!(await seams.clearedAField())) return true;
  // Out of asks means the last answer predates the field.
  if (nvda.state.asks >= MAX_ASKS || !(await nvda.untilBrowse())) return false;
  await seams.anchor();
  return true;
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
 * was proven, and throws `browse-mode-not-proven` when nothing was.
 */
export async function proveBrowseMode(label: string, exit: ProbeExit, seams: BrowseModeProofSeams): Promise<void> {
  const toggled = await undoToggle(exit.toggledOn, seams);
  const nvda = asker(seams);
  const proven = await anchorInBrowseMode(nvda, seams);
  const { asks, mode } = nvda.state;
  seams.mark(`${label}BrowseRestored`, {
    via: toggled ? "toggle" : "anchorToTop", asks, mode, provenBy: proven ? seams.provenBy : null,
  });
  if (proven) return;
  await seams.refuseOtherCause();
  throw captureFault(FAULT.BROWSE_MODE_NOT_PROVEN, notProvenMessage(exit, asks, mode));
}
