import type { Cdp } from "./js-dialog-chromium-harness.ts";

/** What a test does with the page it built. */
export type PageCheck = (cdp: Cdp) => Promise<void>;
