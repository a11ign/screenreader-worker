/**
 * ONE QUICK-NAVIGATION PRESS THE PAGE CANNOT BE TYPED INTO (A11-915).
 *
 * The page's key listener (`browse-mode-guard.ts`) is armed before the key. NVDA in browse mode keeps the key, so a key
 * the listener cancelled means NVDA was in focus mode: browse mode is checked again and the same key pressed again. A
 * cancelled press is not a step of the sweep.
 */
import type { InputWatch } from "./browse-mode-guard.ts";

/** "At most three times" the same key is pressed again: four sends at most. */
export const MAX_REPRESSES = 3;

/**
 * What the `sweep` mark says of the listener. `count`: keys cancelled; `pressedAgain`: repeats sent; `late`: of `count`,
 * those reported after their step had been read; `gaveUp`: the last repeat was cancelled too.
 */
export type KeysCancelled = { count: number; pressedAgain: number; late: number; gaveUp: boolean };

export type KeyListener = Pick<InputWatch, "setKeyCancel" | "cancelledKeys" | "flush">;

/**
 * `press` is `false` when the sweep must stop: the listener could not be armed, browse mode could not be had again, or
 * the last repeat was cancelled. `finish` disarms and returns the tally. One presser for one sweep.
 */
export function quickNavPresser(listener: KeyListener, recheck: () => Promise<boolean>) {
  const tally: KeysCancelled = { count: 0, pressedAgain: 0, late: 0, gaveUp: false };
  let accounted = listener.cancelledKeys().length;
  const newlyCancelled = () => {
    const reported = listener.cancelledKeys().length;
    const fresh = reported - accounted;
    accounted = reported;
    tally.count += fresh;
    return fresh;
  };
  const noteLate = () => {
    const late = newlyCancelled();
    tally.late += late;
    return late;
  };
  const arm = () => listener.setKeyCancel(true).then(() => true, () => false);

  async function press(send: () => Promise<unknown>, beforeRepeat: () => Promise<void>): Promise<boolean> {
    // The row read before a late cancellation cannot be trusted, so the sweep stops there.
    if (noteLate() > 0) return false;
    for (let sent = 0; sent <= MAX_REPRESSES; sent += 1) {
      if (!(await arm())) return false;
      await send();
      tally.pressedAgain += sent > 0 ? 1 : 0;
      await listener.flush().catch(() => undefined); // a report that has not arrived is caught as late
      if (newlyCancelled() === 0) return true;
      if (sent === MAX_REPRESSES) tally.gaveUp = true;
      else if (!(await recheck())) return false;
      else await beforeRepeat();
    }
    return false;
  }

  async function finish(): Promise<KeysCancelled> {
    await listener.setKeyCancel(false).catch(() => undefined); // a typing window disarms again, and refuses to open if it cannot
    noteLate();
    return { ...tally };
  }

  return { press, finish };
}
