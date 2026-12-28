/**
 * A CAPTURE THAT READ NOTHING OF ITS PAGE FAILS (A11-1076, A11-1073). A read-through of no line, or of nothing but the
 * page's title, its address and `blank`, is never `done` until the browser has said that there was nothing else to read.
 *
 * Guidepup-free, so a Linux test can import it.
 */
import { captureFault, FAULT } from "./capture-faults.ts";
import { lastMark, spokenTitleCarries, type CaptureDiagnostics } from "./capture-pure.ts";
import type { PageContent } from "./page-content.ts";

/** NVDA's words for the symbols of an address; which of them it says depends on its symbol level. */
const SPOKEN_SYMBOLS = new Set(["slash", "dot", "colon", "dash", "hyphen", "question", "equals", "and", "percent",
  "underscore", "line", "number", "tilde", "at", "plus"]);

const wordsOf = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{Nd}]+/gu) ?? [];
const addressKey = (text: string) => wordsOf(text).filter((word) => !SPOKEN_SYMBOLS.has(word)).join(" ");

function isAddress(line: string, addresses: (string | null)[]): boolean {
  const spoken = addressKey(line);
  return addresses.some((address) => !!address
    && [address, address.replace(/^[a-z]+:\/\//i, "")].some((form) => !!spoken && addressKey(form) === spoken));
}

/**
 * Does the line say no more than the title? It carries the whole page title and has no word the window's title lacks, so
 * `heading, level 1, Hello` is a line of the page, on a page titled "Hello".
 */
function isTitle(line: string, windowTitle: string, pageTitle: string | null): boolean {
  const titled = new Set(wordsOf(windowTitle || pageTitle || ""));
  const words = wordsOf(line);
  if (!words.length || !words.every((word) => titled.has(word))) return false;
  return !pageTitle || !wordsOf(pageTitle).length || spokenTitleCarries(line, pageTitle);
}

export type PageNotReadContext = {
  /** The page's own `document.title`, or null when it is not known. */
  pageTitle: string | null;
  /** The requested address and the one the navigation landed on. */
  addresses: (string | null)[];
  read: () => Promise<PageContent | null>;
};

type Decision = "page-never-drew" | "page-not-read" | "stands" | "unchecked";

function decide(noLine: boolean, content: PageContent | null): Decision {
  if (content && !content.drawn) return "page-never-drew";
  // An empty read holds no reading, whatever the cause, so it fails even where the browser says nothing.
  if (noLine) return "page-not-read";
  if (!content) return "unchecked";
  return content.readable && !content.onlyTitle ? "page-not-read" : "stands";
}

/**
 * Asks the browser only when no line is of the page. Marks `pageNotRead` whenever it asked, whatever it decides.
 * Run AFTER the older gates, which name more about the cause.
 */
export async function failIfPageNotRead(transcript: string[], diag: CaptureDiagnostics, { pageTitle, addresses, read }: PageNotReadContext): Promise<void> {
  const windowTitle = String(lastMark(diag, "documentReady")?.title ?? "");
  const ofThePage = (line: string) => line !== "blank" && !!line.trim()
    && !isTitle(line, windowTitle, pageTitle) && !isAddress(line, addresses);
  if (transcript.some(ofThePage)) return;
  const content = await read().catch(() => null);
  const decision = decide(transcript.length === 0, content);
  const readThrough = lastMark(diag, "readThrough");
  diag.mark("pageNotRead", {
    lines: transcript.length, stopReason: readThrough?.stopReason ?? null, firstStepError: readThrough?.firstStepError ?? null,
    content, decision,
  });
  if (decision === "page-never-drew") {
    throw captureFault(FAULT.PAGE_NEVER_DREW,
      `the page never drew: the read-through ended with ${transcript.length} line(s), none of the page, and the browser shows nothing`);
  }
  if (decision === "page-not-read") {
    throw captureFault(FAULT.PAGE_NOT_READ,
      `NVDA read nothing of the page: ${transcript.length} line(s), none of them past its title or address, and the browser `
      + (content ? "has content that was not heard" : "could not say what the page holds"));
  }
}
