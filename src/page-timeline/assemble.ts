/**
 * What the recorder collected, made into the record the mark carries (A11-1138), and the one log line about it. Pure.
 */
import { bounded } from "./bounds.ts";
import { join, type Listed, type MediaAction } from "./join.ts";
import { LIMITS, PAGE_TIMELINE_MARK, type Entry, type Limits, type PageTimeline } from "./record.ts";
import type { WindowRecord } from "./window.types.ts";
import { readTrace, type TraceEvent } from "./trace.ts";

const UNSEEN = [
  "frames in another process",
  "a focus move inside a shadow root that appeared after the last mark before the walk",
  "the listeners of events other than key, focus, pointer, mouse, touch, wheel, scroll, click and input",
  "the listeners of an event a script made (focus(), click(), dispatchEvent): the trace names only the calls the browser made itself, "
    + "so a script that asked from inside such a listener is said as the call around it; a focus move or a click a script made is "
    + "listed with that script's place, so a missing listener there is not proof that none ran",
  "closed shadow roots",
  "what ran before the recorder started",
  "a place inside a library such as jQuery is the library's, not that of the code that called it",
  "a change that draws nothing, of an attribute a screen reader does not read",
  "a change made before the document was first styled, or before the recorder's style rule was in it",
];

/** What the browser sent. */
export type Seen = {
  events: TraceEvent[]; media: MediaAction[];
  bufferPercent: () => number | null;
};

/** What the recorder read about itself while it ran. */
export type Readings = {
  startedAt: number; endedAt: number; startOffset: number | null; endOffset: number | null;
  startMs: number; listMs: number; readMs: number; lost: boolean; error: string | null;
};

/** Trace microseconds to epoch milliseconds, the drift between the two looks spread over the capture. */
function onEpochClock(entries: Entry[], { startedAt, endedAt, startOffset, endOffset }: Readings): Entry[] {
  const drift = (endOffset ?? startOffset!) - startOffset!;
  const length = Math.max(1, endedAt - startedAt);
  return entries.map((entry) => {
    const roughly = entry.atEpochMs / 1000 + startOffset!;
    const share = Math.min(1, Math.max(0, (roughly - startedAt) / length));
    return { ...entry, atEpochMs: Math.round((roughly + drift * share) * 10) / 10 };
  });
}

const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

/** What the recorder holds once the browser has said all it will. */
export type Recorded = { seen: Seen; listeners: Listed[]; readings: Readings; token: string; window?: WindowRecord };

export function recordOf({ seen, listeners, readings, token, window }: Recorded, limits: Limits): PageTimeline {
  const { startOffset, endOffset } = readings;
  const media = mediaInside(seen.media, readings, window);
  const joined = join({ trace: readTrace(seen.events, token, LIMITS.text), media, listeners });
  const timed = startOffset === null ? [] : onEpochClock(joined.entries, readings);
  const { entries, dropped } = bounded(timed, limits);
  const lastEventUs = seen.events.reduce((latest, event) => Math.max(latest, event.ts), 0);
  return {
    version: 1,
    measuringOnly: true,
    startedAtEpochMs: readings.startedAt,
    endedAtEpochMs: readings.endedAt,
    clock: {
      startOffsetMs: round(startOffset), endOffsetMs: round(endOffset),
      driftMs: startOffset === null || endOffset === null ? null : round(endOffset - startOffset),
    },
    cost: { startMs: readings.startMs, listMs: readings.listMs, readMs: readings.readMs, traceBufferPercent: seen.bufferPercent() },
    dropped: {
      ...dropped, elementsNotWatched: window ? null : joined.notWatched,
      lostFromEpochMs: readings.lost && startOffset !== null ? Math.round(lastEventUs / 1000 + startOffset) : null,
    },
    quiet: joined.quiet,
    unseen: UNSEEN,
    error: readings.error,
    ...(window && { window }),
    entries,
  };
}

/**
 * The `Media` domain speaks with the trace off too, so of `media` only what is inside `window` is kept, placed on the
 * worker's clock by `readings`.
 */
function mediaInside(media: MediaAction[], readings: Readings, window: WindowRecord | undefined): MediaAction[] {
  if (!window) return media;
  const { openedAtEpochMs, closedAtEpochMs } = window;
  const { startOffset, endedAt } = readings;
  if (openedAtEpochMs === null || startOffset === null) return [];
  return media.filter(({ at }) => {
    const epoch = at / 1000 + startOffset;
    return epoch >= openedAtEpochMs && epoch <= (closedAtEpochMs ?? endedAt);
  });
}

/** The one log line about timelines: numbers only, never an entry, a node or an address. `null` without one. */
export function pageTimelineLogLine(diagnostics: readonly object[] | undefined): string | null {
  const record = (diagnostics as (Partial<PageTimeline> & { event?: string })[] | undefined)?.filter((m) => m.event === PAGE_TIMELINE_MARK).pop();
  if (!record) return null;
  const { entries = {}, bytes = {} } = record.dropped ?? {};
  const dropped = [...Object.values(entries), ...Object.values(bytes)].reduce((sum, count) => sum + (count ?? 0), 0);
  const { startMs = 0, listMs = 0, readMs = 0 } = record.cost ?? {};
  return `pageTimeline: ${record.entries?.length ?? 0} entries, ${dropped} dropped, ${startMs + listMs + readMs} ms`;
}
