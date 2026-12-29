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
//
// The same page-side script holds the KEY LISTENER (A11-915). While the worker has it armed (a sweep), a trusted
// printable key that reaches the page is cancelled before the page sees it, and reported: a page can focus a field
// after `focusTypesIntoPage` read focus, and no read made before a key closes that gap.

const TEXT_ENTRY_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);

/** What the page says about the deep active element (see `FOCUS_DESCRIPTOR_EXPRESSION`). `null` = the page did not answer. */
export type FocusDescriptor = {
  hasFocus: boolean; crossOrigin: boolean;
  tag: string | null; type: string | null; role: string | null; editable: boolean;
  /** WHICH element it is, and where (A11-981): the same while one element of one document stays put; `null` for none. */
  identity?: string | null;
  /** The document's active element is a frame (A11-1112), whether or not the page can see into it. */
  inFrame?: boolean;
  /** WHICH element it is, wherever it now stands (A11-1080): `null` for none. */
  element?: string | null;
  /** How many `focusin` events the document has had since its first read. */
  focusEvents?: number | null;
  /** Wall-clock time of the last of them, on the page's clock; `null` when there was none. */
  focusedAt?: number | null;
} | null;

/** The page put the focus somewhere else; `focusedAt` is when, or `null` when the page's events did not say. */
export type FocusMove = { focusedAt: number | null };

/**
 * DID THE PAGE MOVE THE FOCUS BETWEEN TWO READS (A11-1080)? In browse mode NVDA moves its cursor to any element that takes
 * the focus (`browseMode.py`, `event_gainFocus`), so a move to a button loses a sweep's place as one to a field does. The
 * count catches an element focused and left again between two reads; the element catches focus inside a same-origin frame,
 * whose events the top window does not get. A read that failed says nothing and leaves the one before as it was.
 */
export function focusMoveWatch() {
  let last: { element: string | null, events: number } | null = null;
  let moved: FocusMove | null = null;
  return {
    see(read: FocusDescriptor): void {
      if (!read) return;
      const next = { element: read.element ?? null, events: read.focusEvents ?? 0 };
      if (last && (next.events > last.events || (next.element !== null && next.element !== last.element))) {
        moved = { focusedAt: read.focusedAt ?? null };
      }
      last = next;
    },
    /** The move seen since the last `take`, which forgets it. */
    take(): FocusMove | null {
      const was = moved;
      moved = null;
      return was;
    },
    peek: (): FocusMove | null => moved,
  };
}

export type FocusVerdict = "types" | "clear" | "unknown";

/**
 * The deep active element, through open shadow roots and same-origin frames, as plain data. Its `identity` comes from a
 * `WeakMap` on the top window, so nothing is written on the page's elements, and carries the document's `timeOrigin`,
 * so a count that starts again after a load matches no earlier one. It carries the element's place too (its index among
 * its siblings, and each ancestor's): a page that moves its field elsewhere has moved where NVDA's cursor goes. `element`
 * is the same number without the place, and `focusEvents`/`focusedAt` come from one listener added on the first read of a
 * document (A11-1080).
 */
export const FOCUS_DESCRIPTOR_EXPRESSION = `(() => {
  let el = document.activeElement;
  let crossOrigin = false;
  let inFrame = false;
  for (let guard = 0; el && guard < 50; guard += 1) {
    if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      inFrame = true;
      const inner = el.contentDocument;
      if (!inner) { crossOrigin = true; break; }
      if (!inner.activeElement || inner.activeElement === inner.body) { el = null; break; }
      el = inner.activeElement; continue;
    }
    break;
  }
  const tag = el && el.tagName ? el.tagName.toLowerCase() : null;
  let identity = null;
  let element = null;
  let focusEvents = null;
  let focusedAt = null;
  try {
    let seen = window.__a11ignFocusSeen;
    if (!seen) {
      seen = window.__a11ignFocusSeen = { count: 0, at: null };
      window.addEventListener("focusin", (e) => { seen.count += 1; seen.at = performance.timeOrigin + e.timeStamp; }, true);
    }
    focusEvents = seen.count;
    focusedAt = seen.at;
  } catch (e) { focusEvents = null; }
  try {
    if (el && !crossOrigin && tag !== "body") {
      const known = window.__a11ignFocusIds || (window.__a11ignFocusIds = { of: new WeakMap(), count: 0 });
      if (!known.of.has(el)) known.of.set(el, ++known.count);
      let place = "";
      for (let node = el; node; node = node.parentElement || node.getRootNode().host || node.ownerDocument.defaultView.frameElement) {
        let index = 0;
        for (let before = node.previousElementSibling; before; before = before.previousElementSibling) index += 1;
        place = "/" + index + place;
      }
      element = performance.timeOrigin + ":" + known.of.get(el);
      identity = element + place;
    }
  } catch (e) { identity = null; }
  return {
    hasFocus: document.hasFocus(), crossOrigin, inFrame, tag,
    type: el && el.getAttribute ? (el.getAttribute("type") || "").toLowerCase() : null,
    role: el && el.getAttribute ? (el.getAttribute("role") || "").toLowerCase() : null,
    editable: Boolean(el && el.isContentEditable),
    identity,
    element,
    focusEvents,
    focusedAt,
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

const NATIVE_FIELD_TAGS = new Set(["input", "textarea", "select"]);

/**
 * WHICH field a key sent now would be typed into (A11-981); `null` when it would reach none, or the page did not say. Only
 * a native or editable field has one, whatever its role: the read cannot see into a closed shadow root, whose host stands
 * for all in it.
 */
export function typingFieldIdentity(d: FocusDescriptor): string | null {
  if (!d || focusTypesIntoPage(d) !== "types") return null;
  return d.editable || NATIVE_FIELD_TAGS.has(d.tag ?? "") ? d.identity ?? null : null;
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

export type BrowseModeOptions = { requireKeyboard?: boolean; leaveFocusMode?: boolean };

/** Take focus off the field, then Escape out of focus mode unless the Escape is held. */
async function blurAndEscape(io: BrowseModeIo, check: BrowseModeCheck): Promise<void> {
  await io.blur(); check.blurred = true;
  if (!(await io.holdEscape?.())) { await io.escape(); check.escaped = true; }
}

/**
 * Get focus out of any editable field and PROVE it: established when focus afterwards reads `clear` and NVDA has not
 * said "focus mode", and, under `requireKeyboard`, the document does not say it lacks the keyboard (A11-882). Under
 * `leaveFocusMode` it blurs and sends Escape whatever the first read says: a key that reached the page proved focus mode
 * (A11-915). Never throws: any failure is `established: false`, which the caller turns into a refused sweep.
 */
export async function ensureBrowseMode(
  io: BrowseModeIo, mark?: (check: BrowseModeCheck) => void,
  { requireKeyboard = false, leaveFocusMode = false }: BrowseModeOptions = {},
): Promise<BrowseModeCheck> {
  const check: BrowseModeCheck = {
    before: "unknown", focusWas: null, blurred: false, escaped: false, nvdaSaid: [], focusAfter: "unknown", established: false,
    decidedBy: "focus",
  };
  try {
    check.focusWas = await io.readFocus().catch(() => null);
    check.before = focusTypesIntoPage(check.focusWas);
    // `unknown` blurs too: the blur is what takes focus back to the top document.
    if (leaveFocusMode || check.before !== "clear") await blurAndEscape(io, check);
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

/** The flag on the TOP window that arms the key listener. A document that has just loaded does not have it: off. */
export const KEY_CANCEL_FLAG = "__a11ignCancelKeys";

/**
 * The page-side listener. Records only TRUSTED `input` events that INSERT into a text-entry target, which is exactly
 * "a key we sent reached a field": the page's own scripts dispatch untrusted ones, Escape clearing a search field is a
 * `deleteContent*` and a click on a checkbox is not a text target. Each entry is reported through the binding at once, so
 * a later navigation cannot drop it. `recursive` also watches the same-origin frames that already exist (the new-document
 * script covers every frame that loads later, itself).
 *
 * The `keydown` listener (A11-915) cancels a trusted one-character key with no modifier but Shift while the top window's
 * flag is set: in browse mode NVDA keeps such a key, so one the page receives would be typed. A frame that cannot read
 * `top` leaves keys alone.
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
  const armed = (win) => { try { return win.top.${KEY_CANCEL_FLAG} === true; } catch (e) { return false; } };
  const send = (win, payload) => {
    const report = window.${INPUT_WATCH_BINDING} || win.${INPUT_WATCH_BINDING};
    if (typeof report === "function") report(JSON.stringify(payload));
  };
  const watch = (win, path) => {
    try {
      if (win.__a11ignInputWatched) return;
      win.__a11ignInputWatched = true;
      win.addEventListener("input", (e) => {
        if (!(e.isTrusted && typesText(e.target) && String(e.inputType || "").indexOf("insert") === 0)) return;
        send(win, describe(e, path));
      }, true);
      win.addEventListener("keydown", (e) => {
        if (!(e.isTrusted && armed(win) && String(e.key).length === 1) || e.ctrlKey || e.altKey || e.metaKey) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        send(win, { cancelled: true, key: e.key, frame: path });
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
  /** True once the connection the subscriptions were made on has gone. */
  dropped?: () => boolean;
};

export type InputWatch = {
  /** Everything typed so far, across navigations, each stamped with the typing window open when it arrived. */
  entries: () => InputEntry[];
  /** Open (a label) or close (null) a window in which typing is on purpose. */
  setWindow: (label: string | null) => void;
  /** Arm or disarm the page's key listener (A11-915). Throws when the page did not take it. */
  setKeyCancel: (on: boolean) => Promise<void>;
  /** The keys the listener cancelled, apart from `entries()`: a cancelled key was not typed. */
  cancelledKeys: () => CancelledKey[];
  /** One round trip to the page, so a cancellation it has already made has been reported. */
  flush: () => Promise<void>;
  framesNotWatched: number;
};

/**
 * Watch the page for typed input for the rest of this connection, across navigations: a binding reports each entry
 * to us, and a new-document script puts the listener on every document that loads later (A11-702 review).
 * The typing window is OURS (a variable here), not the page's, so a navigation cannot reset it.
 */
export async function startInputWatch(cdp: CdpLike): Promise<InputWatch> {
  const log: InputEntry[] = [];
  const cancelled: CancelledKey[] = [];
  let window: string | null = null;
  cdp.onEvent((method, params) => {
    if (method !== "Runtime.bindingCalled" || params?.name !== INPUT_WATCH_BINDING) return;
    try {
      const report = JSON.parse(String(params.payload));
      if (report.cancelled) cancelled.push({ key: report.key, frame: report.frame });
      else log.push({ ...report, window });
    } catch (error) { void error; }
  });
  await cdp.send("Runtime.enable", {}); // bindingCalled is delivered only while the Runtime domain is enabled
  await cdp.send("Runtime.addBinding", { name: INPUT_WATCH_BINDING });
  // Without `Page.enable` Chromium takes the script and never runs it: no later document was watched (A11-915).
  await cdp.send("Page.enable", {});
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: inputWatchSource(false) });
  const now = await cdp.send("Runtime.evaluate", { expression: inputWatchSource(true), returnByValue: true });
  const installed = now?.result?.value;
  if (!installed?.installed) throw new Error("the input watch did not install on the current document");
  return {
    entries: () => log, setWindow: (label) => { window = label; }, framesNotWatched: installed.framesNotWatched ?? 0,
    setKeyCancel: (on) => setKeyCancelFlag(cdp, on),
    cancelledKeys: () => cancelled,
    flush: async () => { await cdp.send("Runtime.evaluate", { expression: "0" }); },
  };
}

/**
 * Armed only where a cancelled key can be reported: without the binding, or on a connection that no longer hears it
 * (the page keeps the function), it would be lost in silence.
 */
async function setKeyCancelFlag(cdp: CdpLike, on: boolean): Promise<void> {
  const expression = `(window.${KEY_CANCEL_FLAG} = ${on}, typeof window.${INPUT_WATCH_BINDING} === "function")`;
  if (on && cdp.dropped?.()) throw new Error("the key listener was not armed: its reports have no connection");
  const reply = await cdp.send("Runtime.evaluate", { expression, returnByValue: true });
  const reports = reply?.result?.value;
  const taken = on ? reports === true : reports !== undefined && !reply.exceptionDetails;
  if (!taken) throw new Error(`the key listener was not ${on ? "armed" : "disarmed"}`);
}

export type CancelledKey = { key: string; frame: string };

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
