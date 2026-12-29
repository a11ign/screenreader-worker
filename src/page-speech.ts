/**
 * WHICH OF WHAT NVDA SAID ANSWERS A KEY, when the page speaks too (A11-1122). The page can always speak first, so the
 * order of speech says nothing: a key's answer is the speech that belongs to it. `docs/live-text-a11-1122.md`.
 *
 * LIVE TEXT is an utterance NVDA caused by the event `liveRegionChange`, or one whose whole phrase equals a text the
 * page's live regions were seen to hold (`LIVE_TEXT_LOG_INSTALL`, `browser-session.ts`). The second is needed because
 * half of an endless page's utterances come with the cause `unknown`. Speech the key's own script made, and speech a
 * `gainFocus` caused, is never live text.
 */
import { speechKey } from "./capture-pure.ts";

export interface SpokenUtterance {
  phrase: string;
  ms: number;
  cause?: { kind: string; name?: string } | undefined;
  inScript?: boolean | undefined;
}

/** One live region: what it was seen to hold, and how long ago it changed, the latest changes only. */
export interface LiveRegion {
  texts: string[];
  agesMs: number[];
}

/** What the page's log answers. Ages and not times, so no two clocks are compared. */
export interface LiveTextSnapshot {
  texts: string[];
  regions: LiveRegion[];
  changes: number;
  dropped: number;
}

/**
 * What can answer a key: `script` speaks inside its own script (quick navigation, NVDA+Tab, arrows), `tab` moves the
 * focus, and `open` can be answered by a live region (Enter, Space, NVDA+F7, Escape, typed characters and plain keys in
 * focus mode). `tab` and `open` keys can change the page.
 */
export type AnswerKind = "script" | "tab" | "open";

/** Keys NVDA answers only in their own script: the title and the current line (A11-1046). */
const ONLY_SCRIPT: readonly string[] = ["nvda+t", "nvda+uparrow"];
const OPEN_KEYS: readonly string[] = ["enter", "space", "nvda+f7", "escape"];

export function answerKindOf(key: string, { typed, inField }: { typed: boolean; inField: boolean }): AnswerKind {
  if (typed) return "open";
  const name = key.toLowerCase();
  if (name === "tab" || name === "shift+tab") return "tab";
  return OPEN_KEYS.includes(name) || inField ? "open" : "script";
}

/** Speech that is the screen reader's own answer, whatever its words. */
export const neverLive = ({ inScript, cause }: SpokenUtterance): boolean => inScript === true || cause?.name === "gainFocus";

export const causedByLiveRegion = ({ cause }: SpokenUtterance): boolean => cause?.kind === "event" && cause.name === "liveRegionChange";

/** The whole phrase, never a part of one: a typed "1" is not the region's "Price 113". */
export function isLiveText(utterance: SpokenUtterance, texts: ReadonlySet<string>): boolean {
  if (neverLive(utterance)) return false;
  return causedByLiveRegion(utterance) || texts.has(speechKey(utterance.phrase));
}

export const liveKeys = ({ texts }: Pick<LiveTextSnapshot, "texts">): Set<string> => new Set(texts.map(speechKey).filter(Boolean));

/** The stretch in which only the page could change itself: after the last call that could, and before this call's key. */
export interface Stretch {
  afterMs: number;
  beforeMs: number;
}

/** One change can be a late answer to the earlier key; two or more are the page's own. */
const CHANGES_BY_ITSELF = 2;

/** The log, and when the page was asked and answered: each age was taken somewhere between the two. */
export interface PageRead {
  snapshot: LiveTextSnapshot;
  askedAtMs: number;
  answeredAtMs: number;
}

/**
 * Was the region this utterance came from changing by itself? The region is found by its words; an utterance known only
 * by its cause could be any region's. A change counts only where it was inside the stretch whenever the page took its
 * age, so a slow answer never turns a late answer to the earlier key into the page talking.
 */
function changingByItself(utterance: SpokenUtterance, { snapshot: { regions }, askedAtMs, answeredAtMs }: PageRead, stretch: Stretch): boolean {
  const said = speechKey(utterance.phrase);
  const holding = regions.filter(({ texts }) => texts.some((text) => speechKey(text) === said));
  return (holding.length ? holding : regions).some(({ agesMs }) =>
    agesMs.filter((age) => askedAtMs - age > stretch.afterMs && answeredAtMs - age < stretch.beforeMs).length >= CHANGES_BY_ITSELF);
}

export interface Answer<U> {
  utterances: readonly U[];
  key: string;
  kind: AnswerKind;
  stretch: Stretch;
  /** The page's log, or `null` when the page cannot be asked. Asked at most once, and only for speech not settled without it. */
  read: () => Promise<PageRead | null>;
}

/** The utterance that answers the key, or `undefined` when nothing said was its answer. */
export async function answerOf<U extends SpokenUtterance>({ utterances, key, kind, stretch, read }: Answer<U>): Promise<U | undefined> {
  if (kind === "script") {
    const own = utterances.find(({ inScript }) => inScript);
    if (own || ONLY_SCRIPT.includes(key.toLowerCase())) return own;
  }
  let page: Awaited<ReturnType<typeof read>> | undefined;
  for (const utterance of utterances) {
    if (neverLive(utterance)) return utterance;
    // A script key or a Tab is never answered by a live region: the cause alone says enough.
    if (kind !== "open" && causedByLiveRegion(utterance)) continue;
    page = page === undefined ? await read() : page;
    // Unasked, nothing is taken from a key a live region can answer.
    if (!page) return utterance;
    const live = isLiveText(utterance, liveKeys(page.snapshot));
    if (!live || (kind === "open" && !changingByItself(utterance, page, stretch))) return utterance;
  }
  return undefined;
}
