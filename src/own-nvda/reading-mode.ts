/**
 * Browse mode before a read (A11-903). Line-by-line reading works in browse mode only: in focus mode the keys move
 * inside the focused field, and an empty editor reads `blank` for the whole page. A page that focuses one as it loads
 * can leave NVDA there with no sound, so the backend is asked, and asked again after the remedy.
 *
 * A backend that cannot say its mode (guidepup) gets no call and no key.
 */
import { askMode } from "../browse-buffer-refresh.ts";
import { captureFault, FAULT } from "../capture-faults.ts";
import type { CaptureDiagnostics } from "../capture-pure.ts";
import type { ScreenReaderSession } from "../screen-reader-session.ts";

const TRIES = 3;

/**
 * Before each read-through. `null` (no document to have a mode, or none that turned up) reads on: the wrong-window and
 * mute checks name those.
 */
export async function ensureBrowseMode({ readingMode }: ScreenReaderSession, diag: Pick<CaptureDiagnostics, "mark">): Promise<void> {
  if (!readingMode) return;
  const ask = () => askMode(() => readingMode.current({ pageExpected: true })); // the page is in front for a read
  let asked = await ask();
  const found = asked.mode;
  let tries = 0;
  while (asked.mode === "focus" && tries < TRIES) {
    tries += 1;
    await readingMode.leaveFocusMode();
    asked = await ask();
  }
  const { mode, reason } = asked;
  diag.mark("readMode", { found, tries, mode, ...(reason && { reason }) });
  if (mode === "focus") {
    throw captureFault(FAULT.OWN_NVDA_FOCUS_MODE, `NVDA stayed in focus mode after ${TRIES} toggles, so the page cannot be read line by line`);
  }
}
