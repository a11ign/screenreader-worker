// A11-743: the shared shape of a dialog event, and the schema that lets a non-TypeScript producer check it.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import {
  DIALOG_EVENT_SCHEMA, DIALOG_TRIGGERS, isDialogEvent, type DialogEvent,
} from "./capture-events.ts";

const opened: DialogEvent = { event: "dialogOpened", step: 9, atMs: 31200, role: "dialog", name: "Join our list", modal: true, focusMovedIn: true, trigger: "timer" };
const closed: DialogEvent = { event: "dialogClosed", step: null, atMs: 48000, role: "alertdialog", name: null, modal: false, focusMovedIn: null, trigger: "key" };

test("isDialogEvent accepts the worked examples of the module's doc comment", () => {
  assert.equal(isDialogEvent(opened), true);
  assert.equal(isDialogEvent(closed), true);
});

test("isDialogEvent refuses a missing field, an unknown event, an unknown trigger and a non-integer step", () => {
  const missing: Partial<DialogEvent> = { ...opened };
  delete missing.trigger;
  assert.equal(isDialogEvent(missing), false);
  assert.equal(isDialogEvent({ ...opened, event: "dialogMoved" }), false);
  assert.equal(isDialogEvent({ ...opened, trigger: "magic" }), false);
  assert.equal(isDialogEvent({ ...opened, step: 2.5 }), false);
  assert.equal(isDialogEvent({ ...opened, extra: 1 }), false, "no extra field: Foresay must emit the identical object");
  assert.equal(isDialogEvent(null), false);
});

test("the schema's enums and required list equal the shape the ticket names, so the schema and the type cannot drift", () => {
  assert.deepEqual([...DIALOG_EVENT_SCHEMA.required], ["event", "step", "atMs", "role", "name", "modal", "focusMovedIn", "trigger"]);
  assert.deepEqual([...DIALOG_EVENT_SCHEMA.properties.event.enum], ["dialogOpened", "dialogClosed"]);
  assert.deepEqual([...DIALOG_EVENT_SCHEMA.properties.trigger.enum], [...DIALOG_TRIGGERS]);
  assert.deepEqual([...DIALOG_TRIGGERS], ["load", "timer", "scroll", "focus", "key", "unknown"]);
  assert.deepEqual([...DIALOG_EVENT_SCHEMA.properties.role.enum], ["dialog", "alertdialog"]);
  assert.deepEqual(Object.keys(DIALOG_EVENT_SCHEMA.properties).sort(), [...DIALOG_EVENT_SCHEMA.required].sort());
});
