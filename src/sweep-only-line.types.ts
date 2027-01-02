import type { ForwardWalk } from "./sweep-walk-plan.ts";

/** Why a walk ended, as much of it as this reads. */
export type EndedWalk = { stop?: string };

/** One sweep after both of its walks, as the line read is decided from. */
export type LineSweep = {
  type: string;
  walked: { forward: ForwardWalk; prevOutcome: EndedWalk | undefined; nextOutcome: EndedWalk | undefined };
  /** How the read of the page's first element ended, when it could not say. */
  headStop?: string | undefined;
  rows: number;
  census: number | null;
};

export type UnreadStop = "deadline" | "leftSite" | "browseModeNotEstablished" | "error";

/** The sweep's own keys and log. `pressReadLine` presses NVDA+Up under the sweep's guard and says why it did not. */
export type LineIo = {
  mustStop: () => Exclude<UnreadStop, "error" | "browseModeNotEstablished"> | null;
  anchorTop: () => Promise<void>;
  /** NVDA's speech log; `undefined` when it could not be read. */
  spoken: () => Promise<readonly string[] | undefined>;
  pressReadLine: (failures: string[]) => Promise<"placeLost" | "refused" | null>;
};

/** The line is the row, or it does not name the type (`{}`), or it could not be read and the list is not complete. */
export type OnlyLine = { row?: string; unread?: { stop: UnreadStop; error?: string } };
