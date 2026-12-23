/**
 * Browse mode before a read (A11-903). Line-by-line reading works in browse mode only: in focus mode the keys move
 * inside the focused field, and an empty editor reads `blank` for the whole page. A page that focuses one as it loads
 * can leave NVDA there with no sound, so the backend is asked, and asked again after the remedy.
 *
 * A backend that cannot say its mode (guidepup) gets no call and no key from either function.
 */
import { captureFault, FAULT } from "../capture-faults.ts";
import type { CaptureDiagnostics } from "../capture-pure.ts";
import type { ScreenReaderSession } from "../screen-reader-session.ts";

const TRIES = 3;

/** Before each read-through. `null` (no document to have a mode) reads on: the wrong-window and mute checks name those. */
export async function ensureBrowseMode({ readingMode }: ScreenReaderSession, diag: Pick<CaptureDiagnostics, "mark">): Promise<void> {
  if (!readingMode) return;
  const found = await readingMode.current();
  let mode = found;
  let tries = 0;
  while (mode === "focus" && tries < TRIES) {
    tries += 1;
    await readingMode.leaveFocusMode();
    mode = await readingMode.current();
  }
  diag.mark("readMode", { found, tries, mode });
  if (mode === "focus") {
    throw captureFault(FAULT.OWN_NVDA_FOCUS_MODE, `NVDA stayed in focus mode after ${TRIES} toggles, so the page cannot be read line by line`);
  }
}

/**
 * Before NVDA's buffer refresh: in focus mode NVDA has no script for `NVDA+F5`, so the key would go to the browser and
 * the buffer would stay as it was. One try, and no fault: the read that follows checks the mode again.
 */
export async function leaveFocusModeForRefresh({ readingMode }: ScreenReaderSession): Promise<void> {
  if (await readingMode?.current() === "focus") await readingMode!.leaveFocusMode();
}
