import type { CaptureDiagnostics } from "./capture-pure.ts";

/** What `probeFocusContext`'s Tabs read. `control` and `titleAfter` are the last stop in the page. */
export interface ContextWalk {
  control: string;
  titleAfter: string;
  stops: number;
  /** Which signal said focus left the page, or null: it did not. */
  leftPage: "cdp" | "phrase" | null;
  swallowed: string[];
  reached: Set<string>;
}

export interface ContextWalkRequest {
  interaction: Record<string, unknown>;
  diag: CaptureDiagnostics;
  titleBefore: string;
}
