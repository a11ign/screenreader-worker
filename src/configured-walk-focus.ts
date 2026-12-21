/**
 * THE CONFIGURED PASS'S GUARDED ADVANCE (A11-773).
 *
 * After `applyFill`, DOM focus stays in the field. When a later walk's quick-navigation key lands on that
 * field, NVDA turns focus mode on for it and every later key is typed as text. This advance presses the key,
 * and when it landed on the focused text field it presses Escape, which NVDA consumes as its exit from
 * focus mode. It never blurs (a blur takes focus out of the panel `open:` showed), and it stops the walk at
 * the first key that was typed, so a regression costs one key and not 150.
 */
import { focusTypesIntoPage, type FocusDescriptor, type FocusVerdict, type InputEntry } from "./browse-mode-guard.ts";
import { matchesFieldName } from "./field-match.ts";

/** What the guarded advance does to the world, as seams. */
export type WalkFocusSeams = {
  /** One press of the quick-navigation key: what was announced where it landed. */
  press: (label: string) => Promise<string>;
  readFocus: () => Promise<FocusDescriptor>;
  /** The focused element's computed accessible name (CDP Accessibility domain), or null when it cannot be read. */
  readFocusedName: () => Promise<string | null>;
  /** NVDA's Escape. */
  escape: () => Promise<void>;
  /** The input watch's entries typed outside a typing window. */
  typed: () => InputEntry[];
  mark: (event: string, fields: Record<string, unknown>) => void;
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
      return announced;
    }
    await leaveFocusMode(where, step, announced, seams);
    return announced;
  };
  return Object.assign(advance, { typedStop: () => latch.entries });
}

async function leaveFocusMode(where: string, step: number, announced: string, seams: WalkFocusSeams) {
  const focus = await seams.readFocus().catch(() => null);
  const verdict: FocusVerdict = focusTypesIntoPage(focus);
  if (verdict === "clear") return;
  if (verdict === "unknown") {
    seams.mark("configuredWalkFocusExit", { where, step, verdict, name: null, landedOnFocus: false, sent: false });
    return;
  }
  const name = await seams.readFocusedName().catch(() => null);
  const landedOnFocus = Boolean(name) && matchesFieldName(announced, name as string);
  if (landedOnFocus) await seams.escape();
  seams.mark("configuredWalkFocusExit", { where, step, verdict, name, landedOnFocus, sent: landedOnFocus });
}
