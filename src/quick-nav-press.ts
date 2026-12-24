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
 * What `beforeRepeat` made of getting the sweep's place back (A11-918): `ready`, send the key; `cancelled`, one of its own
 * keys was cancelled; `moved`, a check of browse mode moved the cursor again; `stop`, the sweep must end.
 */
export type PlaceVerdict = "ready" | "cancelled" | "moved" | "stop";

/**
 * `press` is `false` when the sweep must stop: the listener could not be armed, browse mode could not be had again, the
 * place could not be had, or the last repeat was cancelled. `moved`: the cursor was moved before the first send, so
 * `beforeRepeat` runs before that one too. `pressOnce` is one send that is never repeated. `finish` disarms and returns
 * the tally. One presser for one sweep.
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

  async function pressOnce(send: () => Promise<unknown>): Promise<"ready" | "cancelled" | "stop"> {
    if (!(await arm())) return "stop";
    await send();
    await listener.flush().catch(() => undefined); // a report that has not arrived is caught as late
    return newlyCancelled() === 0 ? "ready" : "cancelled";
  }

  /** The `lost`th time this key's place is lost. A `moved` cursor was already checked. */
  async function mayTryAgain(lost: number, verdict: PlaceVerdict): Promise<boolean> {
    if (lost > MAX_REPRESSES) {
      tally.gaveUp = verdict === "cancelled";
      return false;
    }
    return verdict === "moved" || recheck();
  }

  async function press(send: () => Promise<unknown>, beforeRepeat: () => Promise<PlaceVerdict | void>, moved = false): Promise<boolean> {
    // The row read before a late cancellation cannot be trusted, so the sweep stops there.
    if (noteLate() > 0) return false;
    let lost = 0;
    for (let restore = moved; ; restore = true) {
      let verdict: PlaceVerdict = (restore ? await beforeRepeat() : undefined) ?? "ready";
      if (verdict === "ready") {
        if (lost > 0) tally.pressedAgain += 1;
        verdict = await pressOnce(send);
        if (verdict === "ready") return true;
      }
      if (verdict === "stop" || !(await mayTryAgain(lost += 1, verdict))) return false;
    }
  }

  async function finish(): Promise<KeysCancelled> {
    await listener.setKeyCancel(false).catch(() => undefined); // a typing window disarms again, and refuses to open if it cannot
    noteLate();
    return { ...tally };
  }

  return { press, pressOnce, finish, cancelled: () => tally.count };
}
