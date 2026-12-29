/** A fake add-on for the tests of `client.ts` and `session.ts`: protocol 2 over an in-memory socket. No NVDA. */
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import type { AddonChannel, OwnNvda } from "./lifecycle.ts";

export type Sent = { type: string; key?: string; id: number };

/** An event of the reply, sent at once, or `afterMs` later. `seq`, `t`, `v` and `commandId` are filled in. */
export type Reply = Record<string, unknown> & { type: string; afterMs?: number };

export const gesture: Reply = { type: "gesture", isModifier: false };
export const scriptDone: Reply = { type: "scriptDone", after: 0 };
export const settled: Reply = { type: "settled", after: 0 };
export const speech = (strings: string[], trigger: "key" | "event" | "unknown" = "key", inScript = trigger === "key"): Reply =>
  ({ type: "speech", raw: "", strings, text: "", trigger: { kind: trigger }, source: { how: "focus" }, inScript });
export const nvdaEvent = (name: string): Reply => ({ type: "event", name });
export const sound = (file: string): Reply => ({ type: "sound", file });
export const buffer = (state: string, document = 1): Reply => ({ type: "buffer", state, document });
/** The answer to a `focus` question, with its id. `name` null: no object was found. */
export const focusRetaken = (inDocument: boolean, name: string | null = "", role = "REGION"): Reply =>
  ({ type: "focusRetaken", reason: "a client asked", inDocument, source: name === null ? null : { how: "focus", role, states: [], name } });
export const bufferChange = (document = 1): Reply => ({ type: "bufferChange", document, count: 1, ms: null });

/** The answer to a `near` question, with its id. */
export const nearAnswer = (rect: unknown = { left: 0, top: 0, width: 10, height: 10 }, text: string | null = "next",
  focus: unknown = { states: [], rect: null }): Reply => ({ type: "near", document: 1, rect, text, focus, ms: 0 });

const MODE_EVENTS = ["scriptDone", "buffer", "pong"];

/** A key NVDA says `said` for in its script. */
export const says = (...said: string[][]): Reply[] => [gesture, ...said.map((strings) => speech(strings)), scriptDone, settled];

export class FakeAddon {
  readonly keys: string[] = [];
  answersPings = true;
  stopped = 0;
  /** What `scriptDone`, `buffer` and `pong` say, until one of them names another. */
  mode: "browse" | "focus" | null = "browse";
  /** An add-on from before `mode`. */
  sendsMode = true;
  /** An add-on from before `bufferChanges` in its `hello`. */
  sendsBufferChanges = true;
  /** An add-on from before `focusCommand` in its `hello`. */
  sendsFocusCommand = true;
  /** An add-on from before `documentApi` in its `hello`. */
  sendsDocumentApi = true;
  /** An add-on from before `scriptSpeech` in its `hello`. */
  sendsScriptSpeech = true;
  /** What each `focus` question is answered with, the `focusRetaken` first. `focusAsked` counts the questions. */
  focus: (question: number) => Reply[] = () => [focusRetaken(true), nvdaEvent("gainFocus"), settled];
  focusAsked = 0;
  reply: (key: string) => Reply[] = () => says();
  /** An add-on from before `nearLine` in its `hello`. */
  sendsNearLine = true;
  /** What each `near` question is answered with; `null` for no answer. `nearAsked` counts the questions. */
  near: (question: number) => Reply | null | Promise<Reply | null> = () => nearAnswer();
  nearAsked = 0;
  private seq = 0;
  private lastCommandId = 0;
  private socket = this.newSocket();
  private rest = "";

  private newSocket(): Duplex {
    return new Duplex({
      read() {},
      write: (chunk, _encoding, done) => {
        const lines = (this.rest + String(chunk)).split("\n");
        this.rest = lines.pop() ?? "";
        for (const line of lines) this.receive(JSON.parse(line) as Sent);
        done();
      },
    });
  }

  channel(unread = ""): AddonChannel {
    this.socket = this.newSocket();
    this.socket.pause();
    return { socket: this.socket as unknown as Socket, hello: { v: 2, type: "hello", ...(this.sendsBufferChanges ? { bufferChanges: true } : {}), ...(this.sendsFocusCommand ? { focusCommand: true } : {}), ...(this.sendsDocumentApi ? { documentApi: true } : {}), ...(this.sendsScriptSpeech ? { scriptSpeech: true } : {}), ...(this.sendsNearLine ? { nearLine: true } : {}) }, unread };
  }

  /** As `startOwnNvda` would hand it over. */
  start = async (): Promise<OwnNvda> => ({
    pid: 1,
    channel: this.channel(),
    exited: new Promise(() => {}),
    stop: async () => {
      this.stopped += 1;
      return "quit";
    },
  });

  line(event: Reply): string {
    const fields: Record<string, unknown> = { ...event };
    delete fields.afterMs;
    const commandId = event.type === "speech" ? undefined : this.lastCommandId;
    if (fields.type === "speech") {
      const trigger = fields.trigger as { kind: string };
      if (trigger.kind === "key") fields.trigger = { commandId: this.lastCommandId, ...trigger };
    }
    if (MODE_EVENTS.includes(event.type) && this.sendsMode) {
      if (fields.mode !== undefined) this.mode = fields.mode as FakeAddon["mode"];
      fields.mode = this.mode;
    }
    this.seq += 1;
    return `${JSON.stringify({ v: 2, seq: this.seq, t: this.seq * 10, commandId, ...fields })}\n`;
  }

  send(event: Reply): void {
    if (!this.socket.destroyed) this.socket.push(this.line(event));
  }

  drop(): void {
    this.socket.destroy();
  }

  private receive(message: Sent): void {
    if (message.type === "ping") {
      // Behind what is already in NVDA's queue, as the real one is: immediates run in the order they were made.
      if (this.answersPings) setImmediate(() => this.send({ type: "pong", id: message.id }));
      return;
    }
    if (message.type === "near") {
      this.nearAsked += 1;
      void Promise.resolve(this.near(this.nearAsked)).then((answer) => answer && this.later({ ...answer, id: message.id }));
      return;
    }
    if (message.type === "focus") {
      this.focusAsked += 1;
      for (const event of this.focus(this.focusAsked)) this.later(event.type === "focusRetaken" ? { ...event, id: message.id } : event);
      return;
    }
    this.keys.push(message.key as string);
    this.lastCommandId = message.id;
    for (const event of this.reply(message.key as string)) this.later(event);
  }

  private later(event: Reply): void {
    if (event.afterMs) setTimeout(() => this.send({ ...event }), event.afterMs);
    else setImmediate(() => this.send({ ...event }));
  }
}
