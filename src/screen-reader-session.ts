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

/** NVDA's two modes on a web page: browse mode reads the document, focus mode gives the keys to the focused field. */
export type ReadingMode = "browse" | "focus";

/** What a backend that can be asked which mode it is in offers (A11-903). */
export interface ReadingModeControl {
  /**
   * The mode once the screen reader has caught up: nothing more heard from it, and the document not loading. `null`
   * where its focus has no document with these modes. `pageExpected` says the page holds the keyboard or was just
   * brought to the front, so such a document is waited for. Throws, with the reason, when that wait fails.
   */
  current(expected?: { pageExpected?: boolean }): Promise<ReadingMode | null>;
  /** Toggle from focus mode to browse mode, by a key the page never sees, and go to the top. Only `current` says it worked. */
  leaveFocusMode(): Promise<void>;
}

import type { BufferQuietBounds, BufferQuietWait } from "./buffer-quiet.ts";
import type { DocumentFocusControl } from "./document-focus.ts";
import type { RouteDocumentControl } from "./route-document.ts";

/** What NVDA has queued since a key, for the two-signal wait after a press (A11-1049). Only our NVDA can say. */
export interface PressSpeech {
  /** Where the record stands, to be read before `act()`. */
  mark(): Promise<number>;
  /** Every utterance since that `act()`'s key, late ones too, and when the key was sent (epoch ms). */
  since(mark: number): Promise<{ phrases: string[]; keySentAtMs: number | null }>;
  /** Speech and buffer changes received, ever. */
  revision(): Promise<{ speech: number; bufferChanges: number }>;
  /** A marker at the end of NVDA's event queue, answered when NVDA reaches it; `false` when it was not in time. */
  marker(): Promise<boolean>;
  /** Read what arrives for this long. */
  listen(ms: number): Promise<void>;
  /** Why silence cannot be recorded yet (A11-1133): a marker not answered, a queue not empty, a document loading. `null` once settled. */
  unsettled(): Promise<string | null>;
}

export interface ScreenReaderSession {
  readonly keyboardCommands: Record<string, Command>;
  /** Absent where the backend cannot say, as guidepup cannot: nothing is asked of it. */
  readonly readingMode?: ReadingModeControl;
  /**
   * Wait until the page's buffer is quiet (A11-969), for the caller's quiet time and limit or else the read-through's.
   * Absent where the backend cannot say, as guidepup cannot.
   */
  readonly quietBuffer?: (bounds?: BufferQuietBounds) => Promise<BufferQuietWait>;
  /** Say whether it is in a document, and get back into one (A11-973). Absent where the backend cannot say, as guidepup cannot. */
  readonly documentFocus?: DocumentFocusControl;
  /** What NVDA has queued since a key (A11-1049). Absent where the backend cannot say, as guidepup cannot. */
  readonly pressSpeech?: PressSpeech;
  /** Wait for the document a key replaced the page with (A11-973). Absent where the backend cannot say, as guidepup cannot. */
  readonly routeDocument?: RouteDocumentControl;
  /** The action its queue is on (A11-1117). Absent where the backend has no queue to be held, as ours has not. */
  readonly queueHolder?: () => import("./guidepup-session.ts").QueueHolder | null;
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
