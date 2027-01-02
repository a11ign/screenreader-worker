/** The shapes of `capture-window-stand-in.ts`. */
import type { RestedSize } from "./capture-window.types.ts";

export type Listener = () => void;

export type Timer = { at: number; run: Listener };

export type Due = { timers: Map<number, Timer>; now: number; nextId: number };

export type FakeTimers = {
  now: () => number;
  set: (run: Listener, ms: number) => number;
  clear: (id: number) => void;
  runNext: Listener;
};

export type FakeWindow = {
  innerWidth: number;
  innerHeight: number;
  listeners: Set<Listener>;
  addEventListener: (event: string, listener: Listener) => void;
  removeEventListener: (event: string, listener: Listener) => void;
};

export type Rested = RestedSize & { atMs: number; listening: number };

export type HasEnded = () => boolean;

export type NoteSize = (size: RestedSize) => void;

export type DevelopmentToolsPlan = { href: string; loadedAtLook: number; msPerLook: number };

export type DevelopmentToolsSeen = { looks: number; navigations: string[]; now: number };

export type UseDevelopmentTools = (seen: DevelopmentToolsSeen) => Promise<void>;

export type DevelopmentToolsRun = DevelopmentToolsPlan & { seen: DevelopmentToolsSeen };

export type Asked = { id: number; method: string; params: { expression?: string; url?: string } };
