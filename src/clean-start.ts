/**
 * The record that a capture started clean, and how (A11-1046), so an older capture can be told from a new one.
 * Written from what happened, never from what was asked. Pure.
 */

export type CleanStart = {
  screenReader: "new";
  browserProfile: "new";
  prepared: boolean;
  /** Why nothing prepared was used; absent when `prepared`. */
  notPreparedBecause?: string;
  startedOn: "about:blank";
  bufferRefreshed: boolean;
  /** How old the prepared start was when the capture took it; `null` when it was not prepared. */
  preparedAgeMs: number | null;
  /** How long the request waited for the preparation and the cleanup before it. */
  waitedMs: number;
  /** Seconds each part took, wherever it was done. */
  seconds: Record<string, number>;
};

export type StartFacts = {
  notPreparedBecause: string | null;
  preparedAgeMs: number | null;
  waitedMs: number;
  partsMs: Record<string, number>;
  marks: readonly { event?: unknown }[];
};

export function cleanStartRecord({ notPreparedBecause, preparedAgeMs, waitedMs, partsMs, marks }: StartFacts): CleanStart {
  const prepared = notPreparedBecause === null;
  return {
    screenReader: "new",
    browserProfile: "new",
    prepared,
    ...(prepared ? {} : { notPreparedBecause }),
    startedOn: "about:blank",
    bufferRefreshed: marks.some((mark) => mark.event === "browseBufferRefreshed"),
    preparedAgeMs,
    waitedMs,
    seconds: Object.fromEntries(Object.entries(partsMs).map(([part, ms]) => [part, ms / 1000])),
  };
}
