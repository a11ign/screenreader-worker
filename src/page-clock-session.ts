/**
 * The screen-reader session of a held capture (A11-985): each call that can send the page a key first waits for a move
 * under way, then is made, then makes the move its input is owed. So NVDA has spoken a stop as it was at the press
 * before the page moves on. One place for both backends.
 */

import { heldMoves, LONGEST_INPUT_MOVE_MS, type PageMoves } from "./held-timers.ts";
import type { ScreenReaderSession } from "./screen-reader-session.ts";

const MOVING_CALLS: readonly PropertyKey[] = ["press", "perform", "type", "act", "next"];

type Call = (...args: unknown[]) => Promise<unknown>;

/** The longest a key call itself is given (`NAV_TIMEOUT_MS`), without the moves. */
const KEY_CALL_MS = 6_000;

/**
 * The least a held page's key call is given by `withTimeout`, whatever bound its caller names: the call waits for a move
 * under way, then makes its own (A11-1104). It rides on the call's promise, so no caller has to ask.
 */
export const HELD_KEY_CALL_BOUND_MS = KEY_CALL_MS + 2 * LONGEST_INPUT_MOVE_MS;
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

/** `session` itself when nothing is held. `moves` is asked on every call: a hold can close under a kept session. */
export function withPageClock(session: ScreenReaderSession, moves: () => PageMoves | null): ScreenReaderSession {
  if (!moves()) return session;
  const paid = (call: Call): Call => async (...args) => {
    await moves()?.settle();
    try { return await call(...args); } finally { await moves()?.pay(); }
  };
  const moving = (call: Call): Call => (...args) =>
    Object.assign(paid(call)(...args), moves() ? { heldBoundMs: HELD_KEY_CALL_BOUND_MS } : {});
  return new Proxy(session, {
    get(target, key) {
      const value = Reflect.get(target, key);
      return MOVING_CALLS.includes(key) ? moving(value as Call) : value;
    },
  });
}
