/**
 * Frozen-page mode renders frames while the page's clock is held (A11-707).
 *
 * A held page makes no frames of its own. Chromium sends accessibility updates (a focus change, the document's name and
 * tree) from the renderer to the browser process, where NVDA reads them, at the renderer's lifecycle update, which a frame
 * drives. With no frames, NVDA's first read finds an empty document and its input never sees the page change. So while
 * time is held a pump asks the page for one frame every `FRAME_PUMP_MS` of wall time. A frame moves no virtual time:
 * timers, `Date`, `performance.now()`, animations and the prelude's rAF stay where the grants left them.
 */

/** Wall time between two frames. A one-pixel JPEG costs a few ms; NVDA's quiet period (1000 ms) sees an update well inside it. */
export const FRAME_PUMP_MS = 100;

/** `stop` waits this long for a frame in flight: a browser that has stopped answering must not hold its own cleanup. */
export const FRAME_STOP_WAIT_MS = 1_000;

export type FramePumpStats = { frames: number; frameErrors: number; pumpMs: number };

type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export type FramePumpSeams = {
  send: Send;
  periodMs?: number;
  stopWaitMs?: number;
  /** Wall clock; a test passes its own. */
  now?: () => number;
};

/** The frame request: the smallest screenshot there is. */
const FRAME_METHOD = "Page.captureScreenshot";
const frameParams = () => ({ format: "jpeg", quality: 1, clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } });

/**
 * Starts the pump. One frame at a time (the next is scheduled when the last has ended), never awaited by the caller.
 * `stop` ends it, waits (bounded) for a frame in flight and returns what it did. A failed frame is counted, never thrown.
 */
export function startFramePump({ send, periodMs = FRAME_PUMP_MS, stopWaitMs = FRAME_STOP_WAIT_MS, now = Date.now }: FramePumpSeams): { stop: () => Promise<FramePumpStats> } {
  const stats: FramePumpStats = { frames: 0, frameErrors: 0, pumpMs: 0 };
  const startedAt = now();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  const frame = () => {
    timer = undefined;
    if (stopped) return;
    inFlight = Promise.resolve()
      .then(() => send(FRAME_METHOD, frameParams()))
      .then(() => { stats.frames += 1; }, () => { stats.frameErrors += 1; })
      .then(() => { if (!stopped) timer = setTimeout(frame, periodMs); });
  };
  timer = setTimeout(frame, 0);
  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([inFlight, new Promise<void>((resolve) => { giveUp = setTimeout(resolve, stopWaitMs); })]);
      clearTimeout(giveUp);
      stats.pumpMs = now() - startedAt;
      return { ...stats };
    },
  };
}
