/** What a recorded capture keeps beside the tree (`tree-recording.ts`, A11-1296). */
import type { OwnNvdaRecord } from "./session.ts";

/** Where in the capture an event belongs. */
export interface OrderPlace {
  /** The step it happened in or after, as `late[].afterStep` counts; -1 before the first key. */
  step: number;
  /** That step typed a character. */
  typed: boolean;
  /** For speech: which of the step's utterances it is, or which of the late ones. */
  said?: { utterance: number } | { late: number };
}

/** One event: its number and time on the add-on's clock, its type and mode, and what it belongs to. */
export type OrderEntry = { seq: number; t: number; type: string; step: number } & Record<string, unknown>;

export interface EventOrderRecord {
  /** The add-on's `hello` says `eventOrder`: without it a missing event says nothing. */
  sendsEveryEvent: boolean;
  /** `hello`'s two clocks at one instant, `wallClock` in epoch seconds: what joins `pageTimeline` to these times. */
  clock?: { t: number; wallClock: number };
  eventsLost: number;
  /** The add-on did not answer at the capture's end. */
  endMissing?: boolean;
  events: OrderEntry[];
}

/** `source.tree.before` or `.now` of the add-on's speech. */
export interface TreeState {
  /** Absent, or `null` on the wire, when a bound left the buffer out. */
  buffer?: number;
  cut?: string;
  document?: number;
  error?: string;
}

export interface RecordedTree {
  before?: TreeState;
  now?: TreeState;
  buffers?: { number: number; bytes: number }[];
  cut?: Record<string, number>;
  readsCut?: number;
}

export interface RecordedSource {
  tree?: RecordedTree;
  focus?: { objects?: object[]; omitted?: number };
}

export type RecordedUtterance = OwnNvdaRecord["late"][number] | OwnNvdaRecord["steps"][number]["utterances"][number];

/** A checkpoint that is not there. */
export interface Gap {
  checkpoint: string;
  /** The add-on's number of the document, where it is known. */
  document?: number;
  reason: string;
}

/** `step` and `key` are absent for a gap in the order of events, which belongs to no step. */
export type MissingCheckpoint = Gap & { step?: number; key?: string };

export interface Buffers {
  sent: number;
  /** Named by a state and never received. */
  dropped: number;
  /** Left out by a bound. */
  cut: number;
  bytes: number;
}

export interface TreeRecordingSummary {
  /** Nothing below is missing. A reader never takes a gap as "equal". */
  complete: boolean;
  error?: string;
  buffers: Buffers;
  keysWithNoBuffer: { count: number; of: number };
  readsCut: number;
  eventsLost: number;
  missing: MissingCheckpoint[];
}

/** The summary as it stands among a capture's diagnostics. */
export type TreeRecordingMark = TreeRecordingSummary & { event: string; atMs?: number };

/** What `treeRecordingSummary` reads of `ownNvdaRecord`. */
export type Recorded = Pick<OwnNvdaRecord, "steps" | "late" | "order">;

/** The buffers received, each number with its size in bytes. */
export type SentBuffers = ReadonlyMap<number, number>;

/** What a capture's result carries of the summary. */
export interface TreeRecordingField {
  treeRecording?: TreeRecordingSummary;
}
