/**
 * The worker's own screen-reader interface (A11-814, the seam in front of guidepup).
 *
 * The operations are exactly the ones the worker calls, under the names its call sites already use. A backend is one
 * object of this shape: `guidepup-session.ts`, or OUR NVDA in `own-nvda/session.ts`. The phrase log is evidence, one
 * phrase per action as guidepup logs it, and the worker compares its length, so an empty phrase (a silent step) stays
 * in it. The guidepup adapter makes one guidepup call for one call here, and never reads, filters or tidies on the
 * caller's behalf.
 */

/** An NVDA command object, opaque here: the worker passes `keyboardCommands.<name>` through untouched. */
export type Command = object;

/** A backend's per-call options, passed through untouched. */
export type Options = Record<string, unknown>;

export interface ScreenReaderSession {
  readonly keyboardCommands: Record<string, Command>;
  start(options?: Options): Promise<void>;
  stop(options?: Options): Promise<void>;
  press(key: string, options?: Options): Promise<unknown>;
  perform(command: Command, options?: Options): Promise<unknown>;
  type(text: string, options?: Options): Promise<unknown>;
  /** Activate the item under the cursor. */
  act(options?: Options): Promise<unknown>;
  /** Move to the next item. */
  next(options?: Options): Promise<unknown>;
  /** The text of the item under the cursor. */
  itemText(): Promise<string>;
  /** The newest phrase. */
  lastSpokenPhrase(): Promise<string>;
  /** Every phrase said since the log was cleared, empty phrases included. */
  spokenPhraseLog(): Promise<string[]>;
  clearSpokenPhraseLog(): Promise<void>;
  clearItemTextLog(): Promise<void>;
  /** The settings the screen reader was started with, or `null` where the backend cannot say. */
  getSettings(): unknown;
}
