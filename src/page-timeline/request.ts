/**
 * The request's `pageTimeline` (A11-1138): off, `true` for the whole capture, or a window of it (A11-1245). Refused beside
 * `auth`: a timeline of a login would hold the keys of a password.
 */
import type { TimelineWindow } from "./window.types.ts";

const WINDOW_KEYS = new Set(["from", "to"]);

export function pageTimelineOptionFor(parsed: { pageTimeline?: unknown; auth?: unknown }): { pageTimeline?: true | TimelineWindow } {
  const value = parsed.pageTimeline;
  if (value === undefined || value === false) return {};
  if (value !== true && !isWindowShaped(value)) {
    throw new Error(`pageTimeline is true or false, or a window { from, to }, got ${JSON.stringify(value)}`);
  }
  if (parsed.auth !== undefined) {
    throw new Error("pageTimeline cannot be combined with auth: it would record the keys of the sign-in");
  }
  return { pageTimeline: value === true ? true : windowOf(value) };
}

function isWindowShaped(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The window `value` names, or why it names none. */
function windowOf(value: Record<string, unknown>): TimelineWindow {
  const unknown = Object.keys(value).filter((key) => !WINDOW_KEYS.has(key));
  if (unknown.length > 0) throw new Error(`a pageTimeline window has from and to, not ${unknown.join(", ")}`);
  return { from: markName(value, "from"), ...(value.to !== undefined && { to: markName(value, "to") }) };
}

/** The capture mark that `window` names under `key`. */
function markName(window: Record<string, unknown>, key: string): string {
  const mark = window[key];
  if (typeof mark !== "string" || !mark) throw new Error(`pageTimeline.${key} names a capture mark, got ${JSON.stringify(mark)}`);
  return mark;
}
