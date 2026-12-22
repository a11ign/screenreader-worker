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
 */
export function createNvdaModeModel() {
  let passThrough = false;
  let disableAutoPassThrough = false;
  return {
    inFocusMode: () => passThrough,
    reset(): void { passThrough = false; disableAutoPassThrough = false; },
    /** NVDA+Space. */
    toggle(): void { passThrough = !passThrough; disableAutoPassThrough = passThrough; },
    /** Escape: taken by NVDA as its own exit, or sent on to the page with the mode unchanged. */
    escape(): "taken" | "reached-page" {
      if (!passThrough || disableAutoPassThrough) return "reached-page";
      passThrough = false;
      return "taken";
    },
    /** The page moved focus to an editable. */
    focusEditable(): void { if (!disableAutoPassThrough) passThrough = true; },
    /** A quick-navigation key: it moves in browse mode, and is typed into the page in focus mode. */
    quickNav(): "moved" | "typed" { return passThrough ? "typed" : "moved"; },
  };
}
