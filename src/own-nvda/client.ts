/**
 * The worker's own client of the add-on's protocol 2 (A11-814, step 6). The protocol is the contract
 * (`docs/protocol.md` in `a11ign/nvda-speech-stream`), and `fixtures/session.jsonl` is a copy of its fixture.
 *
 * It takes over the connection `lifecycle.ts` got the `hello` on. Events are kept in order until they are taken, so
 * speech that arrives after a step has ended is still there, with its cause, for the next one to set aside.
 */
import { setImmediate as yieldToIo } from "node:timers/promises";
import type { AddonChannel } from "./lifecycle.ts";

export const PROTOCOL_VERSION = 2;
/** The add-on sends something at least once a second, so nothing for this long is a dead connection. */
const SILENT_AFTER_MS = 3_000;

export interface SourceObject {
  how?: string;
  role?: string | null;
  name?: string | null;
  states?: string[];
}

/** One event: the fields every event has, and those of its type that the worker reads. */
export interface StreamEvent {
  v: number;
  seq: number;
  t: number;
  type: string;
  key?: string;
  commandId?: number | null;
  after?: number | null;
  id?: number;
  raw?: string;
  /** A speech event's strings as queued; an add-on from before A11-814 step 8 sends none. */
  strings?: string[];
  text?: string;
  trigger?: { kind: string; name?: string; key?: string; commandId?: number | null };
  /** `speech` (A11-1046): whether a key's script made it; an add-on from before sends none. */
  inScript?: boolean;
  /** `null` on a `focusRetaken` that found no object. */
  source?: SourceObject | null;
  name?: string;
  state?: string;
  document?: number | null;
  /** `scriptDone`, `buffer` and `pong` (A11-903): the mode NVDA is in; an add-on from before sends none. */
  mode?: "browse" | "focus" | null;
  /** `buffer` and `pong` (A11-1046): what NVDA reads the focused document through; an add-on from before sends none. */
  api?: "virtualBuffer" | "uia" | null;
  file?: string;
  count?: number;
  /** `rawKey` and `read` (A11-1296), sent only with the add-on's tree record on. */
  vkCode?: number;
  scanCode?: number;
  extended?: boolean;
  injected?: boolean;
  pressed?: boolean;
  kind?: "text" | "fields" | "search";
  changes?: number;
  start?: number;
  end?: number;
  ms?: number;
  where?: string;
  message?: string;
  /** `near` (A11-1091): the place and text of where the next key reads, and how the focus object stands. */
  rect?: { left: number; top: number; width: number; height: number } | null;
  focus?: { states: string[]; rect: { left: number; top: number; width: number; height: number } | null } | null;
  wholeDocument?: boolean;
  /** `focusRetaken` (A11-973): whether `source` is a web document or inside one. */
  inDocument?: boolean;
}

export class AddonClientError extends Error {}

export function parseEvent(line: string): StreamEvent {
  let event: Partial<StreamEvent> | null;
  try {
    event = JSON.parse(line) as Partial<StreamEvent> | null;
  } catch {
    throw new AddonClientError(`the add-on sent a line that is not JSON: ${line.slice(0, 80)}`);
  }
  if (event?.v !== PROTOCOL_VERSION || typeof event.type !== "string" || typeof event.seq !== "number") {
    throw new AddonClientError(`not a protocol ${PROTOCOL_VERSION} event: ${line.slice(0, 80)}`);
  }
  return event as StreamEvent;
}

export class AddonClient {
  private readonly events: StreamEvent[] = [];
  private rest = "";
  private failure: AddonClientError | null = null;
  private wake: (() => void) | null = null;
  private lastDataAt = Date.now();
  private readonly watchdog: NodeJS.Timeout;
  private readonly channel: AddonChannel;

  constructor(channel: AddonChannel, { silentAfterMs = SILENT_AFTER_MS }: { silentAfterMs?: number } = {}) {
    this.channel = channel;
    const { socket } = channel;
    socket.on("error", (error) => this.fail(`the add-on's socket failed: ${error.message}`));
    socket.on("close", () => this.fail("the add-on's socket closed"));
    const everyMs = Math.max(10, silentAfterMs / 4);
    let tickedAt = Date.now();
    this.watchdog = setInterval(() => {
      // A tick this late means this process was held up, with the add-on's lines still unread: that is not silence.
      const held = Date.now() - tickedAt > everyMs * 2;
      tickedAt = Date.now();
      if (held) this.lastDataAt = tickedAt;
      else if (tickedAt - this.lastDataAt > silentAfterMs) this.fail(`nothing from the add-on for ${silentAfterMs} ms`);
    }, everyMs);
    this.watchdog.unref();
    this.receive(channel.unread);
    socket.on("data", (chunk: string | Buffer) => this.receive(String(chunk)));
    socket.resume();
  }

  sendKey(key: string, id: number): void {
    this.send({ type: "key", key, id });
  }

  /** Ask NVDA to take its focus again (A11-973), answered with a `focusRetaken` that carries the id. No key is pressed. */
  sendFocus(id: number): void {
    this.send({ type: "focus", id });
  }

  /** Ask where the next key reads (A11-1091), answered with a `near` that carries the id. Nothing moves and nothing is said. */
  sendNear(id: number): void {
    this.send({ type: "near", id });
  }

  /** Answered with `pong` from NVDA's main thread. */
  sendPing(id: number): void {
    this.send({ type: "ping", id });
  }

  /** Why the connection is gone, `null` while it holds. `take` does not say, so a reader of what arrived asks here. */
  get lost(): AddonClientError | null {
    return this.failure;
  }

  /** The oldest event not yet taken. */
  take(): StreamEvent | undefined {
    return this.events.shift();
  }

  /** The next event, `null` when none came within `timeoutMs`. Rejects once the connection is gone and all were taken. */
  async next(timeoutMs: number): Promise<StreamEvent | null> {
    if (!this.events.length && !this.failure && timeoutMs > 0) {
      await this.arrival(timeoutMs);
      // A timer that fired first, on a process held up, leaves the add-on's lines unread in the socket (A11-1133): read them.
      if (!this.events.length) await yieldToIo();
    }
    const event = this.events.shift();
    if (event) return event;
    if (this.failure) throw this.failure;
    return null;
  }

  close(): void {
    this.fail("the client is closed");
  }

  private send(message: object): void {
    if (this.failure) throw this.failure;
    this.channel.socket.write(`${JSON.stringify(message)}\n`);
  }

  private arrival(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.wake = done;
    });
  }

  private receive(chunk: string): void {
    this.lastDataAt = Date.now();
    const lines = (this.rest + chunk).split("\n");
    this.rest = lines.pop() ?? "";
    for (const line of lines) {
      let event: StreamEvent;
      try {
        event = parseEvent(line);
      } catch (error) {
        this.fail((error as Error).message);
        return;
      }
      if (event.type !== "heartbeat") this.events.push(event);
    }
    if (this.events.length) this.wake?.();
  }

  private fail(reason: string): void {
    if (this.failure) return;
    this.failure = new AddonClientError(reason);
    clearInterval(this.watchdog);
    this.channel.socket.destroy();
    this.wake?.();
  }
}
