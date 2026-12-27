/**
 * The record that a capture started clean, and how (A11-1046), so an older capture can be told from a new one.
 * Written from what happened, never from what was asked. Pure.
 */

/** For the trial only (step 3 keeps one): how much of the next start is made between captures. */
export const CLEAN_START_MODES = ["in-capture", "browser-ahead", "both-ahead"] as const;
export type CleanStartMode = (typeof CLEAN_START_MODES)[number];

export function requestedCleanStartMode(value: unknown): CleanStartMode {
  if (value === undefined) return "both-ahead";
  if (CLEAN_START_MODES.includes(value as CleanStartMode)) return value as CleanStartMode;
  throw new Error(`cleanStartMode is one of ${CLEAN_START_MODES.join(", ")}`);
}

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
