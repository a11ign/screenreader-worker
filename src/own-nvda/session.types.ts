import type { OwnNvdaOptions } from "./lifecycle.ts";

/** What one start is asked beyond the session's own options. */
export type StartAsk = Pick<OwnNvdaOptions, "logFile" | "onSpawned" | "treeRecording">;
