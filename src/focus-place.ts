/**
 * BEFORE NVDA+Tab: HAS THE BROWSER'S TREE CAUGHT UP WITH WHERE THE PAGE DREW THE FOCUS? (A11-1124)
 *
 * NVDA+Tab is the only key of a Tab stop that can say "off screen" (NVDA 2026.3.2 `source/globalCommands.py`
 * `script_reportCurrentFocus`, reason QUERY; `source/controlTypes/processAndLabelStates.py` keeps `OFFSCREEN` for QUERY
 * alone). The state is `accState`, asked of the browser as NVDA speaks, and Chromium works it out from the tree its
 * browser process holds: `AXPlatformNodeWin` (`ax_platform_node_win.cc`, `IsOffscreen`) over
 * `AXTree::RelativeToTreeBoundsInternal` (`ui/accessibility/ax_tree.cc`), which walks up the containers, takes away each
 * one's scroll offset, and says off screen where a container that clips no longer meets the box. Position changes reach
 * that tree later than the page's own layout (`AXObjectCacheImpl::GetLocationSerializationDelay`), so a page that is
 * still may have a tree that is not. Whether that is why our reader missed "off screen" on 18633 is NOT established:
 * `"record"` measures it.
 *
 * THE RULE. The page is asked where the focused element is and whether it is off screen by the rule above; NVDA is asked
 * with the add-on's `near`, which says the focus object's live states and place and presses nothing.
 *  - Both say the same about off screen: the key is pressed.
 *  - They differ, and NVDA's place is not where the page's box is: the tree has not caught up. Both are asked again until
 *    they say the same, or the two boxes agree.
 *  - The boxes agree and the states still differ: the tree has caught up and this is the browser's own answer.
 * The signal is the browser's answer. The two ceilings are the last guard, and reaching one is recorded.
 *
 * NOT COMPARABLE, so pressed at once and counted: no element focused, a frame, a closed shadow root, a box with no width
 * or height (Chromium then gives another node's), and no answer from the page or NVDA.
 *
 * WHAT IT CANNOT SEE: a closed shadow root whose host is focusable by itself (the host is then compared, and a focused
 * element inside it that differs costs the key's ceiling), and a clip-path, which Chromium's rule does not read either.
 */
import type { PageRect } from "./page-changes.ts";
import type { NearAnswer } from "./page-caught-up.ts";

/** `"off"`: nothing is asked. `"record"`: asked and never waited for. `"wait"`: the rule. */
export type FocusPlaceMode = "off" | "record" | "wait";
export const FOCUS_PLACE_MODES: readonly FocusPlaceMode[] = ["off", "record", "wait"];

export type NotComparable = "no element" | "frame" | "closed shadow root" | "no box" | "page unanswered" | "nvda unanswered" | "no nvda place";

/** An ancestor that is scrolled, `depth` elements above the focused one; 0 is the window. */
export interface Scrolled { depth: number; left: number; top: number }

/** The page's own answer: `box` in CSS pixels of the window, `ratio` the device pixels to one of them. */
export interface PageFocusPlace { box: PageRect; offscreen: boolean; ratio: number; scrolled: Scrolled[] }
export type PageFocus = PageFocusPlace | { notComparable: NotComparable };

/**
 * Page-side: defines `a11ignPageFocus()`, which answers as `PageFocus`. The focused element is followed into open shadow
 * roots and through `aria-activedescendant`, because the browser reports the focus there.
 */
export const PAGE_FOCUS_FUNCTION = `const a11ignPageFocus = () => {
  const up = (node) => node.assignedSlot || node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return { notComparable: "no element" };
  if (["iframe", "frame", "object", "embed"].includes(el.localName)) return { notComparable: "frame" };
  // Focused, though nothing of its own makes it focusable: the host of a root that cannot be looked into.
  const scroller = el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth;
  if (!el.shadowRoot && !el.hasAttribute("tabindex") && el.tabIndex < 0 && !el.isContentEditable && !scroller && el.localName !== "dialog") return { notComparable: "closed shadow root" };
  const id = el.getAttribute("aria-activedescendant");
  if (id) el = el.getRootNode().getElementById(id) || el;
  const own = el.getBoundingClientRect();
  if (!(own.width > 0 && own.height > 0)) return { notComparable: "no box" };

  // What is left of the box after every ancestor that clips it, and the window.
  let { left, top, right, bottom } = own;
  const rootStyle = getComputedStyle(document.documentElement);
  // With \`html\` overflowing visibly, the \`body\`'s overflow is the window's, and clips nothing of its own.
  const bodyIsWindow = rootStyle.overflowX === "visible" && rootStyle.overflowY === "visible";
  const scrolled = scrollX || scrollY ? [{ depth: 0, left: Math.round(scrollX), top: Math.round(scrollY) }] : [];
  let position = getComputedStyle(el).position;
  let depth = 0;
  for (let node = up(el); node && node !== document.documentElement; node = up(node)) {
    depth += 1;
    // A \`body\` whose overflow is the window's scrolls with it, and the window's own entry says so.
    if ((node !== document.body || !bodyIsWindow) && (node.scrollLeft || node.scrollTop)) scrolled.push({ depth, left: Math.round(node.scrollLeft), top: Math.round(node.scrollTop) });
    const style = getComputedStyle(node);
    if (style.display === "contents") continue;
    // Only the chain of containing blocks clips: a positioned element escapes the ancestors between it and its block.
    const holdsFixed = style.transform !== "none" || style.perspective !== "none" || style.filter !== "none" || /paint|layout|strict|content/.test(style.contain);
    const holds = position === "fixed" ? holdsFixed : position === "absolute" ? holdsFixed || style.position !== "static" : true;
    if (!holds) continue;
    position = style.position;
    if ((node === document.body && bodyIsWindow) || style.display === "inline") continue;
    const paint = /paint|strict|content/.test(style.contain);
    const block = node.getBoundingClientRect();
    if (paint || style.overflowX !== "visible") { left = Math.max(left, block.left); right = Math.min(right, block.right); }
    if (paint || style.overflowY !== "visible") { top = Math.max(top, block.top); bottom = Math.min(bottom, block.bottom); }
  }
  const offscreen = !(Math.min(right, innerWidth) > Math.max(left, 0) && Math.min(bottom, innerHeight) > Math.max(top, 0));
  return { box: { left: own.left, top: own.top, width: own.width, height: own.height }, offscreen, ratio: devicePixelRatio, scrolled };
};`;

export const FOCUS_PLACE_EXPRESSION = `(() => { ${PAGE_FOCUS_FUNCTION} return a11ignPageFocus(); })()`;

export const FOCUS_PLACE_BOUNDS = {
  /** As `CATCH_UP_BOUNDS.askEveryMs`. */
  askEveryMs: 50,
  /** The last guard, for one key and for all the waits of one capture. */
  ceilingMs: 1_000,
  captureCeilingMs: 5_000,
  /** How far apart NVDA's left and top may be from the page's box, in device pixels. */
  agreePx: 2,
  /** When `"record"` asks again, after the key was sent. */
  laterMs: [250, 1_000] as readonly number[],
};

export type FocusPlaceBounds = typeof FOCUS_PLACE_BOUNDS;

/** One question of each, with when each was asked in ms after the last Tab (`null` with no Tab before it). No page text (ADR 0047). */
export interface FocusSample {
  page: PageFocusPlace | null;
  pageAtMs: number | null;
  /** `rect` in device pixels of the document's window; `offscreen` is whether it had the state `OFFSCREEN`. */
  nvda: { rect: PageRect; offscreen: boolean } | null;
  nvdaAtMs: number | null;
  notComparable?: NotComparable;
}

export interface FocusPlaceStep {
  /** The first question; `atKey` is the last before the key, where more than one was asked. */
  first: FocusSample;
  atKey?: FocusSample;
  /** `"agreed"`: the same about off screen. `"boxes"`: the boxes agree, the states not. `"differs"`: `"record"` did not wait. */
  endedBy: "agreed" | "boxes" | "differs" | "ceiling" | "not-comparable";
  waitedMs?: number;
  /** `"record"` only: asked again after the key. */
  later?: FocusSample[];
}

/** What the capture records. */
export interface FocusPlaceRecord {
  mode: FocusPlaceMode;
  /** Keys asked about, and the time of the first questions before them. */
  asked: number;
  askedMs: number;
  waits: number;
  waitedMs: number;
  /** Waits that ended on a ceiling, and keys not waited for because the capture's was spent. */
  ceilings: number;
  notComparable: number;
}

export interface FocusPlaceIo {
  /** `null` when the page did not answer. */
  page(): Promise<PageFocus | null>;
  /** `null` when NVDA did not answer. */
  near(): Promise<NearAnswer | null>;
  /** Wait, reading what NVDA sends meanwhile. */
  listen(ms: number): Promise<void>;
  now(): number;
}

type Verdict = "agreed" | "boxes" | "differs" | "not-comparable";

function verdictOf({ page, nvda }: FocusSample, agreePx: number): Verdict {
  if (!page || !nvda) return "not-comparable";
  if (page.offscreen === nvda.offscreen) return "agreed";
  const boxes = Math.abs(nvda.rect.left - page.box.left * page.ratio) <= agreePx && Math.abs(nvda.rect.top - page.box.top * page.ratio) <= agreePx;
  return boxes ? "boxes" : "differs";
}

/** One capture's. `tabAt` is when the last Tab was sent, on `now`'s clock; `null` before any. */
export class FocusPlace {
  private readonly mode: Exclude<FocusPlaceMode, "off">;
  private readonly bounds: FocusPlaceBounds;
  private readonly totals: Omit<FocusPlaceRecord, "mode"> = { asked: 0, askedMs: 0, waits: 0, waitedMs: 0, ceilings: 0, notComparable: 0 };

  constructor(mode: Exclude<FocusPlaceMode, "off">, bounds: Partial<FocusPlaceBounds> = {}) {
    this.mode = mode;
    this.bounds = { ...FOCUS_PLACE_BOUNDS, ...bounds };
  }

  record(): FocusPlaceRecord {
    return { mode: this.mode, ...this.totals };
  }

  async beforeKey(io: FocusPlaceIo, tabAt: number | null): Promise<FocusPlaceStep> {
    this.totals.asked += 1;
    const startedAt = io.now();
    const first = await this.sample(io, tabAt);
    this.totals.askedMs += io.now() - startedAt;
    const verdict = verdictOf(first, this.bounds.agreePx);
    if (verdict === "not-comparable") this.totals.notComparable += 1;
    if (verdict !== "differs" || this.mode === "record") return { first, endedBy: verdict };
    return this.waitForTree(io, tabAt, first);
  }

  /** `"record"`: ask again at each of `laterMs` after the key was sent. */
  async afterKey(io: FocusPlaceIo, step: FocusPlaceStep, { tabAt, sentAt }: { tabAt: number | null; sentAt: number }): Promise<void> {
    if (this.mode !== "record") return;
    step.later = [];
    for (const afterMs of this.bounds.laterMs) {
      await io.listen(Math.max(0, sentAt + afterMs - io.now()));
      step.later.push(await this.sample(io, tabAt));
    }
  }

  private async waitForTree(io: FocusPlaceIo, tabAt: number | null, first: FocusSample): Promise<FocusPlaceStep> {
    const left = this.bounds.captureCeilingMs - this.totals.waitedMs;
    if (left <= 0) {
      this.totals.ceilings += 1;
      return { first, endedBy: "ceiling", waitedMs: 0 };
    }
    const startedAt = io.now();
    const deadline = startedAt + Math.min(this.bounds.ceilingMs, left);
    let atKey = first;
    let endedBy: FocusPlaceStep["endedBy"] = "ceiling";
    while (io.now() < deadline) {
      await io.listen(Math.min(this.bounds.askEveryMs, deadline - io.now()));
      atKey = await this.sample(io, tabAt);
      const verdict = verdictOf(atKey, this.bounds.agreePx);
      if (verdict !== "differs") {
        endedBy = verdict;
        break;
      }
    }
    const waitedMs = io.now() - startedAt;
    this.totals.waits += 1;
    this.totals.waitedMs += waitedMs;
    if (endedBy === "ceiling") this.totals.ceilings += 1;
    if (endedBy === "not-comparable") this.totals.notComparable += 1;
    return { first, atKey, endedBy, waitedMs };
  }

  /** NVDA is not asked where the page's answer already leaves nothing to compare. */
  private async sample(io: FocusPlaceIo, tabAt: number | null): Promise<FocusSample> {
    const afterTab = () => (tabAt === null ? null : io.now() - tabAt);
    const pageAtMs = afterTab();
    const answer = await io.page();
    if (!answer || "notComparable" in answer) {
      return { page: null, pageAtMs, nvda: null, nvdaAtMs: null, notComparable: answer ? answer.notComparable : "page unanswered" };
    }
    const nvdaAtMs = afterTab();
    const near = await io.near();
    const focus = near?.focus;
    if (!focus?.rect) return { page: answer, pageAtMs, nvda: null, nvdaAtMs, notComparable: near ? "no nvda place" : "nvda unanswered" };
    return { page: answer, pageAtMs, nvda: { rect: focus.rect, offscreen: focus.states.includes("OFFSCREEN") }, nvdaAtMs };
  }
}
