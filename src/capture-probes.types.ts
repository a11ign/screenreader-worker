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

/** What `probeFocusReveal`'s Tabs read. `control` and `onFocus` are one stop's census pair, the last in the page. */
export interface RevealWalk {
  control: unknown;
  onFocus: unknown;
  /** Which signal said focus left the page, or null: it did not. */
  leftPage: "cdp" | "phrase" | null;
  revealedAt: number;
  tabs: number;
  error?: string;
  stayed?: boolean;
}

export interface RevealDismissalRequest {
  interaction: Record<string, unknown>;
  escape: { pressUnlessHeld: (press: () => Promise<unknown>) => Promise<unknown> };
  onFocus: unknown;
  leftPage: RevealWalk["leftPage"];
}

/** What was read either side of the Escape the page sees. The focus reads are null where no Escape was pressed. */
export interface RevealDismissal {
  afterEscape: unknown;
  focusBefore: string | null;
  focusAfter: string | null;
  escapeErrors: string[];
}

export interface ContextWalkRequest {
  interaction: Record<string, unknown>;
  diag: CaptureDiagnostics;
  titleBefore: string;
}
