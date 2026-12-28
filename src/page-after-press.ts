/**
 * The browser's signal for the end of a press (A11-1049): a DevTools watch on the page, started BEFORE the key. It says
 * whether a navigation is under way, and gives a revision that moves when the page does: a navigation begun or committed,
 * a same-document one, or a DOM mutation. The quiet time is the caller's, on the caller's clock, so a frozen page's held
 * clock and timers do not touch it. Frames and shadow roots are not observed: our add-on's `bufferChange` covers them.
 */
import { openPageSession } from "./browser-session.ts";
import type { PageReading, PageWatch } from "./end-of-speech.ts";

const INSTALL = `(() => {
  if (window.__a11ignPressWatch) return;
  const watch = window.__a11ignPressWatch = { changes: 0 };
  watch.observer = new MutationObserver((records) => { watch.changes += records.length; });
  watch.observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
})()`;

const READ = `({ readyState: document.readyState, origin: performance.timeOrigin, changes: window.__a11ignPressWatch?.changes ?? -1 })`;

const REMOVE = `(() => { window.__a11ignPressWatch?.observer.disconnect(); delete window.__a11ignPressWatch; })()`;

const NAVIGATION_EVENTS = ["Page.frameStartedLoading", "Page.frameNavigated", "Page.navigatedWithinDocument"];

export async function watchPageAfterPress(open: typeof openPageSession = openPageSession): Promise<PageWatch> {
  const session = open();
  let mainFrame: string | null = null;
  let loading = false;
  let navigations = 0;
  session.onEvent((method, params) => {
    const frameId = params?.frameId ?? params?.frame?.id;
    if (frameId !== mainFrame) return;
    if (method === "Page.frameStartedLoading") loading = true;
    if (method === "Page.frameStoppedLoading") loading = false;
    if (NAVIGATION_EVENTS.includes(method)) navigations += 1;
  });
  try {
    await session.send("Page.enable", {});
    mainFrame = (await session.send("Page.getFrameTree", {})).frameTree.frame.id;
    await session.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTALL });
    await session.evaluate(INSTALL);
  } catch (error) {
    session.close();
    throw error;
  }
  return {
    async read(): Promise<PageReading> {
      // A dropped socket lost the subscriptions, so nothing it says now means anything.
      if (session.dropped()) return { busy: true, revision: "dropped" };
      const page = await session.evaluate(READ).catch(() => undefined); // a document being replaced cannot be asked
      if (!page) return { busy: true, revision: `${navigations}|unread` };
      return { busy: loading || page.readyState !== "complete", revision: `${navigations}|${page.origin}|${page.changes}` };
    },
    async close() {
      // The added script goes with the session; the observer in the current document is taken off first. A page that
      // cannot be asked has nothing of the watch to take away.
      await session.evaluate(REMOVE).catch(() => undefined);
      session.close();
    },
  };
}
