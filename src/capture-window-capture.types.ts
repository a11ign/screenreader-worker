/** The shapes of `capture-window-capture.test.ts`'s stubs. */
import type { Diag, Mark } from "./capture-window.types.ts";

export type ProbeContext = { diag: Diag };

export type CaptureRecord = { diagnostics: Mark[] };
