/**
 * Browse mode before a read (A11-903). Line-by-line reading works in browse mode only: in focus mode the keys move
 * inside the focused field, and an empty editor reads `blank` for the whole page. A page that focuses one as it loads
 * can leave NVDA there with no sound, so the backend is asked, and asked again after the remedy.
 *
 * A backend that cannot say its mode (guidepup) gets no call and no key.
 */
import { captureFault, FAULT, faultCode } from "../capture-faults.ts";
import type { CaptureDiagnostics } from "../capture-pure.ts";
import { errorText } from "../error-text.ts";
import type { ReadingModeControl, ScreenReaderSession } from "../screen-reader-session.ts";

const TRIES = 3;

/** The mode of the page, which is in front for a read. A wait that failed gives its `reason`; a fault is the capture's own. */
async function askMode(readingMode: ReadingModeControl) {
  try {
    return { mode: await readingMode.current({ pageExpected: true }) };
  } catch (error) {
    if (faultCode(error)) throw error;
    return { mode: null, reason: errorText(error) };
  }
}

/**
 * Before each read-through. `null` (no document to have a mode, or none that turned up) reads on: the wrong-window and
 * mute checks name those.
 */
export async function ensureBrowseMode({ readingMode }: ScreenReaderSession, diag: Pick<CaptureDiagnostics, "mark">): Promise<void> {
  if (!readingMode) return;
  let asked = await askMode(readingMode);
  const found = asked.mode;
  let tries = 0;
  while (asked.mode === "focus" && tries < TRIES) {
    tries += 1;
    await readingMode.leaveFocusMode();
    asked = await askMode(readingMode);
  }
  const { mode, reason } = asked;
  diag.mark("readMode", { found, tries, mode, ...(reason && { reason }) });
  if (mode === "focus") {
    throw captureFault(FAULT.OWN_NVDA_FOCUS_MODE, `NVDA stayed in focus mode after ${TRIES} toggles, so the page cannot be read line by line`);
  }
}
