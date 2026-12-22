// A speech event's strings as the phrase guidepup would have logged (A11-814, step 6).
import { describe, expect, test } from "@rstest/core";
import { spokenPhrase } from "./speech-text.ts";

describe("spokenPhrase", () => {
  test.each([
    ["strings joined as guidepup joins them", ["navigation landmark", "Main menu"], "navigation landmark, Main menu"],
    ["trimmed, runs of whitespace collapsed, empty strings dropped", ["  Skip   to  content ", ""], "Skip to content"],
    ["a silent sequence", [], ""],
  ])("%s", (_name, strings, phrase) => {
    expect(spokenPhrase(strings)).toBe(phrase);
  });
});
