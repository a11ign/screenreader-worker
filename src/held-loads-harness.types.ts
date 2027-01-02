import type { createLoadGate, createTimerHold } from "./held-timers.ts";
import type { Cdp, Json } from "./js-dialog-chromium-harness.ts";

/** A browser with the hold open and the network watched. */
export type OpenHold = {
  page: Cdp;
  /** Loads a page, or loads it again, by `navigation`, and prepares it; up to `untilMs` of page time, or in full. */
  load: (navigation: () => Promise<unknown>, untilMs?: number) => Promise<void>;
  input: () => Promise<void>;
  /** Writes the `timersHeld` mark and answers it. */
  end: () => Promise<Json>;
};
export type HoldBody = (open: OpenHold) => Promise<void>;
export type PageEvents = (message: Json) => void;
export type Delay = () => number;

/** What a test's request event says beyond its id and type. */
export type Sent = { url?: string; frameId?: string; loaderId?: string; sessionId?: string };
export type Media = { id: number; url: string };
export type Asking = { media?: Media[]; isReading?: boolean; contextId?: number };
export type Navigation = () => Promise<unknown>;
export type Held = { page: Cdp; hold: ReturnType<typeof createTimerHold> };
export type Request = Sent & { requestId: string; type?: string };
export type Stand = { now: number; asked: number; answers: string[] };
export type Event = (method: string, parameters: object, sessionId?: string) => void;
export type Body = () => Promise<void>;
/** What a page's own interval counted, and the mark. */
export type Seen = { mark?: Json; turns?: unknown };
export type End = { name: string; end: (event: Event) => void; type?: string; frameId?: string; sessionId?: string };
export type Spent = { now: number; waited: number; ceilings: number[] };
export type Waiting = { real: number; asks: number; ran: string[] };
export type Open = { gate: ReturnType<typeof createLoadGate>; stand: Stand };
export type Question = { kind: string; seq: number };

/** How an endless load is answered and prepared: each answer after `delayMs`, up to `untilMs` of page time or in full. */
export type Endless = { delayMs?: number; untilMs?: number };
