/**
 * A11-1250: the one `aria-modal` element of `banner-hidden-drawer.html`, as the real `dialogAtStart` rule reads it: closed, and
 * hidden by `visibility` alone, which `checkVisibility()` does not look at unasked.
 */
import vm from "node:vm";

import { DIALOG_AT_START_EXPRESSION, readDialogAtStart } from "../../dialog-at-start.ts";

export function readHiddenDrawer() {
  const drawer = {
    tagName: "DIV", closest: () => null, getAttribute: (name: string) => (name === "aria-label" ? "Storage Preferences" : null),
    checkVisibility: (options?: CheckVisibilityOptions) => !options?.visibilityProperty,
  };
  const document = { querySelectorAll: (selector: string) => (selector.startsWith("dialog") ? [] : [drawer]) };
  return readDialogAtStart(vm.runInNewContext(DIALOG_AT_START_EXPRESSION, { document }));
}
