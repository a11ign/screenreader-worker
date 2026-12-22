/**
 * A speech event as the phrase guidepup would have logged, so the evidence lists keep their present shape (A11-814).
 *
 * guidepup joins the sequence's strings with ", ", each trimmed and its runs of whitespace collapsed. The protocol's
 * `text` joins them with a space, which cannot be taken apart again, so the strings are read from `raw`: the Python
 * `repr` of the sequence. A command's own strings (`LangChangeCommand ('en_GB')`) sit inside its brackets, not among
 * the sequence's. NVDA drops empty strings before the speech is queued, so they are dropped here too.
 */

const SIMPLE_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t" };
const HEX_DIGITS: Record<string, number> = { x: 2, u: 4, U: 8 };

/** The string literal that opens at `start`, and the index just past its closing quote. */
function readString(raw: string, start: number): { value: string; end: number } {
  const quote = raw[start];
  let value = "";
  let at = start + 1;
  while (at < raw.length && raw[at] !== quote) {
    if (raw[at] !== "\\") {
      value += raw[at++];
      continue;
    }
    const escape = raw[at + 1] ?? "";
    const digits = HEX_DIGITS[escape];
    if (digits) {
      value += String.fromCodePoint(Number.parseInt(raw.slice(at + 2, at + 2 + digits), 16));
      at += 2 + digits;
    } else {
      value += SIMPLE_ESCAPES[escape] ?? escape;
      at += 2;
    }
  }
  return { value, end: at + 1 };
}

/** The strings that are items of the list itself. */
export function sequenceStrings(raw: string): string[] {
  const strings: string[] = [];
  let depth = 0;
  let at = 0;
  while (at < raw.length) {
    const character = raw[at] as string;
    if (character === "'" || character === "\"") {
      const { value, end } = readString(raw, at);
      if (depth === 1) strings.push(value);
      at = end;
      continue;
    }
    if ("[({<".includes(character)) depth += 1;
    else if ("])}>".includes(character)) depth -= 1;
    at += 1;
  }
  return strings;
}

export function spokenPhrase(raw: string): string {
  return sequenceStrings(raw).filter(Boolean).map((part) => part.trim().replaceAll(/\s\s+/g, " ")).join(", ");
}
