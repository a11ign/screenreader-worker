/** One line of the fake page: what NVDA reads of it, and the element types that start and end on it. */
export type Line = { text: string; is?: string[] };

/** A quick-navigation command of the fake NVDA, or its line read. */
export type Command = "line" | { type: string; by: 1 | -1 };

/** The fake page and what the fake NVDA has said of it. */
export type World = {
  lines: Line[]; caret: number; log: string[]; census: Record<string, number>; isLineReadFailing: boolean; lineReads: number; escapes: number;
};

/** One mark of the capture's diagnostics. */
export type Mark = Record<string, unknown>;

/** What the dialog watch's peek gives back, as much of it as the hidden-drawer test reads. */
export type PeekedWatch = { entries: { kind: string; modal?: boolean; name?: string }[] | null };

/** The hold an anchor is handed: `true` keeps its Escape back. */
export type HoldEscape = () => Promise<boolean>;
