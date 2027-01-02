/** The shapes `tab-walk-in-frame-chromium.test.ts` drives its fixture's page with. Types only. */
import type { Cdp } from "./js-dialog-chromium-harness.ts";

/** One way the first stop of the page is in a frame: the query of the fixture's page. */
export type FrameCase = { name: string; query: Record<string, string>; otherProcess: boolean };

/** What a test does with the loaded page. */
export type UsePage = (cdp: Cdp) => Promise<void>;
