// A CAPTURE NEVER TYPES INTO THE PAGE (A11-702).
//
// Page 18150 focuses its search field on load. NVDA's `autoPassThroughOnFocusChange` puts it in focus mode on an
// editable, so a sweep's quick-navigation key (`H`) was typed into the field and the page filtered itself:
// 94 of 138 units differed between two captures. Three parts live here, all pure or behind an injected seam so a
// test drives them without NVDA or a browser:
//
//   1. `focusTypesIntoPage`  where focus is, and would a key sent now reach the page as text?
//   2. `ensureBrowseMode`    blur, Escape, then ASK NVDA (its own browse/focus toggle announces the mode), then
//                            re-read focus. Established only when NVDA said "browse mode" and focus does not type.
//   3. the input watch       trusted `input` events outside a typing window the worker opened on
//                            purpose, read at the end of the capture; any entry fails the capture.

const TEXT_ENTRY_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);

/** What the page says about the deep active element (see `FOCUS_DESCRIPTOR_EXPRESSION`). `null` = the page did not answer. */
export type FocusDescriptor = {
  hasFocus: boolean; crossOrigin: boolean;
  tag: string | null; type: string | null; role: string | null; editable: boolean;
} | null;

export type FocusVerdict = "types" | "clear" | "unknown";

/** The deep active element, through open shadow roots and same-origin frames, as plain data. */
export const FOCUS_DESCRIPTOR_EXPRESSION = `(() => {
  let el = document.activeElement;
  let crossOrigin = false;
  for (let guard = 0; el && guard < 50; guard += 1) {
    if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      const inner = el.contentDocument;
      if (!inner) { crossOrigin = true; break; }
      if (!inner.activeElement || inner.activeElement === inner.body) { el = null; break; }
      el = inner.activeElement; continue;
    }
    break;
  }
  const tag = el && el.tagName ? el.tagName.toLowerCase() : null;
  return {
    hasFocus: document.hasFocus(), crossOrigin, tag,
    type: el && el.getAttribute ? (el.getAttribute("type") || "").toLowerCase() : null,
    role: el && el.getAttribute ? (el.getAttribute("role") || "").toLowerCase() : null,
    editable: Boolean(el && el.isContentEditable),
  };
})()`;

const PASS_THROUGH_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider", "application"]);

/**
 * `types`: a key pressed now would reach the page as text (NVDA passes these through on focus). `unknown`: the page
 * did not answer, or focus is in a cross-origin frame we cannot see into. Anything else is `clear`.
 */
export function focusTypesIntoPage(d: FocusDescriptor): FocusVerdict {
  if (!d || typeof d !== "object") return "unknown";
  if (d.crossOrigin) return "unknown";
  if (d.editable) return "types";
  if (d.role && PASS_THROUGH_ROLES.has(d.role)) return "types";
  if (d.tag === "textarea" || d.tag === "select") return "types";
  if (d.tag === "input") return TEXT_ENTRY_TYPES.has(d.type ?? "") ? "types" : "clear";
  return "clear";
}

/** The last browse/focus-mode announcement in some speech, or `null` when NVDA said neither. */
export function modeAnnounced(phrases: readonly string[]): "browse" | "focus" | null {
  for (let i = phrases.length - 1; i >= 0; i -= 1) {
    const said = /\b(browse|focus) mode\b/i.exec(phrases[i]);
    if (said) return said[1].toLowerCase() as "browse" | "focus";
  }
  return null;
}

/** Everything `ensureBrowseMode` does to the world, as one seam. */
export type BrowseModeIo = {
  readFocus: () => Promise<FocusDescriptor>;
  /** Blur the active element and take focus back to the window (`FOCUS_RESTORE_EXPRESSION`). */
  blur: () => Promise<void>;
  escape: () => Promise<void>;
  /** NVDA+Space, and what NVDA then said. */
  toggleMode: () => Promise<string[]>;
};

export type BrowseModeCheck = {
  before: FocusVerdict; focusWas: FocusDescriptor; blurred: boolean; escaped: boolean;
  nvdaSaid: Array<"browse" | "focus" | null>; focusAfter: FocusVerdict; established: boolean;
};

/**
 * Put NVDA in browse mode with focus out of any editable field, and PROVE it. Never throws: any failure is
 * `established: false`, which the caller turns into a refused sweep.
 */
export async function ensureBrowseMode(io: BrowseModeIo, mark?: (check: BrowseModeCheck) => void): Promise<BrowseModeCheck> {
  const check: BrowseModeCheck = {
    before: "unknown", focusWas: null, blurred: false, escaped: false, nvdaSaid: [], focusAfter: "unknown", established: false,
  };
  try {
    check.focusWas = await io.readFocus().catch(() => null);
    check.before = focusTypesIntoPage(check.focusWas);
    // `unknown` blurs too: the blur is what takes focus back to the top document.
    if (check.before !== "clear") {
      await io.blur(); check.blurred = true;
      await io.escape(); check.escaped = true;
    }
    const first = modeAnnounced(await io.toggleMode());
    check.nvdaSaid.push(first);
    let last = first;
    if (first === "focus") { // it was in browse mode and the toggle left it: toggle back
      last = modeAnnounced(await io.toggleMode());
      check.nvdaSaid.push(last);
    }
    check.focusAfter = focusTypesIntoPage(await io.readFocus().catch(() => null));
    check.established = last === "browse" && check.focusAfter === "clear";
  } catch (error) {
    void error; // not established; the mark says so
  }
  mark?.(check);
  return check;
}

// ---- the input watch --------------------------------------------------------------------------------------

/**
 * Installed in the top document and every same-origin frame. Records only TRUSTED `input` events on text-entry fields,
 * which are exactly "a key we sent reached a field"; the page's own scripts dispatch untrusted ones. An entry made
 * while `window.top.__a11ignTypingWindow` names a probe is marked `allowed`.
 */
export const INSTALL_INPUT_WATCH_EXPRESSION = `(() => {
  const top = window;
  if (top.__a11ignInputLog) return { already: true, framesNotWatched: 0 };
  top.__a11ignInputLog = [];
  top.__a11ignTypingWindow = null;
  let framesNotWatched = 0;
  const describe = (e, path) => {
    const t = e.target;
    const label = t && t.getAttribute ? (t.getAttribute("aria-label") || t.getAttribute("name") || t.id || "") : "";
    return {
      field: (t && t.tagName ? t.tagName.toLowerCase() : "?") + (t && t.type ? "[" + t.type + "]" : "") + (label ? " " + String(label).slice(0, 40) : ""),
      frame: path, event: e.type, inputType: e.inputType || null,
      data: e.data == null ? null : String(e.data).slice(0, 16),
      window: top.__a11ignTypingWindow,
    };
  };
  const watch = (win, path) => {
    try {
      // Text-entry targets only: a click on a checkbox or radio also fires a trusted \`input\`, and a quick-nav letter
      // typed into a page lands in a text field, a textarea, an editable region or a select.
      const typesText = (t) => {
        if (!t || !t.tagName) return false;
        const tag = t.tagName.toLowerCase();
        if (tag === "textarea" || tag === "select" || t.isContentEditable) return true;
        return tag === "input" && ${JSON.stringify([...TEXT_ENTRY_TYPES])}.indexOf((t.getAttribute("type") || "").toLowerCase()) >= 0;
      };
      // \`input\` only: it fires when the value really changed, which \`beforeinput\` (cancellable) does not say.
      // Insertions only: Escape in a search field clears it with a trusted \`input\` (deleteContent*), which the worker's own
      // Escape presses cause and which is not a key typed into the page.
      win.addEventListener("input", (e) => {
        if (e.isTrusted && typesText(e.target) && String(e.inputType || "").indexOf("insert") === 0) top.__a11ignInputLog.push(describe(e, path));
      }, true);
      const frames = win.document.querySelectorAll("iframe,frame");
      Array.prototype.forEach.call(frames, (f, i) => {
        let inner = null;
        try { inner = f.contentWindow && f.contentWindow.document ? f.contentWindow : null; } catch (e) { inner = null; }
        if (inner) watch(inner, path ? path + "/" + i : String(i)); else framesNotWatched += 1;
      });
    } catch (e) { framesNotWatched += 1; }
  };
  watch(top, "");
  return { installed: true, framesNotWatched };
})()`;

export const OPEN_TYPING_WINDOW_EXPRESSION = (label: string) => `(() => { window.__a11ignTypingWindow = ${JSON.stringify(label)}; return true; })()`;
export const CLOSE_TYPING_WINDOW_EXPRESSION = `(() => { window.__a11ignTypingWindow = null; return true; })()`;
export const READ_INPUT_WATCH_EXPRESSION = `(() => (window.__a11ignInputLog || null))()`;

export type InputEntry = { field: string; frame: string; event: string; inputType: string | null; data: string | null; window: string | null };

/** The entries typed OUTSIDE a window the worker opened on purpose. */
export function unexpectedInput(log: unknown): InputEntry[] | null {
  if (!Array.isArray(log)) return null;
  return log.filter((entry): entry is InputEntry => Boolean(entry) && typeof entry === "object" && !(entry as InputEntry).window);
}

/** The fault message for a capture whose page was typed into. */
export function pageTypedIntoMessage(entries: readonly InputEntry[]): string {
  const first = entries[0];
  return `the capture typed ${JSON.stringify(first.data ?? first.inputType ?? "")} into ${first.field}`
    + `${entries.length > 1 ? ` (and ${entries.length - 1} more)` : ""}: a capture never types into the page`;
}
