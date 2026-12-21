/**
 * A KEPT NVDA THAT STILL NAMES THE TASKBAR IS REPLACED BEFORE IT IS READ — A11-801.
 *
 * Exam 5: eight pages recorded the title `Taskbar`. Each was a box's first capture of a job, on an NVDA kept from an
 * earlier job. Edge was in front (`windowsActivate` ok), yet the kept NVDA answered from the taskbar or the desktop:
 * its own position was stale. `retakeFromForeignWindow` only asks whether ANOTHER window holds the foreground, found
 * none, and accepted the title. The worker then spent 30 s failing the capture over (`screenReaderWrongWindow`) and
 * started a fresh NVDA, which read the page.
 *
 * Here that same remedy comes first, on evidence: a shell window's name, a page title that can be trusted and
 * disagrees, and no foreign window in front. Never on idle time (`warmUpOnceIfNeeded` records why). Once per capture;
 * a fresh NVDA that still names a shell window leaves today's failure path as it was. Guidepup-free.
 */
import { isShellWindowTitle, spokenTitleDisagrees, type CaptureDiagnostics as Diag } from "./capture-pure.ts";

type Document = Parameters<typeof spokenTitleDisagrees>[1];
export type ForegroundAnswer = { title: string; owner: string; handle: string; ok: boolean };

/** NVDA names a shell window while the page's own title is known and differs. The caller has found no other window in front, and the probe read the page's own. */
export function isStaleScreenReader({ spokenTitle, document, foreground }: {
  spokenTitle: string; document: Document; foreground: ForegroundAnswer | null;
}): boolean {
  // The probe answered and named a window that is not foreign (`foreignForeground` found none): the page's own is in front.
  return foreground !== null && foreground.ok && foreground.title !== "" && isShellWindowTitle(spokenTitle) && spokenTitleDisagrees(spokenTitle, document);
}

export type StaleRestartIo = {
  /** A cold NVDA, answering and speaking. */
  restartScreenReader: (diag: Diag) => Promise<void>;
  /** The page's window in front and NVDA at the top of the document. */
  returnToPage: (diag: Diag) => Promise<void>;
};

/** True when a fresh NVDA was started and the title should be asked again. Marked with what the foreground probe said. */
export async function replaceStaleScreenReader(
  found: { spokenTitle: string; document: Document & { title?: string | null }; foreground: ForegroundAnswer | null;
    /** Asked last, and only when the rest holds: a title that moved while it was compared proves nothing. */
    titleMoved: () => Promise<boolean>; attempt: number; lastAttempt: number },
  diag: Diag, io: StaleRestartIo,
): Promise<boolean> {
  if (found.attempt >= found.lastAttempt) return false;
  if (diag.entries.some((entry) => entry.event === "staleScreenReader")) return false;
  if (!isStaleScreenReader(found)) return false;
  if (await found.titleMoved()) return false;
  const { foreground } = found;
  diag.mark("staleScreenReader", {
    spokenTitle: found.spokenTitle, documentTitle: found.document.title ?? null, attempt: found.attempt,
    foreground: foreground && { title: foreground.title, owner: foreground.owner, ok: foreground.ok },
  });
  await io.restartScreenReader(diag);
  await io.returnToPage(diag);
  return true;
}
