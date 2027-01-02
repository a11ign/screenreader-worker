/**
 * The window a request may name for its page timeline (A11-1245): the trace runs from the first capture mark that matches
 * `from` to the first that matches `to` after it, once. A mark is named by its event, or as `event=text`, where `text` is the
 * whole of one of the mark's string fields.
 */
import type { TimelineWindow, TraceWindow, WindowRecord } from "./window.types.ts";

/** The window `named` by a request, with when the trace was started and ended in it. */
export function createTraceWindow(named: TimelineWindow): TraceWindow {
  const record: WindowRecord = { from: named.from, to: named.to ?? null, openedAtEpochMs: null, closedAtEpochMs: null };
  return {
    record,
    opened: (atEpochMs) => { record.openedAtEpochMs = atEpochMs; },
    closed: (atEpochMs) => { record.closedAtEpochMs = atEpochMs; },
    marked: followMarks(named),
  };
}

/** Says at which mark the trace is to start (`from`) and then at which to end (`to`): each once. */
function followMarks({ from, to }: TimelineWindow): TraceWindow["marked"] {
  let next: "open" | "close" | null = "open";
  return (event, info = {}) => {
    const named = next === "open" ? from : to;
    if (next === null || named === undefined || !isMark(named, event, info)) return null;
    const asked = next;
    next = asked === "open" ? "close" : null;
    return asked;
  };
}

function isMark(named: string, event: string, info: object): boolean {
  const at = named.indexOf("=");
  if (at === -1) return named === event;
  return named.slice(0, at) === event && Object.values(info).includes(named.slice(at + 1));
}
