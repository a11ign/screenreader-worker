/**
 * The worker's commands and keys under NVDA's own names, for the add-on's `key` message (A11-814, step 6).
 *
 * `keys.test.ts` holds each command to the key guidepup presses for it, so the two backends press the same thing.
 */

/** A command object of this backend: the key NVDA is asked to press. */
export interface OwnCommand {
  key: string;
}

const COMMAND_KEYS: Record<string, string> = {
  browseModeElementsList: "NVDA+f7",
  exitFocusMode: "escape",
  moveToContainingBrowseModeDocument: "NVDA+control+space",
  moveToNextColumn: "control+alt+rightArrow",
  moveToNextEditField: "e",
  moveToNextFormField: "f",
  moveToNextFrame: "m",
  moveToNextGraphic: "g",
  moveToNextHeading: "h",
  moveToNextLandmark: "d",
  moveToNextLineInReview: "numpad9",
  moveToNextLink: "k",
  moveToNextList: "l",
  moveToNextObject: "NVDA+numpad6",
  moveToNextRadioButton: "r",
  moveToNextRow: "control+alt+downArrow",
  moveToNextTable: "t",
  moveToPreviousFormField: "shift+f",
  moveToPreviousFrame: "shift+m",
  moveToPreviousGraphic: "shift+g",
  moveToPreviousHeading: "shift+h",
  moveToPreviousLandmark: "shift+d",
  moveToPreviousLink: "shift+k",
  moveToPreviousList: "shift+l",
  moveToPreviousTable: "shift+t",
  readLine: "NVDA+upArrow",
  refreshBrowseDocument: "NVDA+f5",
  reportCurrentFocus: "NVDA+tab",
  reportTitle: "NVDA+t",
  toggleBetweenBrowseAndFocusMode: "NVDA+space",
};

export const OWN_KEYBOARD_COMMANDS: Record<string, OwnCommand> = Object.fromEntries(
  Object.entries(COMMAND_KEYS).map(([name, key]) => [name, { key }]));

/** A key as the worker writes it (`ArrowDown` or `Down`, `Control+Home`, `Shift+Tab`) under NVDA's name for it. */
export function nvdaKey(key: string): string {
  return key.split("+").map((part) => (part.length === 1 ? part
    : part.toLowerCase().replace(/^arrow(.+)$/, "$1arrow").replace(/^(up|down|left|right)$/, "$1arrow"))).join("+");
}

/** One typed character as a key: `+` separates the parts of a key name, so NVDA calls that character `plus`. */
export function characterKey(character: string): string {
  return character === "+" ? "plus" : character;
}
