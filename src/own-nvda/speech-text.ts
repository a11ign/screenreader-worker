/**
 * A speech event's strings as the phrase guidepup would have logged, so the evidence lists keep their present shape (A11-814).
 *
 * The strings are the protocol's `strings`: the sequence as NVDA queued it, after its symbol level and speech dictionaries
 * ("U.S." is queued as "U dot S."), which is what NVDA Remote sends guidepup. guidepup joins them with ", ", each trimmed and
 * its runs of whitespace collapsed.
 */
export function spokenPhrase(strings: readonly string[]): string {
  return strings.filter(Boolean).map((part) => part.trim().replaceAll(/\s\s+/g, " ")).join(", ");
}
