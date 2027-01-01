/** The shapes `tab-walk-inner-parts-chromium.test.ts` drives its fixture's page with. Types only. */
import type { Cdp } from "./js-dialog-chromium-harness.ts";
import type { WalkState } from "./tab-walk.ts";

/** What a test does with the loaded page. */
export type UsePage = (cdp: Cdp) => Promise<void>;

/** A walk as it is being made: its state, and the id the page saw at each recorded stop. */
export type Walked = { state: WalkState; ids: string[] };
