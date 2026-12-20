/**
 * A browser window's title is the page's title followed by the browser's own words: ` - Profile 1 - Microsoft Edge`
 * always, and ` and 1 more page` before them when a second tab is open (A11-752). `pageTitleFromWindowTitle` takes
 * those words off the end of what NVDA spoke, so a capture can record the page's title apart from the window's.
 */
import { BROWSERS } from "./browsers.ts";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "Microsoft Edge" matches "Microsoft Edge" and Edge's own "Microsoft\u200b Edge" (zero-width space between the words). */
const browserNamePattern = (name: string) => name.split(" ").map(escapeRegExp).join("\\s?\u200b?\\s?");

const WINDOW_WORDS = new RegExp(
  `(?: and \\d+ more pages?)?(?: - Profile \\d+)? - (?:${Object.values(BROWSERS).map((b) => browserNamePattern(b.name)).join("|")})$`,
);

/**
 * @returns the spoken title without the browser's window words, or null when it does not end in a browser's name
 * (a live region can replace the title, so a title without the words is not known to be the window's).
 */
export function pageTitleFromWindowTitle(spoken: string): string | null {
  const match = WINDOW_WORDS.exec(spoken);
  if (!match) return null;
  return spoken.slice(0, match.index);
}
