/**
 * The wait for a quiet buffer (A11-969), before our NVDA's first reading key: until the focused document's buffer is ready and
 * NVDA has not updated it for `quietMs` (`quiet`), or `ceilingMs` have passed since the wait began (`ceiling`). The quiet time
 * counts from the last update or from when the buffer became ready; a new or loading document starts it again, the ceiling never.
 *
 * The two numbers come from recordings, by `measure/quiet_wait/choose_wait.py` of `a11ign/nvda-speech-stream`
 * (`measure/results/quiet_wait_choice.json` there).
 */
export const BUFFER_QUIET = { quietMs: 6_000, ceilingMs: 12_000 };

export type BufferQuietBounds = typeof BUFFER_QUIET;

export type BufferState = { state: string; document: number | null };

/** What the capture records of its wait, in the `bufferQuiet` mark. */
export interface BufferQuietWait {
  endedBy: "quiet" | "ceiling";
  waitedMs: number;
  /** The updates of the focused document's buffer heard during the wait, and when the last came, from its start. */
  changes: number;
  lastChangeMs: number | null;
  /** The buffer's state when the wait ended. */
  buffer: string;
}

export interface BufferQuietIo {
  /** The focused document's buffer as last reported. */
  buffer(): BufferState;
  /** The next report of the buffer, or update of the focused document's buffer; `null` when none came within `ms`. */
  next(ms: number): Promise<{ type: string } | null>;
  now?: () => number;
}

const endingOf = (quietAt: number, ceilingAt: number): BufferQuietWait["endedBy"] => (quietAt <= ceilingAt ? "quiet" : "ceiling");

export async function waitForQuietBuffer(io: BufferQuietIo, { quietMs, ceilingMs } = BUFFER_QUIET): Promise<BufferQuietWait> {
  const now = io.now ?? Date.now;
  const start = now();
  let { state, document } = io.buffer();
  /** Since when the buffer has been unchanged; `null` while it is not ready. */
  let stillSince: number | null = state === "ready" ? start : null;
  let changes = 0;
  let lastChangeAt: number | null = null;
  for (;;) {
    const quietAt = stillSince === null ? Infinity : stillSince + quietMs;
    const endsAt = Math.min(quietAt, start + ceilingMs);
    const event = now() < endsAt ? await io.next(endsAt - now()) : null;
    if (!event) {
      if (now() < endsAt) continue; // a timer may fire a moment early
      const lastChangeMs = lastChangeAt === null ? null : lastChangeAt - start;
      return { endedBy: endingOf(quietAt, start + ceilingMs), waitedMs: now() - start, changes, lastChangeMs, buffer: state };
    }
    if (event.type === "bufferChange") {
      changes += 1;
      lastChangeAt = now();
      if (stillSince !== null) stillSince = lastChangeAt;
      continue;
    }
    const after = io.buffer();
    if (after.state !== "ready") stillSince = null;
    else if (state !== "ready" || after.document !== document) stillSince = now();
    ({ state, document } = after);
  }
}
