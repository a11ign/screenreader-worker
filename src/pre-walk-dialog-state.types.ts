import type { FocusDescriptor } from "./browse-mode-guard.ts";
import type { CaptureDiagnostics } from "./capture-pure.ts";
import type { DialogAtStart } from "./dialog-at-start.ts";
import type { ReadingMode } from "./screen-reader-session.ts";

export type EscapeHold = {
  /** True when the Escape about to be pressed must be held back. Counts and remembers the hold. */
  shouldHold: () => Promise<boolean>;
  /** Presses `press` unless the hold applies. */
  pressUnlessHeld: (press: () => Promise<unknown>) => Promise<boolean>;
  /** How many presses were held back for a dialog, so that NVDA may still be in focus mode. */
  held: () => number;
};

/** What the hold reads from the page, at the moment of the press. `"anyFocus"`: a recovery anchor, held whatever focus reads. */
export type EscapeHoldReads = {
  readOpen: () => Promise<DialogAtStart | null>;
  readFocus: (() => Promise<FocusDescriptor>) | "anyFocus";
  /** A11-1243: given for a HOUSEKEEPING Escape, which is held from an NVDA in browse mode. Absent for an Escape a probe means. */
  browse?: BrowseModeHoldReads;
};

export type BrowseModeHoldReads = {
  /** The screen reader's mode; `undefined` for a backend that cannot say. */
  current: (() => Promise<ReadingMode | null>) | undefined;
  /** True after the read-through's start (the sweeps, the walk): a modal the capture did not begin with is a probe's, and is closed. */
  closesProbeModal: boolean;
};

/** The capture's marks, as the hold reads them. */
export type CaptureMarks = readonly { event?: string; [key: string]: unknown }[];

export type RecordHold = (fields: Record<string, unknown>) => void;

/** Makes the hold of one place: its name for the mark, the capture's marks, and the focus read. */
export type HoldAt = (where: string, diag: CaptureDiagnostics, readFocus: () => Promise<FocusDescriptor>) => EscapeHold;
