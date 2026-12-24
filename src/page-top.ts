/**
 * THE PAGE'S OWN FIRST LINK (A11-933), read over CDP beside the heading probe.
 *
 * `h` searches on from the caret, so Control+Home on a heading finds the NEXT one and Control+Home on a link above it
 * finds that one. Two captures of one page can differ for that alone, and this is the page's own record of which it
 * served. It presses no key. It reads the top document only: no frame and no shadow root.
 */
import { openPageSession } from "./browser-session.ts";
import { errorText } from "./error-text.ts";

export const FIRST_LINK_EXPRESSION = `(() => {
  const rendered = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const link = document.querySelector("a[href],area[href],[role=link]");
  if (!link) return { link: null };
  const heading = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")].find(rendered);
  const name = link.getAttribute("aria-label") || link.textContent.trim()
    || link.querySelector("img[alt]")?.getAttribute("alt") || link.getAttribute("title") || "";
  return { link: {
    name: name.replace(/\\s+/g, " ").trim().slice(0, 200),
    rendered: rendered(link),
    beforeFirstHeading: heading ? Boolean(link.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING) : null,
  } };
})()`;

export interface FirstLink {
  name: string;
  rendered: boolean;
  /** `null` when the page has no rendered heading. */
  beforeFirstHeading: boolean | null;
}

/** A failed read is its own answer, never "the page has no link". */
export type FirstLinkRead = { read: true; link: FirstLink | null } | { read: false; error: string };

export async function readFirstLink(open: () => Pick<ReturnType<typeof openPageSession>, "evaluate" | "close"> = openPageSession): Promise<FirstLinkRead> {
  const page = open();
  try {
    const value = await page.evaluate(FIRST_LINK_EXPRESSION);
    return value ? { read: true, link: value.link } : { read: false, error: "the page answered nothing" };
  } catch (error) {
    return { read: false, error: errorText(error) };
  } finally {
    page.close();
  }
}
