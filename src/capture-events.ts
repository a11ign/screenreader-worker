/**
 * The capture's event shape for a page dialog that opens or closes while a capture runs (A11-743), defined ONCE.
 *
 * The worker records these from the page's DOM (`dialog-watch.ts`); Foresay (A11-742) emits the same object from its own walk, so a
 * scorer can line the two up on `step`. No I/O and no guidepup here: the module is published as
 * `@a11ign/screenreader-worker/capture-events`, and `DIALOG_EVENT_SCHEMA` is the language-neutral copy a non-TypeScript producer checks against.
 * A DOM fact, never a speech claim, and never filled from a prediction (ADR 0021, ADR 0047).
 *
 * Fields:
 * - `event`: `dialogOpened` when a dialog became present and visible, `dialogClosed` when it went.
 * - `step`: how many Tab presses the walk had sent when the dialog was seen (`3` is after the third Tab and before the fourth);
 *   `null` outside the walk (during a sweep, before the first Tab, after the walk ended).
 * - `atMs`: milliseconds from the capture's start.
 * - `role`: `dialog` or `alertdialog`.
 * - `name`: the dialog's label (aria-label, aria-labelledby text, id or tag, at most 80 characters); `null` when unknown.
 * - `modal`: `aria-modal="true"` or a `:modal` `<dialog>`; a non-modal dialog is recorded too, and does not hold Tab.
 * - `focusMovedIn`: DOM focus went into the dialog at some point while it was open; `null` when that could not be read.
 * - `trigger`: a GUESS at what opened (or closed) it, never a claim. `unknown` is for a producer that cannot tell.
 *
 * Worked examples:
 *   { "event": "dialogOpened", "step": 9, "atMs": 31200, "role": "dialog", "name": "Join our list", "modal": true, "focusMovedIn": true, "trigger": "timer" }
 *   { "event": "dialogClosed", "step": null, "atMs": 48000, "role": "alertdialog", "name": null, "modal": false, "focusMovedIn": null, "trigger": "key" }
 */

export const DIALOG_EVENT_NAMES = ["dialogOpened", "dialogClosed"] as const;
export const DIALOG_ROLES = ["dialog", "alertdialog"] as const;
export const DIALOG_TRIGGERS = ["load", "timer", "scroll", "focus", "key", "unknown"] as const;
/** The fields of a `DialogEvent`, in the order the schema lists them. */
export const DIALOG_EVENT_FIELDS = ["event", "step", "atMs", "role", "name", "modal", "focusMovedIn", "trigger"] as const;

export type DialogTrigger = (typeof DIALOG_TRIGGERS)[number];

export type DialogEvent = {
  event: (typeof DIALOG_EVENT_NAMES)[number];
  step: number | null;
  atMs: number;
  role: (typeof DIALOG_ROLES)[number];
  name: string | null;
  modal: boolean;
  focusMovedIn: boolean | null;
  trigger: DialogTrigger;
};

/** JSON Schema (draft 2020-12) of `DialogEvent`, for producers that are not TypeScript. */
export const DIALOG_EVENT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "DialogEvent",
  type: "object",
  additionalProperties: false,
  required: [...DIALOG_EVENT_FIELDS],
  properties: {
    event: { enum: [...DIALOG_EVENT_NAMES] },
    step: { type: ["integer", "null"], minimum: 0 },
    atMs: { type: "number", minimum: 0 },
    role: { enum: [...DIALOG_ROLES] },
    name: { type: ["string", "null"] },
    modal: { type: "boolean" },
    focusMovedIn: { type: ["boolean", "null"] },
    trigger: { enum: [...DIALOG_TRIGGERS] },
  },
} as const;

const isOneOf = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
const isNullOr = (type: "string" | "boolean", value: unknown): boolean => value === null || typeof value === type;

const hasExactlyTheFields = (v: Record<string, unknown>): boolean =>
  Object.keys(v).length === DIALOG_EVENT_FIELDS.length && DIALOG_EVENT_FIELDS.every((field) => field in v);
const isStep = (step: unknown): boolean => step === null || (typeof step === "number" && Number.isInteger(step) && step >= 0);
const isAtMs = (atMs: unknown): boolean => typeof atMs === "number" && Number.isFinite(atMs) && atMs >= 0;

export function isDialogEvent(value: unknown): value is DialogEvent {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (!hasExactlyTheFields(v) || !isStep(v.step) || !isAtMs(v.atMs)) return false;
  return isOneOf(DIALOG_EVENT_NAMES, v.event) && isOneOf(DIALOG_ROLES, v.role) && isOneOf(DIALOG_TRIGGERS, v.trigger)
    && isNullOr("string", v.name) && typeof v.modal === "boolean" && isNullOr("boolean", v.focusMovedIn);
}
