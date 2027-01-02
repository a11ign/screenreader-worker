/** One line of the fake page: what NVDA reads of it, and the element types that start and end on it. */
export type Line = { text: string; is?: string[] };

/** A quick-navigation command of the fake NVDA, or its line read. */
export type Command = "line" | { type: string; by: 1 | -1 };

/** The fake page and what the fake NVDA has said of it. */
export type World = {
  lines: Line[]; caret: number; log: string[]; census: Record<string, number>; isLineReadFailing: boolean; lineReads: number;
};

/** One mark of the capture's diagnostics. */
export type Mark = Record<string, unknown>;
