/**
 * A CONFIGURED-FORM CAPTURE PRESSES NOTHING DURING THE SWEEP — A11-596.
 *
 * The disclosure probe closes what it opens (A11-589), and `runConfiguredForm` looks for the configured fields
 * AFTER the sweep. So a configured capture that ran the probe would hide a field again before looking for it, and
 * the submit, task and toggle probes beside it would operate the form before it was filled. One line stops all of
 * that: `if (formState) return Promise.resolve();`, first in the sweep's `onFormField`. These tests pin that line,
 * that the sweep is handed that callback as it is, and that no probe or fill has a second way in.
 *
 * READ FROM THE SOURCE, because these functions are private to `capture-probes.ts`. It is the syntax tree that is
 * read, not the text: a comment is never mistaken for code, and an alias or a `.call` is still a use.
 *
 * NOT SEEN HERE: a new press written straight into the sweep with `nvda` itself.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

const PROBES_FILE = "capture-probes.ts";
const GUARD = "if (formState) return Promise.resolve();";
const PRESSES = "A11-596: a configured capture could then press controls during the sweep, and close a disclosure "
  + "again before `runConfiguredForm` looks for its fields.";
const OPERATES_EARLY = "A11-596: the form would then be operated outside the one pass that fills it first, after the sweep.";

const textOf = (file: string) => readFileSync(resolve(import.meta.dirname, file), "utf8");
const parse = (file: string, text = textOf(file)) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

const PROBES = parse(PROBES_FILE);
// `PROBES` itself and not a second parse of its file: `onlyUse` looks for a use among the nodes of one tree.
const PRODUCTION = [PROBES, ...readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== PROBES_FILE)
  .map((file) => parse(file))];

function nodesIn(root: ts.Node): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

function functionNamed(name: string, file = PROBES): ts.FunctionDeclaration {
  const found = nodesIn(file).filter(ts.isFunctionDeclaration).find((node) => node.name?.text === name);
  assert.ok(found, `${PROBES_FILE} has no function ${name}. ${PRESSES}`);
  return found;
}

/** Every mention of `name` in code other than its declaration: a call, an import, an alias, a `.call`. */
const usesOf = (name: string) => PRODUCTION.flatMap(nodesIn).filter((node): node is ts.Identifier =>
  ts.isIdentifier(node) && node.text === name && !ts.isFunctionDeclaration(node.parent));

function onlyUse(name: string, inside: ts.Node, message: string): ts.Identifier {
  const uses = usesOf(name);
  assert.equal(uses.length, 1, `${name} must be used in exactly one place, not ${uses.length}. ${message}`);
  assert.ok(nodesIn(inside).includes(uses[0]), `${name} is used somewhere unexpected. ${message}`);
  return uses[0];
}

/** Each object property called `property` inside the function, as written. */
const passedAs = (property: string, inFunction: string) => nodesIn(functionNamed(inFunction))
  .filter((node) => ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
  .filter((node) => node.name.getText() === property)
  .map((node) => node.getText());

function sweepCallback(file = PROBES): ts.ArrowFunction {
  const property = nodesIn(functionNamed("activationBudgetFor", file))
    .filter(ts.isPropertyAssignment)
    .find((node) => node.name.getText() === "onFormField");
  assert.ok(property && ts.isArrowFunction(property.initializer), `no onFormField callback found. ${PRESSES}`);
  return property.initializer;
}

function firstStatement(callback: ts.ArrowFunction): string | undefined {
  return ts.isBlock(callback.body) ? callback.body.statements[0]?.getText() : undefined;
}

function conditionAround(node: ts.Node): string | undefined {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isIfStatement(parent)) return parent.expression.getText();
  }
  return undefined;
}

/** Whether the object literal passes `name` on unchanged, as `{ name }`. */
const handsOn = (options: ts.Expression, name: string) => ts.isObjectLiteralExpression(options)
  && options.properties.some((property) => ts.isShorthandPropertyAssignment(property) && property.name.text === name);

test("the sweep's form-field callback returns for a configured form before it does anything else", () => {
  assert.equal(firstStatement(sweepCallback()), GUARD, `onFormField must begin with the guard. ${PRESSES}`);
  const budget = onlyUse("activationBudgetFor", functionNamed("navigateByStructure"), PRESSES);
  assert.ok(ts.isCallExpression(budget.parent) && handsOn(budget.parent.arguments[0], "formState"),
    `the budget is not given the capture's formState, so its guard never fires. ${PRESSES}`);
});

test("the sweep is handed no callback, and the press walk is handed that one as it is, with nothing wrapped around it", () => {
  const perItem = passedAs("onItem", "sweepEveryStructuralType").filter((written) => written !== "onItem: null");
  assert.deepEqual(perItem, [], "A11-808: the sweep only reads; a press there is read by every sweep after it");
  assert.deepEqual(passedAs("offer", "pressPass"), ["offer: activation.onFormField", "offer: activation.onFormField"], PRESSES);
  assert.deepEqual(passedAs("onItem", "walkFieldsToPress"), ["onItem: offer"], PRESSES);
});

test("no probe has another way in than the guarded callback", () => {
  onlyUse("operateControl", sweepCallback(), PRESSES);
  onlyUse("chooseProbe", functionNamed("operateControl"), PRESSES);
  for (const probe of ["probeDisclosure", "probeFormSubmit", "probeTaskButton", "probeToggle"]) {
    onlyUse(probe, functionNamed("chooseProbe"), PRESSES);
  }
});

test("the form is filled and submitted only by the configured pass, after the sweep", () => {
  const phases = functionNamed("navigateByStructure");
  const configured = onlyUse("runConfiguredForm", phases, OPERATES_EARLY);
  onlyUse("probeConfiguredForm", functionNamed("runConfiguredForm"), OPERATES_EARLY);
  onlyUse("fillFormState", functionNamed("probeConfiguredForm"), OPERATES_EARLY);
  assert.equal(conditionAround(configured), "formState && !site.ended() && pageTakesKeys(walk)", OPERATES_EARLY);
  assert.ok(onlyUse("runProbeSequence", phases, OPERATES_EARLY).pos < configured.pos, OPERATES_EARLY);
});

test("the matcher can see a callback that lost its guard", () => {
  const source = textOf(PROBES_FILE);
  // `ok` and not `notEqual`: a failing `notEqual` prints the whole file it compared.
  assert.ok(source.includes(GUARD), `there is no guard line to remove. ${PRESSES}`);
  const unguarded = source.replace(GUARD, "");
  assert.notEqual(firstStatement(sweepCallback(parse(PROBES_FILE, unguarded))), GUARD, PRESSES);
});
