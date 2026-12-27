/**
 * A capture NVDA read through UIA fails, and is made again (A11-1046).
 *
 * NVDA reads Edge through IAccessible2, into a virtual buffer. While it has not injected into the browser it reads the
 * page through UIA instead (`UIAHandler._isUIAWindowHelper`, NVDA 2026.3.2), with other lines and lists: 4 of 54 captures
 * of the trial, all on starts that launched Edge before NVDA. Two signals, because only our NVDA has an add-on of ours:
 *
 * - our add-on names the API of each document it reads (`api` on `buffer` and `pong`);
 * - NVDA answers the frame key "Not supported in this document" in a UIA browse document, which has no frame navigation
 *   (`UIABrowseModeDocument._iterNodesByType`), and never in a virtual buffer. Both backends, when the frames were swept.
 *
 * A guidepup capture whose frames were not swept cannot say which it was read through, and passes.
 */
import { captureFault, FAULT } from "./capture-faults.ts";
import type { CaptureDiagnostics } from "./capture-pure.ts";

/** NVDA's own words (`browseMode.py`); the fleet's NVDA speaks English. */
const FRAMES_UNSUPPORTED = /^not supported in this document\.?$/i;

export function failIfReadThroughUia(
  { frames, documentApis }: { frames: readonly string[]; documentApis: readonly string[] },
  diag: Pick<CaptureDiagnostics, "mark">,
): void {
  const framesUnsupported = frames.some((said) => FRAMES_UNSUPPORTED.test(said.trim()));
  diag.mark("documentReadThrough", { documentApis, framesUnsupported });
  if (!framesUnsupported && !documentApis.includes("uia")) return;
  throw captureFault(FAULT.READ_THROUGH_UIA,
    "NVDA read the page through UIA and not from a virtual buffer, so its lines and lists are not those of a person's visit");
}
