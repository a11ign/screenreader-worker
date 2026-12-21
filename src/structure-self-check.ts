/**
 * A capture that found none of the structure its page has fails, instead of agreeing with itself (A11-711).
 *
 * The v0.22.5 gate: 126 of 130 captures ended every structure sweep `browseModeNotEstablished` (the guard
 * from #134), so `structure` came back empty, and two empty captures agree. Nothing asked "did this capture
 * find the structure the page has?". This is that question, asked once per capture, by the capture itself.
 *
 * The definition (the same words as `a11ign-gate-report` in screenreader-fleet, which reads the saved records;
 * the two cannot share a module across repositories, so each is pinned by the same v0.22.5-shaped fixture):
 *
 * - HAS STRUCTURE: the first `pageState` mark (the DOM census taken before the first probe) carries a numeric
 *   `heading > 0` or `link > 0`. A census that failed (`{ error: "not counted" }`) or is absent is UNKNOWN,
 *   and never fails a capture: "not counted" is not "has structure".
 * - ALL SWEEPS SKIPPED: at least one `sweep` mark, and every one has `prevStop === "browseModeNotEstablished"`.
 * - STRUCTURE EMPTY: every list in `structure` is empty.
 *
 * A capture fails when it has structure and (all sweeps were skipped or the structure is empty).
 *
 * Guidepup-free, so a Linux test can import it. NOT in `RECOVERABLE`: a fresh NVDA is not known to restore
 * browse mode, and the ticket asks for a failed capture, not a retried one.
 */
import { captureFault, FAULT } from "./capture-faults.ts";
import type { CaptureDiagnostics } from "./capture-pure.ts";

const SKIPPED_STOP = "browseModeNotEstablished";

type DiagEntry = { event: string; [key: string]: unknown };

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

type BehindModal = { heading: number; link: number };
type Census = { heading: number; link: number; behindModal: BehindModal | null };

/** `behindModal` of the census (A11-801): the headings and links outside an open native modal; `null` when none is open or unread. */
function behindModalOf(value: unknown): BehindModal | null {
  const v = value as { heading?: unknown; link?: unknown } | null | undefined;
  return v && isCount(v.heading) && isCount(v.link) ? { heading: v.heading, link: v.link } : null;
}

/** The census counts of the first `pageState` mark, or `null` when it is absent or failed ("unknown"). */
function censusOf(entries: DiagEntry[]): Census | null {
  const census = entries.find((entry) => entry.event === "pageState");
  if (!census || !isCount(census.heading) || !isCount(census.link)) return null;
  return { heading: census.heading, link: census.link, behindModal: behindModalOf(census.behindModal) };
}

/**
 * Why a page behind a native modal has no structure to find (A11-801, page 18605): `showModal()` makes the rest of the page
 * inert, so the browser's tree holds the dialog alone and browse mode has nothing outside it to land on. Said in the failure's
 * own words so "82 links" is not read as 82 reachable ones. It explains the failure; it does not excuse it.
 */
function modalReason(census: Census): string {
  const behind = census.behindModal;
  if (!behind || (behind.heading === 0 && behind.link === 0)) return "";
  return ` ${behind.heading} of those headings and ${behind.link} of those links are behind an open native modal dialog, which makes `
    + `them inert: the page is held by the dialog, and only its own ${census.heading - behind.heading} headings and `
    + `${census.link - behind.link} links are reachable.`;
}

const structureTotal = (structure: Record<string, unknown[]>) =>
  Object.values(structure).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0);

/**
 * Throws `structure-sweeps-skipped` when the page has headings or links and the capture found none of its
 * structure. Marks `structureSelfCheck` every time, pass or fail, so "not checked" and "checked, fine" are
 * never the same silence.
 */
export function failIfStructureSweepsSkipped(structure: Record<string, unknown[]>, diag: CaptureDiagnostics): void {
  const entries = diag.entries as DiagEntry[];
  const census = censusOf(entries);
  const sweeps = entries.filter((entry) => entry.event === "sweep");
  const hasStructure = census !== null && (census.heading > 0 || census.link > 0);
  const allSweepsSkipped = sweeps.length > 0 && sweeps.every((sweep) => sweep.prevStop === SKIPPED_STOP);
  const found = structureTotal(structure);
  diag.mark("structureSelfCheck", { checked: true, hasStructure, allSweepsSkipped, structureFound: found, behindModal: census?.behindModal ?? null });
  if (!hasStructure || (!allSweepsSkipped && found > 0)) return;
  const why = allSweepsSkipped
    ? `all ${sweeps.length} structure sweeps stopped ${SKIPPED_STOP}` + (found === 0 ? " and the structure is empty" : "")
    : "the structure is empty";
  throw captureFault(FAULT.STRUCTURE_SWEEPS_SKIPPED,
    `the page has ${census.heading} headings and ${census.link} links, but ${why}. Failing the capture rather than `
    + `saving an empty structure that would agree with any other empty one.` + modalReason(census));
}
