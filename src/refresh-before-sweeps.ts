/**
 * A SECOND NVDA+F5 BEFORE THE FIRST SWEEP, WHEN THE FIRST WAS NOT CONFIRMED (A11-997, `docs/buffer-before-sweeps-a11-997.md`).
 *
 * The first one (`refreshBrowseBuffer` in `capture-core.ts`) is pressed in the mode NVDA is in (A11-903), so on a page that
 * puts the focus in a field on load it likely reaches the browser. After the read-through, with browse mode established,
 * NVDA can take it. Over seams, so it is tested without NVDA or a browser.
 */
import type { ReadingMode } from "./screen-reader-session.ts";

/** Where the second ask is made, as its marks name it. */
export const BEFORE_FIRST_SWEEP = "beforeFirstSweep";

type Mark = { event?: string; refreshed?: boolean; documentReplaced?: boolean | null };

/** The marks that say what became of the buffer; the last of them is the one that counts. */
const BUFFER_MARKS = ["browseBufferRefreshed", "browseBufferFresh", "browseBufferRefreshSkipped", "browseBufferRefreshFailed"];

/**
 * Whether a refresh was due and is not shown to have rebuilt the buffer. A window that was never navigated
 * (`browseBufferFresh`) was due none, and neither was a capture with no mark at all.
 */
export function refreshNotConfirmed(entries: readonly object[]): boolean {
  const last = (entries as Mark[]).filter((entry) => BUFFER_MARKS.includes(entry.event ?? "")).at(-1);
  if (!last || last.event === "browseBufferFresh") return false;
  return !(last.event === "browseBufferRefreshed" && last.refreshed === true && last.documentReplaced === false);
}

export type RefreshBeforeSweepsSeams = {
  entries: readonly object[];
  /** Whether NVDA is in browse mode with no Escape held back, so the key is NVDA's and not the browser's. */
  browseModeEstablished: boolean;
  /** NVDA's mode, `null` when it cannot be told. Absent where the backend cannot say (guidepup). */
  readingMode?: (() => Promise<ReadingMode | null>) | undefined;
  /** NVDA+F5 through `pressRefreshKey`, marked, with a replaced document waited for. */
  refresh: () => Promise<{ documentReplaced: boolean | null }>;
  /** What a replaced document took with it. */
  reinstallListeners: () => Promise<void>;
  mark: (event: string, fields: Record<string, unknown>) => void;
};

/** `true` when the key replaced the document, so the caller's browse mode no longer holds. */
export async function refreshBeforeSweeps(seams: RefreshBeforeSweepsSeams): Promise<boolean> {
  if (!refreshNotConfirmed(seams.entries)) return false;
  // A clear page focus is not NVDA's mode: a menu item or a tab can hold it in focus mode.
  if (!seams.browseModeEstablished || (await seams.readingMode?.().catch(() => null)) === "focus") {
    seams.mark("browseBufferRefreshSkipped", {
      where: BEFORE_FIRST_SWEEP, pressed: false, why: "browse mode is not established", documentReplaced: false, refreshed: false,
    });
    return false;
  }
  const { documentReplaced } = await seams.refresh();
  if (!documentReplaced) return false;
  await seams.reinstallListeners();
  return true;
}
