/** A page timeline's window (A11-1245), as a request names it and as the record holds it. Types only. */

/** A request's window: capture marks, each an event or `event=text`. */
export type TimelineWindow = { from: string; to?: string };

/** The window as it was kept. A time is `null` where its mark never came, or the trace was never on. */
export type WindowRecord = { from: string; to: string | null; openedAtEpochMs: number | null; closedAtEpochMs: number | null };

/** The window of one capture as the recorder follows it. */
export type TraceWindow = {
  record: WindowRecord;
  /** The trace was on from this time. */
  opened: (atEpochMs: number) => void;
  /** The trace was ended at this time. */
  closed: (atEpochMs: number) => void;
  /** What the capture's mark asks of the trace. */
  marked: (event: string, info?: object) => "open" | "close" | null;
};
