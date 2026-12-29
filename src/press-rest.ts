/**
 * The rest before a press (A11-969), our NVDA only: nothing is pressed while the page scrolled within the dialog watch's trigger
 * window. NVDA brings the control it moved to into view, and a dialog that opens just after that scroll is recorded as
 * opened by it. At most `SCROLL_MAX_MS`: a page that never stops scrolling is pressed anyway.
 */
import { setTimeout as sleepFor } from "node:timers/promises";
import { TRIGGER_WINDOW_MS } from "./dialog-watch.ts";
import { pacedWait } from "./own-nvda/pace.ts";

export const SCROLL_MAX_MS = 1_000;

/** What the `pressWalk` mark says of the rests: how many presses waited, for how long in all, and how often the page could not be asked. */
export type RestTally = { count: number; ms: number; unread: number };

const tally: RestTally = { count: 0, ms: 0, unread: 0 };

/** The rests taken from now on, read when asked. */
export function restsFromNow(): () => RestTally {
  const before = { ...tally };
  return () => ({ count: tally.count - before.count, ms: tally.ms - before.ms, unread: tally.unread - before.unread });
}

export interface RestIo {
  /** Milliseconds since anything in the page scrolled; `null` for never; `undefined` when the page could not be asked. */
  sinceScrollMs(): Promise<number | null | undefined>;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
}

/** The page's answer, or `undefined` when it gives none within `ms`: a stalled page never makes a rest longer than its limit. */
async function answeredWithin(answer: Promise<number | null | undefined>, ms: number) {
  const given = new AbortController();
  const late = sleepFor(Math.max(0, ms), undefined, { signal: given.signal }).catch(() => undefined);
  return Promise.race([answer, late]).finally(() => given.abort());
}

/** Waits until nothing has scrolled for more than `TRIGGER_WINDOW_MS`, or `SCROLL_MAX_MS` passed, and tallies a wait it made. */
export async function restAfterScroll({ sinceScrollMs, sleep = sleepFor, now = Date.now }: RestIo): Promise<void> {
  await pacedWait(); // A11-1126: a paced capture waits before the rest, so nothing scrolls between the rest and the press
  const start = now();
  let rested = false;
  for (;;) {
    const since = await answeredWithin(sinceScrollMs(), start + SCROLL_MAX_MS - now());
    if (since === undefined) tally.unread += 1;
    const left = start + SCROLL_MAX_MS - now();
    if (since === undefined || since === null || since > TRIGGER_WINDOW_MS || left <= 0) break;
    rested = true;
    await sleep(Math.min(TRIGGER_WINDOW_MS - since + 1, left));
  }
  if (rested) {
    tally.count += 1;
    tally.ms += now() - start;
  }
}
