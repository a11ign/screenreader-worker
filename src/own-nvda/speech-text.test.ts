// A speech event's `raw` as the phrase guidepup would have logged (A11-814, step 6).
import { describe, expect, test } from "@rstest/core";
import { sequenceStrings, spokenPhrase } from "./speech-text.ts";

describe("spokenPhrase", () => {
  test.each([
    ["strings joined as guidepup joins them", "['navigation landmark', 'Main menu']", "navigation landmark, Main menu"],
    ["a command's own string is not spoken", "[LangChangeCommand ('en_GB'), 'Home', PitchCommand(multiplier=1.5), 'link']", "Home, link"],
    ["either quote, and escapes", String.raw`["it's", 'a \'b\' \\ c', 'tab\there', 'soft\xadhyphen', '\U0001f600']`, "it's, a 'b' \\ c, tab\there, soft\u00adhyphen, \u{1f600}"],
    ["trimmed, runs of whitespace collapsed, empty strings dropped", "['  Skip   to  content ', '']", "Skip to content"],
    ["a silent sequence", "[]", ""],
    ["brackets and commas inside a string", "['a], (b', 'c']", "a], (b, c"],
  ])("%s", (_name, raw, phrase) => {
    expect(spokenPhrase(raw)).toBe(phrase);
  });

  test("a string nested in a command's list is not an item of the sequence", () => {
    expect(sequenceStrings("[CallbackCommand(names=['x']), 'y']")).toEqual(["y"]);
  });
});
