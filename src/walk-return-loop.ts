/**
 * THE WALK AND THE KEYBOARD'S RETURN, OVER AND OVER (A11-1183), for finding causes only. Edge has ended in the load after a Tab walk that left the
 * page, about twice in 300 captures, and a whole capture spends most of its time on readings that crash does not need. A request that says
 * `walkReturnLoop` starts as every capture does, and in place of the read-through and the probes repeats those two until its time is over.
 *
 * It is never a reading: the answer has an empty transcript and says `diagnosticOnly`.
 */
import { captureFault, FAULT } from "./capture-faults.ts";
import type { CaptureDiagnostics } from "./capture-pure.ts";
import { CDP_PORT } from "./browser-session.ts";
import { openCdpSocket } from "./cdp-calls.ts";
import type { AfterStep } from "./keyboard-return-steps.ts";
import { WALK_CLOSE_MS } from "./tab-walk.ts";

export type WalkReturnLoop = { seconds: number; crashBrowser?: boolean };
/** Below the hard timeout, so a loop that runs its whole time is answered and not abandoned. */
export const LONGEST_LOOP_SECONDS = 540;
export const DIAGNOSTIC_ONLY = "walkReturnLoop";

const refuse = (why: string) => new Error(`walkReturnLoop ${why}`);

/** `walkReturnLoop` of a request, checked: nothing where it is absent, a throw (a 400) where it is anything but the one shape. */
export function walkReturnLoopOptionFor(parsed: { walkReturnLoop?: unknown; auth?: unknown; formState?: unknown }): { walkReturnLoop?: WalkReturnLoop } {
  const asked = parsed.walkReturnLoop;
  if (asked === undefined) return {};
  if (typeof asked !== "object" || asked === null || Array.isArray(asked)) throw refuse("must be an object");
  const { seconds, crashBrowser, ...rest } = asked as Record<string, unknown>;
  if (Object.keys(rest).length) throw refuse(`holds only \`seconds\` and \`crashBrowser\`, not ${Object.keys(rest).join(", ")}`);
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > LONGEST_LOOP_SECONDS) {
    throw refuse(`needs \`seconds\`, a whole number from 1 to ${LONGEST_LOOP_SECONDS}`);
  }
  if (crashBrowser !== undefined && typeof crashBrowser !== "boolean") throw refuse("takes `crashBrowser` as true or false");
  if (parsed.auth !== undefined || parsed.formState !== undefined) throw refuse("cannot be combined with `auth` or `formState`");
  return { walkReturnLoop: { seconds, ...(crashBrowser ? { crashBrowser } : {}) } };
}

const CRASH_TAKES_MS = 5_000;

/** DevTools' `Browser.crash`: ends the browser process itself. Resolves once the socket has gone with it, or after a limit. */
export async function crashBrowserOverCdp(port = CDP_PORT): Promise<void> {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(CRASH_TAKES_MS) })).json() as { webSocketDebuggerUrl: string };
  const socket = openCdpSocket(version.webSocketDebuggerUrl);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((done) => {
    timer = setTimeout(done, CRASH_TAKES_MS);
    socket.addEventListener("close", () => done(), { once: true });
    socket.addEventListener("error", () => done(), { once: true });
    socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, method: "Browser.crash" })), { once: true });
  });
  clearTimeout(timer);
  socket.close();
}

/**
 * The crash by hand: at the `navigate` step, the browser is ended and the load is failed as a lost browser fails it, so it takes the same path as
 * a real one. Asked once a capture: the attempt that follows finds the mark in the same list and does not ask again.
 */
function crashAtNavigate(diag: Pick<CaptureDiagnostics, "mark">, crash: () => Promise<void>): AfterStep {
  return async (step) => {
    if (step !== "navigate") return;
    diag.mark("walkReturnCrash", {});
    await crash();
    throw captureFault(FAULT.BROWSER_LOST, "the browser was crashed on request (walkReturnLoop.crashBrowser), in the load after the walk");
  };
}

/** How one round ended: the walk's own `stop`, and how the keyboard came back, `null` where the walk did not leave the page or it did not. */
export type Round = { stop: string | null; by: string | null };

/**
 * Repeat `round` until `seconds` have passed. At least one round runs. A walk still going at `WALK_CLOSE_MS` before the abandonment fails the
 * capture (`walkLimitAt`), so no round starts that would not end by then if it took as long as the one before it.
 */
export async function runWalkReturnLoop({ loop, diag, abandonsAtMs = Number.POSITIVE_INFINITY, round, crash = () => crashBrowserOverCdp(), now = Date.now }: {
  loop: WalkReturnLoop;
  diag: Pick<CaptureDiagnostics, "mark" | "entries">;
  abandonsAtMs?: number | undefined;
  round: (deadline: number, afterStep: AfterStep | undefined) => Promise<Round>;
  crash?: () => Promise<void>;
  now?: () => number;
}): Promise<void> {
  const walkLimit = abandonsAtMs - WALK_CLOSE_MS;
  const endsAt = Math.min(now() + loop.seconds * 1000, walkLimit);
  const asked = () => (diag.entries as { event?: string }[]).some((entry) => entry.event === "walkReturnCrash");
  let number = 0;
  let lastMs: number;
  do {
    number += 1;
    const startedAt = now();
    const hook = number === 1 && loop.crashBrowser && !asked() ? crashAtNavigate(diag, crash) : undefined;
    const ended = await round(endsAt, hook);
    lastMs = now() - startedAt;
    diag.mark("walkReturnRound", { round: number, ...ended, ms: lastMs });
  } while (now() < endsAt && now() + lastMs <= walkLimit);
}
