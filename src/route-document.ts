/**
 * The key after a reload waits for the new document (A11-973). The route probe's first link can load the page again, and a
 * Tab sent before NVDA has the new document goes to the browser, which starts at the top: a skip link the user would not
 * have met. So where the activation replaced the document, our NVDA waits for the new one. guidepup waits for nothing.
 */
import type { CaptureDiagnostics } from "./capture-pure.ts";
import type { ScreenReaderSession } from "./screen-reader-session.ts";

/** NVDA's newest document and the loads it has completed, as the key found them. */
export type RouteDocumentMark = { document: number | null; loads: number };

/** The new document ready and loaded; ready, with no load completed in time; or neither within the ceiling. */
export type RouteDocumentEnd = "complete" | "ready" | "ceiling";

export interface RouteDocumentControl {
  mark(): Promise<RouteDocumentMark>;
  waitForNew(before: RouteDocumentMark): Promise<RouteDocumentEnd>;
}

export interface RouteDocumentIo {
  nvda: Pick<ScreenReaderSession, "routeDocument">;
  /** The page's `performance.timeOrigin`, `null` when it cannot be read. */
  documentOrigin: () => Promise<number | null>;
  diag: Pick<CaptureDiagnostics, "mark">;
}

/** Run `activate`, then wait for the document it replaced the page with, if it did. */
export async function withNewDocument<T>(activate: () => Promise<T>, { nvda: { routeDocument }, documentOrigin, diag }: RouteDocumentIo): Promise<T> {
  if (!routeDocument) return activate();
  const before = await routeDocument.mark();
  const originBefore = await documentOrigin();
  const result = await activate();
  const originAfter = await documentOrigin();
  // `null`: one of the two could not be read, so nothing says the page was replaced, and nothing is waited for.
  const replaced = originBefore === null || originAfter === null ? null : originBefore !== originAfter;
  const startedAt = Date.now();
  const endedBy = replaced ? await routeDocument.waitForNew(before) : null;
  diag.mark("routeDocument", { replaced, endedBy, waitedMs: Date.now() - startedAt });
  return result;
}
