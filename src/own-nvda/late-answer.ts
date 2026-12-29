/**
 * A KEY WITH NO ANSWER STAYS OPEN TO ONE UNTIL THE NEXT KEY (A11-1133, `docs/late-speech-a11-1133.md`). NVDA cancels
 * speech when a key is pressed (`inputCore.py`), and until then speaks what the browser brings it, so speech before the
 * next key's `gesture` belongs to the last key unless something else explains it. The order of the add-on's stream
 * decides, not when this process read it.
 *
 * Only the log's "" entry of that key is ever changed, in place: callers count entries, one per key. What answers is
 * judged by `answerOf` (`page-speech.ts`), with the key's own kind and stretch, as at the step.
 */
import { answerOf, type AnswerKind, type PageRead, type SpokenUtterance, type Stretch } from "../page-speech.ts";

/** The key that had no answer: where its entry is in the log, and what it is judged by. */
export interface Unanswered {
  index: number;
  commandId: number;
  key: string;
  kind: AnswerKind;
  stretch: Stretch;
  /** Told the utterance that was taken, for the record. */
  took: (utterance: SpokenUtterance) => void;
}

type Waiting = Unanswered & { heard: SpokenUtterance[] };

/** Speech another key caused is that key's, whenever it arrives. */
export const causedByAnotherKey = ({ cause }: { cause?: { kind: string; commandId?: number | null } | undefined }, commandId: number): boolean =>
  cause?.kind === "key" && cause.commandId !== commandId;

export class LateAnswers {
  /** The key that speech arriving now would answer. */
  private open: Waiting | null = null;
  /** Keys a later key has closed, with speech from before it that is not yet judged. */
  private closed: Waiting[] = [];

  /** `heard` is what already arrived for this key and was not the step's own. */
  wait(key: Unanswered, heard: readonly SpokenUtterance[] = []): void {
    this.close();
    this.open = { ...key, heard: [] };
    for (const utterance of heard) this.heard(utterance);
  }

  heard(utterance: SpokenUtterance): void {
    if (this.open && !causedByAnotherKey(utterance, this.open.commandId)) this.open.heard.push(utterance);
  }

  /** The next key's `gesture`: nothing after it is the open key's. */
  close(): void {
    if (this.open?.heard.length) this.closed.push(this.open);
    this.open = null;
  }

  /** The log was cleared: there is no entry left to change. */
  forget(): void {
    this.open = null;
    this.closed = [];
  }

  /** Judge what has been heard since the last call, and write each answer found into its key's entry of `log`. */
  async answer(log: string[], read: () => Promise<PageRead | null>): Promise<void> {
    for (const waiting of this.open ? [...this.closed, this.open] : [...this.closed]) {
      const utterances = waiting.heard.splice(0);
      if (!utterances.length) continue;
      const { key, kind, stretch, index } = waiting;
      const first = await answerOf({ utterances, key, kind, stretch, read });
      if (!first?.phrase) continue;
      log[index] = first.phrase;
      waiting.took(first);
      if (waiting === this.open) this.open = null;
    }
    this.closed = [];
  }
}
