// A11-698: the modal rule, the name rule and `walkBeganInside`, run as the page receives them (node:vm, minimal DOM).
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import vm from "node:vm";

import { DIALOG_AT_START_EXPRESSION, SEALED_MODAL_STATE_EXPRESSION, WALK_BEGAN_INSIDE_EXPRESSION, readDialogAtStart } from "./dialog-at-start.ts";

type Fake = {
  tagName?: string; attrs?: Record<string, string>; visible?: boolean; visibilityHidden?: boolean; hidden?: boolean; inert?: boolean; modal?: boolean; holds?: unknown[];
};
function element(spec: Fake) {
  const attrs = spec.attrs ?? {};
  const el: Record<string, unknown> = {
    tagName: (spec.tagName ?? "DIV").toUpperCase(),
    getAttribute: (name: string) => attrs[name] ?? null,
    closest: (selector: string) => ((selector === "[inert]" ? spec.inert : spec.hidden) ? {} : null),
    checkVisibility: (options?: CheckVisibilityOptions) => spec.visible !== false && !(options?.visibilityProperty && spec.visibilityHidden),
    matches: (selector: string) => selector === ":modal" && !!spec.modal,
  };
  el.contains = (other: unknown) => other === el || (spec.holds ?? []).includes(other);
  return el;
}
function page(dialogs: Fake[], active?: (els: Record<string, unknown>[]) => unknown) {
  const els = dialogs.map(element);
  const document = {
    querySelectorAll: (selector: string) => selector.startsWith("dialog")
      ? els.filter((_, i) => dialogs[i].tagName === "dialog")
      : els.filter((_, i) => dialogs[i].tagName !== "dialog" && dialogs[i].attrs?.["aria-modal"] === "true"
        && ["dialog", "alertdialog"].includes(dialogs[i].attrs?.role ?? "")),
    get activeElement() { return active ? active(els) : null; },
  };
  return { els, run: (expression: string) => JSON.parse(JSON.stringify(vm.runInNewContext(expression, { document }))) };
}
const modal = (extra: Fake = {}): Fake => ({ ...extra, attrs: { role: "dialog", "aria-modal": "true", ...(extra.attrs ?? {}) } });

test("an aria-modal dialog is open, named by its label", () => {
  const { run } = page([modal({ attrs: { "aria-label": "Sign up" } })]);
  assert.deepEqual(run(DIALOG_AT_START_EXPRESSION), { open: true, name: "Sign up" });
});

test("a dialog that is not modal, or is not rendered, is not open", () => {
  assert.deepEqual(page([{ attrs: { role: "dialog" } }]).run(DIALOG_AT_START_EXPRESSION), { open: false, name: null });
  assert.deepEqual(page([modal({ visible: false })]).run(DIALOG_AT_START_EXPRESSION), { open: false, name: null });
  assert.deepEqual(page([modal({ hidden: true })]).run(DIALOG_AT_START_EXPRESSION), { open: false, name: null });
});

test("A11-1250: a `visibility: hidden` aria-modal drawer is not open; a native :modal counts whether it is drawn or not", () => {
  assert.deepEqual(page([modal({ visibilityHidden: true })]).run(DIALOG_AT_START_EXPRESSION), { open: false, name: null });
  const native = { tagName: "dialog", modal: true, visibilityHidden: true, attrs: { id: "signup" } };
  assert.deepEqual(page([native]).run(DIALOG_AT_START_EXPRESSION), { open: true, name: "signup" });
});

test("A11-819: an aria-modal element that is itself inert is not the open modal, and the live one after it is", () => {
  const drawer = modal({ inert: true, attrs: { "aria-label": "Closed drawer" } });
  const { run } = page([drawer, modal({ attrs: { "aria-label": "Cookies" } })]);
  assert.deepEqual(run(DIALOG_AT_START_EXPRESSION), { open: true, name: "Cookies" });
  assert.deepEqual(page([drawer]).run(DIALOG_AT_START_EXPRESSION), { open: false, name: null });
});

test("a :modal <dialog> is open, and a plain open <dialog> is not", () => {
  const named = { tagName: "dialog", modal: true, attrs: { id: "signup" } };
  assert.deepEqual(page([named]).run(DIALOG_AT_START_EXPRESSION), { open: true, name: "signup" });
  assert.deepEqual(page([{ tagName: "dialog", modal: false }]).run(DIALOG_AT_START_EXPRESSION), { open: false, name: null });
});

test("the name falls back from label to labelledby to id to tag, at most 80 characters", () => {
  const nameOf = (attrs: Record<string, string>) => (page([modal({ attrs })]).run(DIALOG_AT_START_EXPRESSION) as { name: string }).name;
  assert.equal(nameOf({ "aria-label": "A", "aria-labelledby": "B", id: "C" }), "A");
  assert.equal(nameOf({ "aria-labelledby": "B", id: "C" }), "B");
  assert.equal(nameOf({ id: "C" }), "C");
  assert.equal(nameOf({}), "div");
  assert.equal(nameOf({ "aria-label": "x".repeat(200) }).length, 80);
});

test("walkBeganInside is true inside the dialog, false outside it, and null with no dialog", () => {
  const outside = {};
  const inside = page([modal({ holds: [] })], (els) => els[0]);
  assert.equal(inside.run(WALK_BEGAN_INSIDE_EXPRESSION), true);
  assert.equal(page([modal()], () => outside).run(WALK_BEGAN_INSIDE_EXPRESSION), false);
  assert.equal(page([], () => outside).run(WALK_BEGAN_INSIDE_EXPRESSION), null);
  assert.equal(page([modal()], () => null).run(WALK_BEGAN_INSIDE_EXPRESSION), false);
});

test("readDialogAtStart reads an unreadable answer as null, never as no dialog", () => {
  assert.equal(readDialogAtStart(undefined), null);
  assert.equal(readDialogAtStart({ open: "yes" }), null);
  assert.deepEqual(readDialogAtStart({ open: false, name: "x" }), { open: false, name: null });
  assert.deepEqual(readDialogAtStart({ open: true, name: "x" }), { open: true, name: "x" });
});

/** The sealing decision over one dialog and the links outside it: `inert` says whether each outside link is inert. */
function sealedState(dialog: Fake, inert: boolean[], focus: "inside" | "body" = "body") {
  const el = element(dialog);
  const links = inert.map((is) => ({ closest: (s: string) => (s === "[inert]" && is ? {} : null) }));
  const body = { tagName: "BODY", getAttribute: () => null };
  const document = {
    body,
    activeElement: focus === "inside" ? el : body,
    querySelectorAll: (selector: string) => {
      if (selector.startsWith("a[href]")) return links;
      return (selector === "dialog") === (dialog.tagName === "dialog") ? [el] : [];
    },
  };
  return JSON.parse(JSON.stringify(vm.runInNewContext(SEALED_MODAL_STATE_EXPRESSION, { document })));
}

test("A11-819: a native modal seals; an aria-modal one seals only when every link outside it is inert", () => {
  const banner = modal({ attrs: { "aria-label": "Cookies" } });
  assert.equal(sealedState({ tagName: "dialog", modal: true }, [false]).sealed, true);
  assert.equal(sealedState(banner, [true, true]).sealed, true);
  assert.equal(sealedState(banner, [true, false]).sealed, false, "one live link: the page is read, not the dialog");
  assert.equal(sealedState(banner, []).sealed, false, "no link outside: nothing says it seals");
  assert.deepEqual(sealedState(banner, [true], "inside"), { sealed: true, inside: true, name: "Cookies", focused: "div Cookies" });
  assert.deepEqual(sealedState(banner, [true]), { sealed: true, inside: false, name: "Cookies", focused: "body" });
});
