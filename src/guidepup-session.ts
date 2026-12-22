/**
 * guidepup behind `ScreenReaderSession` (A11-814).
 *
 * Imports nothing from guidepup, whose import throws where no screen reader exists: `capture-setup.ts` loads it on
 * first use and hands its `nvda` object in here.
 */
import type { ScreenReaderSession } from "./screen-reader-session.ts";

/** guidepup's `nvda` object. A release older than 0.30.0 has no `getSettings`. */
export type GuidepupNvda = Omit<ScreenReaderSession, "getSettings"> & { getSettings?: () => unknown };

/**
 * Each call is one guidepup call with the arguments as given: forwarded as a list, so a call made with no options
 * reaches guidepup with none rather than with an explicit `undefined`.
 */
export function guidepupSession(nvda: GuidepupNvda): ScreenReaderSession {
  return {
    get keyboardCommands() {
      return nvda.keyboardCommands;
    },
    start: (...args) => nvda.start(...args),
    stop: (...args) => nvda.stop(...args),
    press: (...args) => nvda.press(...args),
    perform: (...args) => nvda.perform(...args),
    type: (...args) => nvda.type(...args),
    act: (...args) => nvda.act(...args),
    next: (...args) => nvda.next(...args),
    itemText: () => nvda.itemText(),
    lastSpokenPhrase: () => nvda.lastSpokenPhrase(),
    spokenPhraseLog: () => nvda.spokenPhraseLog(),
    clearSpokenPhraseLog: () => nvda.clearSpokenPhraseLog(),
    clearItemTextLog: () => nvda.clearItemTextLog(),
    getSettings: () => (typeof nvda.getSettings === "function" ? nvda.getSettings() : null),
  };
}
