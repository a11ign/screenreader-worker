/**
 * NVDA'S MODE, HEARD AS NVDA PLAYS IT (A11-1117).
 *
 * NVDA announces a change between browse and focus mode with a sound (`source/browseMode.py`, `reportPassThrough`, at
 * NVDA 2026.3.2: `passThroughAudioIndication` is on by default). Its Remote session forwards every sound it plays as a
 * `wave` message with its `fileName` (`_remoteClient/session.py`), on the socket guidepup already reads, and guidepup
 * drops it. So a second listener on that socket hears the mode. It removes nothing, sends nothing and changes no NVDA
 * setting.
 */
import { createRequire } from "node:module";

import type { ReadingMode } from "./screen-reader-session.ts";

const MODE_SOUNDS = new Map<string, ReadingMode>([["browsemode.wav", "browse"], ["focusmode.wav", "focus"]]);

export type ModeSound = { mode: ReadingMode; atMs: number };

export type ModeSounds = {
  /** How many mode sounds were heard so far: the place to wait from. It never goes down. */
  count: () => number;
  /** The first sound after the first `since`, or `null` when none came within `withinMs`. */
  next: (since: number, withinMs: number) => Promise<ModeSound | null>;
  /** NVDA's last sound, `null` when this NVDA has played none. */
  last: () => ModeSound | null;
};

type Socket = { on: (event: "data", listener: (chunk: unknown) => void) => unknown };
type RelayClass = { prototype: { waitForNVDA: (...args: unknown[]) => Promise<Socket> } };

/** The mode one line of the relay's protocol tells of, `null` for every other message. */
function modeOfLine(line: string): ReadingMode | null {
  let message: { type?: unknown; fileName?: unknown } | null;
  try {
    message = JSON.parse(line);
  } catch {
    return null; // guidepup's own listener drops a broken line too
  }
  if (message?.type !== "wave" || typeof message.fileName !== "string") return null;
  // NVDA sends the path on its own machine, which is Windows.
  return MODE_SOUNDS.get(message.fileName.split(/[\\/]/).at(-1)!.toLowerCase()) ?? null;
}

/** The sounds of one NVDA start at a time; `count` goes on across them. */
function soundLog(now: () => number) {
  let forgotten = 0;
  let heard: ModeSound[] = [];
  const waiting = new Set<() => void>();
  const sounds: ModeSounds = {
    count: () => forgotten + heard.length,
    last: () => heard.at(-1) ?? null,
    next(since, withinMs) {
      const found = () => heard[Math.max(since - forgotten, 0)] ?? null;
      if (found()) return Promise.resolve(found());
      return new Promise((resolve) => {
        const answer = () => {
          clearTimeout(limit);
          waiting.delete(answer);
          resolve(found());
        };
        const limit = setTimeout(answer, withinMs);
        waiting.add(answer);
      });
    },
  };
  return {
    sounds,
    forget(): void { forgotten += heard.length; heard = []; },
    hear(mode: ReadingMode): void {
      heard.push({ mode, atMs: now() });
      for (const answer of [...waiting]) answer();
    },
  };
}

function listenTo(socket: Socket, hear: (mode: ReadingMode) => void): void {
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += String(chunk);
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const mode = modeOfLine(line);
      if (mode) hear(mode);
    }
  });
}

const installed = new WeakMap<object, ModeSounds>();

/**
 * Hear the mode sounds of every NVDA that joins `Relay` from now on. Throws when the class is not the one this was
 * written for: a question that can never be answered must not be asked.
 */
export function hearModeSounds(Relay: unknown, guidepupVersion: string, now: () => number = Date.now): ModeSounds {
  const prototype = (Relay as RelayClass | undefined)?.prototype;
  if (typeof prototype?.waitForNVDA !== "function") {
    throw new Error(`guidepup ${guidepupVersion} has no NVDARelay.waitForNVDA, so NVDA's mode sounds cannot be heard`);
  }
  const already = installed.get(prototype);
  if (already) return already;
  const log = soundLog(now);
  const heardSockets = new WeakSet<Socket>();
  const waitForNVDA = prototype.waitForNVDA;
  // The socket is handed over paused, so this listener is on it before the first message is read.
  prototype.waitForNVDA = async function (this: unknown, ...args: unknown[]) {
    const socket = await waitForNVDA.apply(this, args);
    if (!heardSockets.has(socket)) {
      heardSockets.add(socket);
      log.forget(); // one NVDA start is one socket
      listenTo(socket, log.hear);
    }
    return socket;
  };
  installed.set(prototype, log.sounds);
  return log.sounds;
}

/** `hearModeSounds` on the guidepup installed here. It must run before guidepup starts NVDA. */
export async function hearGuidepupModeSounds(): Promise<ModeSounds> {
  const { version } = createRequire(import.meta.url)("@guidepup/guidepup/package.json") as { version: string };
  const relay = await import("@guidepup/guidepup/lib/windows/NVDA/NVDARelay.js").catch(() => null);
  return hearModeSounds(relay?.NVDARelay, version);
}
