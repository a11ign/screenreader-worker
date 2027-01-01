/** The shapes of the Tab walk's confirmed start and of the run it repeats (A11-1220). Types only, so nothing here runs. */
import type { CaptureDiagnostics } from "./capture-pure.ts";
import type { EmptyReason, WalkSeams, WalkStop } from "./tab-walk.ts";

/** What confirming a walk's start needs beside the walk's own seams. */
export interface StartSeams {
  /** Put the reader's cursor at the top. What the reader said for it: "" for nothing, null when that could not be read. */
  cursorToTop: () => Promise<string | null>;
  /** Rendered tab stops before the element of `identity`; null when that cannot be read. */
  tabStopsBefore: (identity: string | null) => Promise<number | null>;
}

/** One try at the start: what the reader said for the cursor key, what the Tab then read, and the tab stops before where it landed. */
export interface StartTry { said: string | null; phrase: string; before: number | null }

export interface StartConfirmed { confirmed: boolean; tries: StartTry[] }

/** An expression evaluated on a test's page, and its value. */
export type Evaluate = (expression: string) => Promise<unknown>;

/** What a test does with its fixture's page. */
export type UseFixture = (evaluate: Evaluate) => Promise<void>;

/** Everything a start confirmation does to the world, beside the walk's own seams. */
export interface StartIo {
  releaseFocus: () => Promise<unknown>;
  toTop: (diag: CaptureDiagnostics) => Promise<unknown>;
  heard: () => Promise<string[] | null>;
  tabStopsBefore: StartSeams["tabStopsBefore"];
}

/** Called as a try at the start begins. */
export type BeginTry = () => Promise<void>;

/** The seams of a walk that confirms its start. */
export type ConfirmingSeams = WalkSeams & Required<Pick<WalkSeams, "confirmStart">>;

/** How long a walk may go on: before `limitAt`, for at most `maxStops` stops. */
export interface WalkBounds { limitAt: number; maxStops: number }

/** A walk that goes round: the run of `length` stops that begins at `firstAt` and was walked `laps` full times. */
export interface WalkLoop { length: number; firstAt: number; laps: number }

/** What decides whether a finished walk reads the page's tab order. */
export interface WalkOutcome {
  stop: WalkStop;
  swallowed: readonly string[];
  startConfirmed: StartConfirmed | null;
  emptyReason: EmptyReason | null;
}
