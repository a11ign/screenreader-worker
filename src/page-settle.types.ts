import type { censusShape } from "./capture-pure.ts";

export type SettleSeams = {
  census: () => Promise<Parameters<typeof censusShape>[0]>;
  /** The page's tab-stop count, `null` when unreadable. */
  tabbable: () => Promise<number | null>;
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
};

/** The shape the page has now, and when the first read that had it was made. */
export type Still = { shape: string; tabbable: number; since: number };

/** One read of the page; a `null` is a part that could not be read. */
export type ShapeRead = { shape: string | null; tabbable: number | null; since: number };

/** What a wait has seen so far. `isCensusSeen`: a whole shape, census and tab stops, was read once. */
export type SettleWatch = { startedAt: number; reads: number; still: Still | null; isCensusSeen: boolean; tabbable: number | null };

/** The `pageSettled` mark's fields. */
export type PageSettled = { reads: number; waitedMs: number; stillMs: number; tabbable: number | null }
  & ({ shape: string } | { settled: false; sawCensus: boolean });

/** A stand-in page in the tests: `[headings, tab stops]`. */
export type Page = readonly [number, number | null];

/** What a stand-in page reads as at a time of the stand-in clock. */
export type PageAt = (ms: number) => Page | null;

/** What the wait has seen, and the mark once there is one. */
export type Poll = { watch: SettleWatch; mark: PageSettled | null };
