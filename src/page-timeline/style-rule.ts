/**
 * The page timeline's style rule (A11-1138): it makes Chromium trace a change that draws nothing, such as `aria-pressed`
 * flipped on an element no style depends on.
 */
import type { Devtools } from "./devtools.ts";

/**
 * The attributes a screen reader reads that may draw nothing. A style rule that names them, in a sheet only DevTools can
 * see, makes Chromium put a change of one in the trace, with its node and the script's line. Its selector can never match
 * (`:not(*)`) and it declares nothing, so no computed style changes.
 */
const READ_ATTRIBUTES = ["role", "title", "alt", "hidden", "disabled", "checked", "selected", "open", "inert", "readonly", "required",
  "tabindex", "placeholder", "value",
  ...["activedescendant", "atomic", "autocomplete", "braillelabel", "brailleroledescription", "busy", "checked", "colcount", "colindex",
    "colindextext", "colspan", "controls", "current", "describedby", "description", "details", "disabled", "errormessage", "expanded",
    "flowto", "haspopup", "hidden", "invalid", "keyshortcuts", "label", "labelledby", "level", "live", "modal", "multiline",
    "multiselectable", "orientation", "owns", "placeholder", "posinset", "pressed", "readonly", "relevant", "required",
    "roledescription", "rowcount", "rowindex", "rowindextext", "rowspan", "selected", "setsize", "sort", "valuemax", "valuemin",
    "valuenow", "valuetext"].map((name) => `aria-${name}`)];
const STYLE_RULE = `${[...READ_ATTRIBUTES.map((name) => `[${name}]`), ":checked", ":disabled", ":indeterminate"]
  .map((selector) => `${selector}:not(*)`).join(",")}{}`;

/** Our style rule in every frame's document that does not have it yet. */
export async function addStyleRules(session: Devtools, frames: Map<string, boolean>) {
  for (const [frameId, styled] of frames) {
    if (styled) continue;
    frames.set(frameId, true);
    try {
      const { styleSheetId } = await session.send("CSS.createStyleSheet", { frameId, force: true });
      await session.send("CSS.setStyleSheetText", { styleSheetId, text: STYLE_RULE });
    } catch {
      frames.set(frameId, false); // no document yet: the next phase tries again
    }
  }
}
