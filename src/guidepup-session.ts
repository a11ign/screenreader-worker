/**
 * guidepup behind `ScreenReaderSession` (A11-814).
 *
 * Imports nothing from guidepup, whose import throws where no screen reader exists: `capture-setup.ts` loads it on
 * first use and hands its `nvda` object in here.
 */
import type { ScreenReaderSession } from "./screen-reader-session.ts";

/** guidepup's `nvda` object. A release older than 0.30.0 has no `getSettings`. */
export type GuidepupNvda = Omit<ScreenReaderSession, "getSettings"> & { getSettings?: () => unknown };

/** The action guidepup's queue is on: its name, and a promise that resolves when it ends, however it ends. */
export type QueueHolder = { action: string; ended: Promise<void> };

/** The queue did not come free, so the key behind it was not sent. */
export class QueueHeldError extends Error {
  readonly action: string;
  constructor(action: string) {
    super(`guidepup's queue was still held by ${action}`);
    this.action = action;
  }
}

/**
 * Wait until guidepup's queue is free, `boundMs` in all. A key sent behind a held action would go out whenever that
 * action ends, long after its caller gave up on it (A11-1117). guidepup runs its actions one after another.
 */
export async function untilQueueFree(queueHolder: () => QueueHolder | null, boundMs: number): Promise<void> {
  let limit: ReturnType<typeof setTimeout> | undefined;
  const overdue = new Promise<"overdue">((resolve) => { limit = setTimeout(() => resolve("overdue"), boundMs); });
  try {
    for (let holder = queueHolder(); holder; holder = queueHolder()) {
      if ((await Promise.race([holder.ended, overdue])) === "overdue") throw new QueueHeldError(holder.action);
    }
  } finally {
    clearTimeout(limit);
  }
}

/** The actions guidepup has queued and not ended, oldest first. */
function actionQueue() {
  const pending = new Set<QueueHolder>();
  return {
    holder: (): QueueHolder | null => pending.values().next().value ?? null,
    forget: () => pending.clear(),
    took<T>(action: string, call: Promise<T>): Promise<T> {
      const done = () => { pending.delete(holder); };
      const holder: QueueHolder = { action, ended: Promise.resolve(call).then(done, done) };
      pending.add(holder);
      return call;
    },
  };
}

/** A command as its failure names it. What `type` types is never part of a name: it may be a form's secret. */
function commandName(command: unknown): string {
  const { representation, description } = (command ?? {}) as { representation?: string; description?: string };
  return representation ?? description ?? "a command with no key";
}

/**
 * Each call is one guidepup call with the arguments as given: forwarded as a list, so a call made with no options
 * reaches guidepup with none rather than with an explicit `undefined`.
 */
export function guidepupSession(nvda: GuidepupNvda): ScreenReaderSession {
  const queue = actionQueue();
  return {
    queueHolder: queue.holder,
    get keyboardCommands() {
      return nvda.keyboardCommands;
    },
    // A new NVDA has a new queue: an action the old one never ended holds nothing.
    start: (...args) => { queue.forget(); return nvda.start(...args); },
    stop: (...args) => { queue.forget(); return nvda.stop(...args); },
    press: (...args) => queue.took(`press ${args[0]}`, nvda.press(...args)),
    perform: (...args) => queue.took(commandName(args[0]), nvda.perform(...args)),
    type: (...args) => queue.took("type", nvda.type(...args)),
    act: (...args) => queue.took("act", nvda.act(...args)),
    next: (...args) => queue.took("next", nvda.next(...args)),
    itemText: () => nvda.itemText(),
    lastSpokenPhrase: () => nvda.lastSpokenPhrase(),
    spokenPhraseLog: () => nvda.spokenPhraseLog(),
    clearSpokenPhraseLog: () => nvda.clearSpokenPhraseLog(),
    clearItemTextLog: () => nvda.clearItemTextLog(),
    getSettings: () => (typeof nvda.getSettings === "function" ? nvda.getSettings() : null),
  };
}
