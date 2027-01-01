import type { CaptureDiagnostics, phraseAction } from "./capture-pure.ts";

/** What a line read has asked NVDA about the bottom of the page. */
export interface BottomCheck {
  /** The line read asks; the object read does not. */
  mayAsk: boolean;
  asked: number;
  /** NVDA said "Bottom": the same line once more is the last. */
  hasSaidBottom: boolean;
  diag: CaptureDiagnostics;
}

export interface LineEndRequest {
  phrase: string;
  heard: number;
  tracker: Parameters<typeof phraseAction>[2];
  bottom: BottomCheck;
}

export type NextLineAnswer = "bottom" | "more" | "unanswered";
