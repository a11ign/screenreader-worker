import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { pageTitleFromWindowTitle } from "./window-title.ts";

test("a second tab, a profile and Edge's zero-width space are all window words", () => {
  assert.equal(pageTitleFromWindowTitle("Space and 1 more page - Profile 1 - Microsoft\u200b Edge"), "Space");
});

test("the profile and browser forms", () => {
  assert.equal(pageTitleFromWindowTitle("Space - Profile 1 - Microsoft Edge"), "Space");
  assert.equal(pageTitleFromWindowTitle("Space - Microsoft Edge"), "Space");
  assert.equal(pageTitleFromWindowTitle("Space - Google Chrome"), "Space");
  assert.equal(pageTitleFromWindowTitle("Space and 2 more pages - Google Chrome"), "Space");
});

test("a title without the browser's name has no page title", () => {
  assert.equal(pageTitleFromWindowTitle("Edge and 2 more pages - a guide"), null);
  assert.equal(pageTitleFromWindowTitle("No search results"), null);
  assert.equal(pageTitleFromWindowTitle("Taskbar"), null);
});

test("a page's own 'and 2 more pages' mid-title is kept", () => {
  assert.equal(pageTitleFromWindowTitle("Cats and 2 more pages of dogs - Microsoft Edge"), "Cats and 2 more pages of dogs");
});
