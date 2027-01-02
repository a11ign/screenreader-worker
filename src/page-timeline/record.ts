/**
 * The shape of the page timeline (A11-1138), as `docs/page-timeline-a11-1138.md` describes it. Types and limits only.
 *
 * FOR FINDING CAUSES: it is written only when a request says `pageTimeline`, never by a production capture.
 */
import type { WindowRecord } from "./window.types.ts";

/** The mark's name in a capture's `diagnostics`. */
export const PAGE_TIMELINE_MARK = "pageTimeline";

export const LIMITS = {
  /** Entries in one record. */
  entries: 20_000,
  /** The record's size as JSON. */
  bytes: 4 * 1024 * 1024,
  /** Elements of one document watched for coming into view. */
  watched: 2_000,
  /** Each of a node's tag, id, classes and role. */
  text: 80,
  /** Chromium's trace buffer. */
  traceBufferKb: 200 * 1024,
} as const;

export type Limits = { entries: number; bytes: number };

export type Kind = "key" | "focus" | "listener" | "media" | "timer" | "frame" | "scroll" | "inView" | "change" | "pointer";

/** A node: never its text, name, value or `href`. `role` is the `role` attribute, `null` when the trace named the node. */
export type TimelineNode = { tag: string; id: string | null; classes: string | null; role: string | null };

/** A place in a script, lines and columns counted from 1. */
export type Place = { url: string; line: number; column: number; function: string };

export type By = "page" | "browser" | "worker";

export type Entry = {
  atEpochMs: number;
  kind: Kind;
  node: TimelineNode | null;
  /** The index of the entry this one happened inside, or `null`. */
  cause: number | null;
  /** The event's type (`keydown`, `focusin`, `pointerover`), a media action, or a change's kind. */
  type?: string;
  key?: string;
  code?: string;
  isTrusted?: boolean;
  /** `null` when it was not read. */
  defaultPrevented?: boolean | null;
  by?: By;
  place?: Place | null;
  /** A listener added with `once`; `null` when it is not known. */
  once?: boolean | null;
  /** A media element's `currentTime`, in seconds. */
  clock?: number | null;
  /** The scroll position after a scroll. */
  x?: number;
  y?: number;
  /** A pointer event the browser made after a scroll, with no mouse input. */
  afterScroll?: boolean;
  /** The name of the attribute that changed. Never its value. */
  attribute?: string;
};

export type Dropped = {
  /** By kind: what the entry bound left out. */
  entries: Partial<Record<Kind, number>>;
  /** By kind: what the byte bound left out. */
  bytes: Partial<Record<Kind, number>>;
  /** Elements over `LIMITS.watched`, so never seen coming into view. `null` with a window: it is said before the trace is on. */
  elementsNotWatched: number | null;
  /** Set when Chromium's trace buffer filled, or the trace could not be read to its end: events are missing from this time on. */
  lostFromEpochMs: number | null;
};

export type PageTimeline = {
  version: 1;
  measuringOnly: true;
  startedAtEpochMs: number;
  endedAtEpochMs: number;
  /** Trace time to epoch time: the offset at the start and at the end, and the difference. */
  clock: { startOffsetMs: number | null; endOffsetMs: number | null; driftMs: number | null };
  cost: { startMs: number; listMs: number; readMs: number; traceBufferPercent: number | null };
  dropped: Dropped;
  /** Timer and frame callbacks that changed nothing: counted, not listed. */
  quiet: { timers: number; frames: number };
  unseen: string[];
  error: string | null;
  /** Only where the request named one. */
  window?: WindowRecord;
  entries: Entry[];
};
