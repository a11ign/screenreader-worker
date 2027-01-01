/** The shapes `walk-start-confirmed-cdp.test.ts` drives its fixture's page with. Types only. */

/** An expression evaluated on the page, and its value. */
export type Evaluate = (expression: string) => Promise<unknown>;

/** What a test does with the page. */
export type UseFixture = (evaluate: Evaluate) => Promise<void>;
