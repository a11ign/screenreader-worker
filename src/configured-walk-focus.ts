/**
 * WHAT THE CONFIGURED PASS KNOWS ABOUT NVDA'S MODE (A11-773, A11-852).
 *
 * DOM focus does not say which mode NVDA is in: focus stays in a field after NVDA is back in browse mode, and there an
 * Escape reaches the page. So the pass keeps what it knows instead of guessing. NVDA's rules are modelled in
 * `fixtures/nvda-mode-model.ts`:
 *
 *   - a fill enters focus mode with NVDA+Space and leaves with NVDA+Space, the only exit NVDA gives from a focus mode
 *     turned on by hand (`fillInFocusMode`);
 *   - an anchor sends Escape once per focus move: not again on an element NVDA is already back in browse mode on
 *     (`decideEscape`);
 *   - a walk sends nothing on landing, because quick navigation never turns focus mode on, and stops at the first key
 *     that was typed, so a wrong mode costs one key and not 150 (`guardedAdvance`).
 *
 * It never blurs: a blur takes focus out of the panel `open:` showed.
 */
import { focusTypesIntoPage, type FocusDescriptor, type FocusVerdict, type InputEntry } from "./browse-mode-guard.ts";

type Mark = (event: string, fields: Record<string, unknown>) => void;

/** The DOM node NVDA is known to be in browse mode on, or null when the pass does not know. */
export type ModeMemory = { browseOn: number | null };

export type EscapeDecision = { verdict: FocusVerdict; send: boolean; alreadyBrowse: boolean; node: number | null };

/** The deep active element ITSELF, through shadow roots and same-origin frames: two fields of one component differ. */
export const DEEP_ACTIVE_ELEMENT_EXPRESSION = `(() => {
  let el = document.activeElement;
  for (let guard = 0; el && guard < 50; guard += 1) {
    const inner = el.shadowRoot?.activeElement ?? el.contentDocument?.activeElement;
    if (!inner) break;
    el = inner;
  }
  return el;
})()`;

/**
 * Whether an anchor sends Escape. `clear` sends none (A11-748). `types` sends it unless this is the element NVDA is
 * already back in browse mode on. `unknown`, or `types` with no readable node, still sends it: sending none while focus
 * mode is on would type quick-navigation keys into the page.
 */
export async function decideEscape(
  readFocus: () => Promise<FocusDescriptor>, readNodeId: () => Promise<number | null>, memory: ModeMemory,
): Promise<EscapeDecision> {
  const verdict = focusTypesIntoPage(await readFocus().catch(() => null));
  const node = verdict === "types" ? await readNodeId().catch(() => null) : null;
  const alreadyBrowse = node !== null && node === memory.browseOn;
  return { verdict, send: verdict !== "clear" && !alreadyBrowse, alreadyBrowse, node };
}

/** What a fill does to the world, as seams. */
export type FillSeams = {
  /** NVDA+Space. Rejects when NVDA did not take it. */
  toggle: () => Promise<void>;
  /** `performance.timeOrigin`, which differs once the document is replaced; null when it cannot be read. */
  readDocumentOrigin: () => Promise<number | null>;
  readNodeId: () => Promise<number | null>;
  /** Rebuild the browse buffer and move to the top, sending no Escape. */
  returnToTop: () => Promise<void>;
  mark: Mark;
};

/** Run a field's keystrokes in focus mode. False when focus mode could not be entered and nothing was sent. */
export async function fillInFocusMode(
  label: string, keystrokes: () => Promise<void>, seams: FillSeams, memory: ModeMemory,
): Promise<boolean> {
  const origin = await seams.readDocumentOrigin().catch(() => null);
  const entered = await seams.toggle().then(() => true, () => false);
  if (!entered) {
    seams.mark(`${label}FocusExit`, { via: "none", why: "the toggle into focus mode failed" });
    return false;
  }
  try {
    await keystrokes();
  } finally {
    // ALWAYS, even when the keystrokes threw: a capture left in focus mode types its own walk keys into the page.
    await leaveFocusModeAfterFill(label, origin, seams, memory);
  }
  return true;
}

async function leaveFocusModeAfterFill(label: string, origin: number | null, seams: FillSeams, memory: ModeMemory) {
  const exit = await exitByToggle(origin, seams);
  await seams.returnToTop();
  memory.browseOn = exit.via === "toggle" ? await seams.readNodeId().catch(() => null) : null;
  seams.mark(`${label}FocusExit`, exit);
  seams.mark(`${label}BrowseRestored`, { via: exit.via });
}

/** NVDA+Space again, except where it could turn focus mode ON: a new document already starts in browse mode. */
async function exitByToggle(origin: number | null, seams: FillSeams): Promise<{ via: "toggle" | "none"; why: string }> {
  const now = await seams.readDocumentOrigin().catch(() => null);
  if (origin !== null && now !== null && now !== origin) return { via: "none", why: "the document was replaced during the fill" };
  return seams.toggle().then(
    () => ({ via: "toggle" as const, why: "the keystrokes are done" }),
    () => ({ via: "none" as const, why: "the toggle out of focus mode failed" }),
  );
}

/** What the guarded advance does to the world, as seams. */
export type WalkFocusSeams = {
  /** One press of the quick-navigation key: what was announced where it landed. */
  press: (label: string) => Promise<string>;
  /** The input watch's entries typed outside a typing window. */
  typed: () => InputEntry[];
  mark: Mark;
};

/** The advance, plus `typedStop`: the entries typed by the press that stopped the walk, or null while none was. */
export type GuardedAdvance = ((label: string) => Promise<string>) & { typedStop: () => InputEntry[] | null };

/** Shared by every walk of one configured pass, so a typed key ends the pass's walks and not only the walk it happened in. */
export type TypedLatch = { entries: InputEntry[] | null };

export function guardedAdvance(where: string, seams: WalkFocusSeams, latch: TypedLatch = { entries: null }): GuardedAdvance {
  let step = 0;
  const advance = async (label: string): Promise<string> => {
    if (latch.entries) return "";
    const before = seams.typed().length;
    const announced = await seams.press(label);
    step += 1;
    const entries = seams.typed();
    if (entries.length > before) {
      latch.entries = entries.slice(before);
      seams.mark("configuredWalkTyped", { where, step, entries: latch.entries.length });
    }
    return announced;
  };
  return Object.assign(advance, { typedStop: () => latch.entries });
}
