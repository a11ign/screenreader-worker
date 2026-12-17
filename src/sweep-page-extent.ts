/**
 * THE PAGE'S EXTENT AROUND THE STRUCTURE SWEEP (A11-661).
 *
 * NVDA scrolls the browser as its caret moves, so a page that loads more as it is scrolled (infinite scroll) grows under
 * the sweep. This builds the detail of the one `sweepPageExtent` diagnostics mark: two readings, one on each side of the
 * sweep. It holds READINGS ONLY -- no `grew` flag, no verdict; what growth means is the measure's decision.
 *
 * `readAt` is NESTED, not flat: census readers treat every top-level number on a mark as an element count.
 */
export type PageExtentReading = {
  documentHeight: number; scrollY: number; link: number; targetMatch?: unknown; targetUrl?: unknown;
};
export type ReadAt = { startedAtMs: number; tookMs: number };
type Side = (PageExtentReading & { readAt: ReadAt }) | { error: "not measured"; readAt: ReadAt };

export type SweepPageExtentDetail = {
  before: Side;
  after: Side | { error: "left the site" };
};

function side(reading: PageExtentReading | null, startedAtMs: number, tookMs: number): Side {
  const readAt = { startedAtMs, tookMs };
  if (!reading) return { error: "not measured", readAt };
  const { documentHeight, scrollY, link, targetMatch, targetUrl } = reading;
  return { documentHeight, scrollY, link, targetMatch, targetUrl, readAt };
}

/**
 * @param before the reading taken just before the sweep, or `null` when it failed
 * @param after the reading taken just after it; `null` when it failed. Ignored when `leftSite` (no read is made then, as
 *   a reading would describe another site -- #1363)
 */
export function sweepPageExtentMark({ before, after, beforeAt, afterAt, leftSite }: {
  before: PageExtentReading | null; after: PageExtentReading | null;
  beforeAt: ReadAt; afterAt: ReadAt; leftSite: boolean;
}): SweepPageExtentDetail {
  return {
    before: side(before, beforeAt.startedAtMs, beforeAt.tookMs),
    after: leftSite ? { error: "left the site" } : side(after, afterAt.startedAtMs, afterAt.tookMs),
  };
}
