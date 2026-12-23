// A CAPTURE NEVER TYPES INTO THE PAGE (A11-702).
//
// Page 18150 focuses its search field on load. NVDA's `autoPassThroughOnFocusChange` puts it in focus mode on an
// editable, so a sweep's quick-navigation key (`H`) was typed into the field and the page filtered itself:
// 94 of 138 units differed between two captures. Three parts live here, all pure or behind an injected seam so a
// test drives them without NVDA or a browser:
//
//   1. `focusTypesIntoPage`  where focus is, and would a key sent now reach the page as text?
//   2. `ensureBrowseMode`    blur and Escape (unless held) when focus types, then re-read focus. FOCUS decides: established when
//                            focus no longer types. NVDA's spoken mode can only VETO ("focus mode" said since the check
//                            began); silence does not block, because NVDA's default gives the mode as a sound
//                            (`virtualBuffers.passThroughAudioIndication` is true), and the check never presses NVDA+Space
//                            (A11-710: it waited for words NVDA never speaks and refused 126 of 130 captures' sweeps).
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

/** Everything `ensureBrowseMode` does to the world, as one seam. It presses no NVDA key. */
export type BrowseModeIo = {
  readFocus: () => Promise<FocusDescriptor>;
  /** Blur the active element and take focus back to the window (`FOCUS_RESTORE_EXPRESSION`). */
  blur: () => Promise<void>;
  escape: () => Promise<void>;
  /** True when that Escape must not reach the page (A11-820: the dialog the capture began in). Asked after the blur. */
  holdEscape?: () => Promise<boolean>;
  /** The mode NVDA announced in speech since the check began, or `null` when it said none. Presses nothing. */
  spokenMode?: () => Promise<"browse" | "focus" | null>;
};

export type BrowseModeCheck = {
  before: FocusVerdict; focusWas: FocusDescriptor; blurred: boolean; escaped: boolean;
  nvdaSaid: Array<"browse" | "focus">; focusAfter: FocusVerdict; established: boolean;
  decidedBy: "focus" | "focus+speech";
  /** Why `established` is false although nothing types: only ever set under `requireKeyboard` (A11-882). */
  why?: string;
};

/** A11-882: the keyboard is in the browser's own controls, or another window: a key sent now does not reach the page. */
export const NO_KEYBOARD = "the document did not hold the keyboard, so no key would reach it";

/**
 * Get focus out of any editable field and PROVE it: established when focus afterwards reads `clear` and NVDA has not
 * said "focus mode", and, under `requireKeyboard`, the document does not say it lacks the keyboard (A11-882). Never throws: any failure is `established: false`, which the caller turns into a refused sweep.
 */
export async function ensureBrowseMode(
  io: BrowseModeIo, mark?: (check: BrowseModeCheck) => void, { requireKeyboard = false }: { requireKeyboard?: boolean } = {},
): Promise<BrowseModeCheck> {
  const check: BrowseModeCheck = {
    before: "unknown", focusWas: null, blurred: false, escaped: false, nvdaSaid: [], focusAfter: "unknown", established: false,
    decidedBy: "focus",
  };
  try {
    check.focusWas = await io.readFocus().catch(() => null);
    check.before = focusTypesIntoPage(check.focusWas);
    // `unknown` blurs too: the blur is what takes focus back to the top document.
    if (check.before !== "clear") {
      await io.blur(); check.blurred = true;
      if (!(await io.holdEscape?.())) { await io.escape(); check.escaped = true; }
    }
    const focusNow = await io.readFocus().catch(() => null);
    check.focusAfter = focusTypesIntoPage(focusNow);
    const said = io.spokenMode ? await io.spokenMode().catch(() => null) : null;
    if (said) { check.nvdaSaid.push(said); check.decidedBy = "focus+speech"; }
    if (requireKeyboard && focusNow?.hasFocus === false) check.why = NO_KEYBOARD;
    check.established = check.focusAfter === "clear" && said !== "focus" && !check.why;
  } catch (error) {
    void error; // not established; the mark says so
  }
  mark?.(check);
  return check;
}

// ---- the input watch --------------------------------------------------------------------------------------

/** The CDP binding the page-side watch reports through. A binding outlives navigation, which a page-side log does not. */
export const INPUT_WATCH_BINDING = "__a11ignInput";

/**
 * The page-side listener. Records only TRUSTED `input` events that INSERT into a text-entry target, which is exactly
 * "a key we sent reached a field": the page's own scripts dispatch untrusted ones, Escape clearing a search field is a
 * `deleteContent*` and a click on a checkbox is not a text target. Each entry is reported through the binding at once, so
 * a later navigation cannot drop it. `recursive` also watches the same-origin frames that already exist (the new-document
 * script covers every frame that loads later, itself).
 */
export const inputWatchSource = (recursive: boolean) => `(() => {
  const textTypes = ${JSON.stringify([...TEXT_ENTRY_TYPES])};
  let framesNotWatched = 0;
  const typesText = (t) => {
    if (!t || !t.tagName) return false;
    const tag = t.tagName.toLowerCase();
    if (tag === "textarea" || tag === "select" || t.isContentEditable) return true;
    return tag === "input" && textTypes.indexOf((t.getAttribute("type") || "").toLowerCase()) >= 0;
  };
  const describe = (e, path) => {
    const t = e.target;
    const label = t && t.getAttribute ? (t.getAttribute("aria-label") || t.getAttribute("name") || t.id || "") : "";
    return {
      field: (t && t.tagName ? t.tagName.toLowerCase() : "?") + (t && t.type ? "[" + t.type + "]" : "") + (label ? " " + String(label).slice(0, 40) : ""),
      frame: path, event: e.type, inputType: e.inputType || null,
      data: e.data == null ? null : String(e.data).slice(0, 16),
    };
  };
  const watch = (win, path) => {
    try {
      if (win.__a11ignInputWatched) return;
      win.__a11ignInputWatched = true;
      win.addEventListener("input", (e) => {
        if (!(e.isTrusted && typesText(e.target) && String(e.inputType || "").indexOf("insert") === 0)) return;
        const report = window.${INPUT_WATCH_BINDING} || win.${INPUT_WATCH_BINDING};
        if (typeof report === "function") report(JSON.stringify(describe(e, path)));
      }, true);
      if (!${recursive}) return;
      Array.prototype.forEach.call(win.document.querySelectorAll("iframe,frame"), (f, i) => {
        let inner = null;
        try { inner = f.contentWindow && f.contentWindow.document ? f.contentWindow : null; } catch (e) { inner = null; }
        if (inner) watch(inner, path ? path + "/" + i : String(i)); else framesNotWatched += 1;
      });
    } catch (e) { framesNotWatched += 1; }
  };
  watch(window, "");
  return { installed: true, framesNotWatched };
})()`;

/** The two things the watch needs of a CDP connection. */
export type CdpLike = {
  send: (method: string, params: Record<string, unknown>) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP replies are untyped JSON
  onEvent: (handler: (method: string, params: any) => void) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
};

export type InputWatch = {
  /** Everything typed so far, across navigations, each stamped with the typing window open when it arrived. */
  entries: () => InputEntry[];
  /** Open (a label) or close (null) a window in which typing is on purpose. */
  setWindow: (label: string | null) => void;
  framesNotWatched: number;
};

/**
 * Watch the page for typed input for the rest of this connection, across navigations: a binding reports each entry
 * to us, and a new-document script puts the listener on every document that loads later (A11-702 review).
 * The typing window is OURS (a variable here), not the page's, so a navigation cannot reset it.
 */
export async function startInputWatch(cdp: CdpLike): Promise<InputWatch> {
  const log: InputEntry[] = [];
  let window: string | null = null;
  cdp.onEvent((method, params) => {
    if (method !== "Runtime.bindingCalled" || params?.name !== INPUT_WATCH_BINDING) return;
    try { log.push({ ...JSON.parse(String(params.payload)), window }); } catch (error) { void error; }
  });
  await cdp.send("Runtime.enable", {}); // bindingCalled is delivered only while the Runtime domain is enabled
  await cdp.send("Runtime.addBinding", { name: INPUT_WATCH_BINDING });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: inputWatchSource(false) });
  const now = await cdp.send("Runtime.evaluate", { expression: inputWatchSource(true), returnByValue: true });
  const installed = now?.result?.value;
  if (!installed?.installed) throw new Error("the input watch did not install on the current document");
  return { entries: () => log, setWindow: (label) => { window = label; }, framesNotWatched: installed.framesNotWatched ?? 0 };
}

export type InputEntry = { field: string; frame: string; event: string; inputType: string | null; data: string | null; window: string | null };

/** The entries typed OUTSIDE a window the worker opened on purpose. */
export function unexpectedInput(log: readonly InputEntry[]): InputEntry[] {
  return log.filter((entry) => !entry.window);
}

/** The fault message for a capture whose page was typed into. */
export function pageTypedIntoMessage(entries: readonly InputEntry[]): string {
  const first = entries[0];
  return `the capture typed ${JSON.stringify(first.data ?? first.inputType ?? "")} into ${first.field}`
    + `${entries.length > 1 ? ` (and ${entries.length - 1} more)` : ""}: a capture never types into the page`;
}
