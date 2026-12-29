/**
 * NVDA'S BROWSE/FOCUS MODE, AS ONE MODEL FOR THE TESTS' FAKES (A11-852).
 *
 * Read from NVDA's source at `release-2026.1.1` and `release-2026.3.2`, the same at both:
 *   `globalCommands.py`, `script_toggleVirtualBufferPassThrough` (NVDA+Space): flips `passThrough` and sets
 *     `disableAutoPassThrough` to the new value, so focus mode turned on by hand switches automatic switching off.
 *   `browseMode.py`, `script_disablePassThrough` (Escape): `if not self.passThrough or self.disableAutoPassThrough:
 *     return gesture.send()`, so Escape leaves focus mode only when NVDA turned it on by itself.
 *   `browseMode.py`, `shouldPassThrough`: `OutputReason.QUICKNAV` returns False, so landing by quick navigation
 *     never turns focus mode on. A focus event on an editable does, unless automatic switching is off.
 *
 * THE FOCUS OBJECT CAN HAVE NO BUFFER (A11-1112), read at `release-2026.3.2`: `api.setFocusObject` sets its
 * `treeInterceptor` once, from what it finds then, and only the next focus event looks again. Without one, Escape goes
 * to the page, NVDA has no script for NVDA+F5 (the browser reloads), and NVDA+Space makes NVDA find one
 * (`globalCommands.py`): the page's own buffer, or a second one for the frame's document alone.
 *
 * THE MODE SOUNDS (A11-1117), `browseMode.py`, `reportPassThrough`: a change plays `focusMode.wav` or `browseMode.wav`, and
 * says nothing when the new mode is the one reported last, which a new document does not reset. A buffer that NVDA+Space
 * makes is reported whatever was last.
 */
export function createNvdaModeModel() {
  const heard: ("browse" | "focus")[] = [];
  let reportedLast = false;
  const report = (onlyIfChanged = true) => {
    if (!onlyIfChanged || passThrough !== reportedLast) heard.push(passThrough ? "focus" : "browse");
    reportedLast = passThrough;
  };
  let passThrough = false;
  let disableAutoPassThrough = false;
  let buffer: "page" | "frame" | null = "page";
  return {
    /** Every mode sound played, oldest first. */
    heard,
    /** The buffer of the focus object; `null` for none. */
    buffer: () => buffer,
    /** A new focus event, which looks the buffer up again. */
    focusMoved(found: "page" | "frame" | null): void { buffer = found; },
    /** What NVDA answers when asked its mode; `null` with no buffer. */
    mode: (): "browse" | "focus" | null => (buffer === null ? null : passThrough ? "focus" : "browse"),
    /** NVDA+F5: NVDA's own script, or the browser's reload. */
    refreshKey: (): "nvda" | "browser" => (buffer === null ? "browser" : "nvda"),
    inFocusMode: () => passThrough,
    reset(): void { passThrough = false; disableAutoPassThrough = false; buffer = "page"; reportedLast = false; heard.length = 0; },
    /** A new document in the same NVDA: browse mode, with what was reported last left as it was. */
    newDocument(): void { passThrough = false; disableAutoPassThrough = false; },
    /** NVDA+Space. With no buffer it only finds one: `found`, as NVDA picks it from the focus and its ancestors. */
    toggle(found: "page" | "frame" = "page"): void {
      if (buffer === null) {
        buffer = found;
        passThrough = false;
        disableAutoPassThrough = false;
        report(false);
        return;
      }
      passThrough = !passThrough;
      disableAutoPassThrough = passThrough;
      report();
    },
    /** Escape: taken by NVDA as its own exit, or sent on to the page with the mode unchanged. */
    escape(): "taken" | "reached-page" {
      if (buffer === null || !passThrough || disableAutoPassThrough) return "reached-page";
      passThrough = false;
      report();
      return "taken";
    },
    /** The page moved focus to an editable. */
    focusEditable(): void {
      if (disableAutoPassThrough) return;
      passThrough = true;
      report();
    },
    /** A quick-navigation key: it moves in browse mode, and is typed into the page in focus mode. */
    quickNav(): "moved" | "typed" { return passThrough ? "typed" : "moved"; },
  };
}
