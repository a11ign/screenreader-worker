/** An entry of `observed`, or of a mark, that an error or a stop of ours can fail. */
export type Channel = { asked: boolean; failed?: { step: string; message: string } };

/** How each direction of a walk ended. */
export type Stop = { prev: string; next: string };

/** What a press walk had done when it ended. */
export type PressWalkEnd = { changes?: string[]; fieldsLeft?: boolean; leftSite?: boolean; formsAsked?: boolean };

/** The mark after which keys break: they throw, or with `echoes` NVDA says the letter it was sent. */
export type BreaksFrom = string | { mark: string; echoes: true };

/** How many moves between fields NVDA answers before it echoes; `null` for all of them. */
export type FieldMoves = { sweep: number | null; press: number };

export type PressMarks = { prevStop?: string; notReached?: number };
