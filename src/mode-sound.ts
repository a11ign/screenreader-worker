/**
 * NVDA'S MODE, HEARD AS NVDA PLAYS IT (A11-1117).
 *
 * NVDA announces a change between browse and focus mode with a sound (`source/browseMode.py`, `reportPassThrough`, at
 * NVDA 2026.3.2: `passThroughAudioIndication` is on by default). Its Remote session forwards every sound it plays as a
 * `wave` message with its `fileName` (`_remoteClient/session.py`), on the socket guidepup already reads, and guidepup
 * drops it. So a second listener on that socket hears the mode. It removes nothing, sends nothing and changes no NVDA
 * setting.
 *
 * THE LAST SOUND IS THE MODE NVDA LAST REPORTED, and `reportPassThrough.last` starts as browse mode. So the mode is
 * known without a key: the last sound of the connection, or browse mode where NVDA has played none since it started. It
 * is not known once the connection is lost, or on a later one until it plays a sound: what was played between them was
 * not heard. guidepup makes one relay, with a key of its own, for each NVDA it starts, so a relay's first connection is
 * an NVDA heard from its start, once it has carried speech.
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
  /**
   * The mode NVDA last reported, `null` when that cannot be told. `ageMs` is the sound's, `null` for the browse mode of
   * an NVDA that has played none since it started.
   */
  reported: () => ReportedMode | null;
};

export type ReportedMode = { mode: ReadingMode; ageMs: number | null };

type Socket = {
  on: {
    (event: "data", listener: (chunk: unknown) => void): unknown;
    (event: "close", listener: () => void): unknown;
  };
};
type RelayClass = { prototype: { waitForNVDA: (...args: unknown[]) => Promise<Socket> } };

/** What one line of the relay's protocol tells of: a mode sound, or speech. `null` for every other message. */
function toldBy(line: string): ReadingMode | "speech" | null {
  let message: { type?: unknown; fileName?: unknown } | null;
  try {
    message = JSON.parse(line);
  } catch {
    return null; // guidepup's own listener drops a broken line too
  }
  if (message?.type === "speak") return "speech";
  if (message?.type !== "wave" || typeof message.fileName !== "string") return null;
  // NVDA sends the path on its own machine, which is Windows.
  return MODE_SOUNDS.get(message.fileName.split(/[\\/]/).at(-1)!.toLowerCase()) ?? null;
}

function listenTo(socket: Socket, hear: (told: ReadingMode | "speech") => void): void {
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += String(chunk);
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const told = toldBy(line);
      if (told) hear(told);
    }
  });
}

/** What is known of the connection now listened to. */
type Connection = { fromStart: boolean; spoke: boolean; lost: boolean };

/** The sounds of one connection at a time; `count` goes on across them. */
function soundLog(now: () => number) {
  let forgotten = 0;
  let heard: ModeSound[] = [];
  let connection: Connection = { fromStart: false, spoke: false, lost: true };
  const waiting = new Set<() => void>();
  const sounds: ModeSounds = {
    count: () => forgotten + heard.length,
    last: () => heard.at(-1) ?? null,
    reported() {
      if (connection.lost) return null;
      const last = heard.at(-1);
      if (last) return { mode: last.mode, ageMs: now() - last.atMs };
      return connection.fromStart && connection.spoke ? { mode: "browse", ageMs: null } : null;
    },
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
  function hear(mode: ReadingMode): void {
    heard.push({ mode, atMs: now() });
    for (const answer of [...waiting]) answer();
  }
  /** Listen to `socket`, forgetting the connection before it. A socket left behind says nothing about this one. */
  function join(socket: Socket, fromStart: boolean): void {
    forgotten += heard.length;
    heard = [];
    const joined: Connection = { fromStart, spoke: false, lost: false };
    connection = joined;
    socket.on("close", () => { joined.lost = true; });
    listenTo(socket, (told) => {
      if (connection !== joined) return;
      if (told === "speech") joined.spoke = true;
      else hear(told);
    });
  }
  return { sounds, join };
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
  const joinedRelays = new WeakSet<object>();
  const waitForNVDA = prototype.waitForNVDA;
  // The socket is handed over paused, so this listener is on it before the first message is read.
  prototype.waitForNVDA = async function (this: object, ...args: unknown[]) {
    const socket = await waitForNVDA.apply(this, args);
    if (!heardSockets.has(socket)) {
      heardSockets.add(socket);
      log.join(socket, !joinedRelays.has(this));
      joinedRelays.add(this);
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
