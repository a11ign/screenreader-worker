/**
 * The screen-reader session of a held capture (A11-985): each call that can send the page a key first waits for a move
 * under way, then is made, then makes the move its input is owed. So NVDA has spoken a stop as it was at the press
 * before the page moves on. One place for both backends.
 *
 * A paced capture of our NVDA (A11-1126, `own-nvda/pace.ts`) holds the same calls first, until the pace allows them.
 */

import { NAV_TIMEOUT_MS } from "./capture-pure.ts";
import { heldMoves, LONGEST_INPUT_MOVE_MS, type PageMoves } from "./held-timers.ts";
import { runningPace, type Pace } from "./own-nvda/pace.ts";
import type { ReadingModeControl, ScreenReaderSession } from "./screen-reader-session.ts";

const MOVING_CALLS: readonly PropertyKey[] = ["press", "perform", "type", "act", "next"];

type Call = (...args: unknown[]) => Promise<unknown>;

/**
 * The least a held page's key call is given by `withTimeout`, whatever bound its caller names: the call waits for a move
 * under way, then makes its own (A11-1104). It rides on the call's promise, so no caller has to ask.
 */
export const HELD_KEY_CALL_BOUND_MS = NAV_TIMEOUT_MS + 2 * LONGEST_INPUT_MOVE_MS;
export type HeldCall<T = unknown> = Promise<T> & { heldBoundMs?: number };

/** What a typed character's move can add to the call that types it, in real time. */
const TYPED_CHARACTER_MS = 500;

/**
 * `nav.type`'s bound: a held page is moved once for each character before the call returns, which a long text would
 * otherwise not survive. `boundMs` itself when nothing is held.
 */
export function typeBoundMs(text: string, boundMs: number, moves: () => PageMoves | null = heldMoves): number {
  return moves() ? boundMs + text.length * TYPED_CHARACTER_MS : boundMs;
}

/**
 * The bound of a key that activates: `nav.act`, and a configured fill's Enter and Space. On a held page the call also
 * waits for a move under way, then makes the move its key is owed (A11-1038), so it gets the two at their longest.
 * `boundMs` itself when nothing is held.
 */
export function actBoundMs(boundMs: number, moves: () => PageMoves | null = heldMoves): number {
  return moves() ? boundMs + 2 * LONGEST_INPUT_MOVE_MS : boundMs;
}

/** What a paced call's bound adds to its hold: above every bound a caller gives a key. */
const PACED_KEY_CALL_SPARE_MS = 10_000;

/** `session` itself when nothing is held or paced. `moves` is asked on every call: a hold can close under a kept session. */
export function withPageClock(session: ScreenReaderSession, moves: () => PageMoves | null,
  pace: () => Pace | null = runningPace): ScreenReaderSession {
  if (!moves() && !pace()) return session;
  const paid = (call: Call): Call => async (...args) => {
    await moves()?.settle();
    try { return await call(...args); } finally { await moves()?.pay(); }
  };
  // The pace's hold comes first, so the session's own questions about the page (A11-1091) see it as it is at the key.
  const paced = (call: Call, running: Pace, holdMs: number): Call => async (...args) => {
    if (holdMs > 0) await running.sleep(holdMs);
    return call(...args);
  };
  const moving = (call: Call): Call => (...args) => {
    const running = pace();
    if (!running) return Object.assign(paid(call)(...args), moves() ? { heldBoundMs: HELD_KEY_CALL_BOUND_MS } : {});
    const holdMs = running.nextKeyHoldMs();
    const boundMs = holdMs + (moves() ? HELD_KEY_CALL_BOUND_MS : PACED_KEY_CALL_SPARE_MS);
    return Object.assign(paced(paid(call), running, holdMs)(...args), { heldBoundMs: boundMs });
  };
  /** Our NVDA's way out of focus mode presses two keys behind this wrapper: the running pace counts and holds both. */
  const pacedLeave = (control: ReadingModeControl): ReadingModeControl => ({
    current: () => control.current(),
    leaveFocusMode: async () => {
      for (let key = 0; key < 2; key += 1) {
        const running = pace();
        const holdMs = running?.nextKeyHoldMs() ?? 0;
        if (holdMs > 0) await running!.sleep(holdMs);
      }
      await control.leaveFocusMode();
    },
  });
  return new Proxy(session, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (key === "readingMode" && value && pace()) return pacedLeave(value as ReadingModeControl);
      return MOVING_CALLS.includes(key) ? moving(value as Call) : value;
    },
  });
}
