/**
 * The fields a capture request (`POST /capture`) may hold, for a caller that wants to know before it sends one (A11-1160).
 *
 * The request boundary ignores a field it does not know, so that an older worker can take a newer request. The caller is told nothing, so
 * a mistyped or unsupported field costs a whole run. The fleet's `capture submit` reads this list from the release it captures with
 * and refuses the rest. `request-fields.test.ts` holds the list to what `server.ts` really reads.
 */
import { PROBE_FLAGS } from "./capture-pure.ts";

/** Accepted, and changing nothing: every capture starts new (A11-1046). Callers still send them. */
export const FIELDS_WITHOUT_EFFECT: readonly string[] = Object.freeze(["reuseBrowser", "reuseScreenReader"]);

export const CAPTURE_REQUEST_FIELDS: readonly string[] = Object.freeze([
  "url", "async", "captureId", "auth",
  "steps", "nav", "task", ...PROBE_FLAGS, "formState", "probeOrder", "browser",
  "screenReaderBackend", "ownStepPauseMs", "ownPressAtOnce", "ownCatchUp", "ownFocusPlace", "ownTreeRecording", "ownPace", "pressEnd", "pressEndCheckMs",
  "frozenPage", "pageTimeline", "timeStart", "loadBeforeEveryProbe", "walkReturnLoop",
  ...FIELDS_WITHOUT_EFFECT,
]);
