/**
 * WHAT THE BROWSER SAYS IS THERE (A11-1076): one page-side question, asked when the load event does not come and when a
 * read-through ends with nothing of the page. No page text comes back, only what kind of thing is there.
 *
 * - `drawn`: the page shows anything at all, `aria-hidden` and `inert` content included: text, an image, a drawing, video,
 *   a frame or a form control.
 * - `readable`: it holds a heading, a link, a form control, or text (an image's `alt` included) that NVDA could reach:
 *   rendered, not `inert`, not `aria-hidden`, and not behind a modal that seals the page.
 * - `onlyTitle`: all that is reachable is text equal to the page's own title or address.
 *
 * Open shadow roots and same-origin frames are walked: a page built in them is drawn like any other.
 */
import { FIND_OPEN_MODAL_SOURCE, SEALING_MODAL_SOURCE } from "./dialog-at-start.ts";

export type PageContent = { readyState: string; drawn: boolean; readable: boolean; onlyTitle: boolean };

/** The page-side program. `renderedSource` is `browser-session.ts`'s `RENDERED_SOURCE`, passed in so neither imports the other. */
export const pageContentExpression = (renderedSource: string) => `(() => {${FIND_OPEN_MODAL_SOURCE}${SEALING_MODAL_SOURCE}
  const rendered = ${renderedSource};
  const { modals } = findSealingModal();
  const STRUCTURE = "h1, h2, h3, h4, h5, h6, a[href], button, input:not([type='hidden']), select, textarea, "
    + "[role='heading'], [role='link'], [role='button'], [role='textbox'], [role='combobox'], [role='checkbox'], [role='radio']";
  const PICTURE = "img, svg, canvas, video, iframe, frame, object, embed, input:not([type='hidden']), select, textarea, button";
  const squash = (text) => String(text || "").replace(/\\s+/g, " ").trim();
  const own = [squash(document.title), squash(location.href)];
  let drawn = false, readable = false, beyondTitle = false;
  const found = (text) => { readable = true; if (!own.includes(squash(text))) beyondTitle = true; };
  // An inert element is on screen although RENDERED leaves it out: it is drawn, and nothing reaches it.
  const shown = (el) => el.closest("[inert]")
    ? typeof el.checkVisibility !== "function" || el.checkVisibility({ visibilityProperty: true }) : rendered(el);
  const walk = (node, off, inModal) => {
    for (const child of node.childNodes) {
      if (drawn && beyondTitle) return;
      if (child.nodeType === 3) {
        if (!squash(child.nodeValue)) continue;
        const parent = child.parentElement || (node.host ? node.host : null);
        if (!parent || !shown(parent)) continue;
        drawn = true;
        if (!off && inModal && rendered(parent)) found(child.nodeValue);
        continue;
      }
      if (child.nodeType !== 1 || /^(head|script|style|noscript|template)$/i.test(child.localName)) continue;
      const hidden = off || child.matches("[aria-hidden='true'], [inert]");
      const within = inModal || modals.includes(child);
      const reachable = !hidden && within && rendered(child);
      if (child.matches(PICTURE) && shown(child)) drawn = true;
      if (reachable && child.matches(STRUCTURE)) { drawn = true; readable = true; beyondTitle = true; }
      const label = reachable && child.matches("img, svg, [role='img']")
        && (child.getAttribute("alt") || child.getAttribute("aria-label"));
      if (label) found(label);
      // A host's light children are read too: a slot shows them. A frame's are fallback text no browser here shows.
      if (child.shadowRoot) walk(child.shadowRoot, hidden, within);
      if (!/^(iframe|frame)$/i.test(child.localName)) walk(child, hidden, within);
      else if (child.contentDocument && child.contentDocument.body) walk(child.contentDocument.body, hidden, within);
    }
  };
  if (document.body) walk(document.body, document.documentElement.matches("[aria-hidden='true'], [inert]"), modals.length === 0);
  return { readyState: document.readyState, drawn, readable, onlyTitle: readable && !beyondTitle };
})()`;

/** Reads a page answer; anything unreadable is `null`, and `null` is never "nothing there". */
export function readPageContentAnswer(value: unknown): PageContent | null {
  const v = value as Partial<Record<keyof PageContent, unknown>> | null | undefined;
  if (!v || typeof v.readyState !== "string") return null;
  if (typeof v.drawn !== "boolean" || typeof v.readable !== "boolean" || typeof v.onlyTitle !== "boolean") return null;
  return { readyState: v.readyState, drawn: v.drawn, readable: v.readable, onlyTitle: v.onlyTitle };
}

/** Why a page whose load event did not come never drew, or `null` when it may be read as it stands. */
export function whyNeverDrew(content: PageContent | null): string | null {
  if (!content) return null;
  if (content.readyState === "loading") return "the HTML was still arriving (readyState loading)";
  return content.drawn ? null : `the page showed nothing (readyState ${content.readyState})`;
}
