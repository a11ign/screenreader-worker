/**
 * A focus read that degrades (A11-726). NVDA's `reportCurrentFocus` waits for a quiet speech channel, and on a page that keeps NVDA busy
 * (18116's blocked navigations) one read does not return in time. That is a fact about the stop, not a reason to lose the capture:
 * the stop is recorded as UNREAD, with the reason, and the walk goes on.
 *
 * The reader is injected, so a test drives this without NVDA. Pure of the NVDA side.
 */

export type FocusRead = { phrase: string; unread: null } | { phrase: null; unread: string };

/**
 * Read once through `read`, retrying a throw `attempts - 1` more times. When every attempt throws, returns the last error's message as
 * `unread` instead of throwing. An empty answer is a read (silence is an answer); a failed read is never turned into `""`
 * (that would say "this control announces nothing", a finding against the page, from a measurement not made: ADR 0021).
 */
export async function readFocusOrUnread(
  read: () => Promise<string>,
  { attempts, onRetry }: { attempts: number; onRetry?: (attempt: number, reason: string) => void },
): Promise<FocusRead> {
  const total = Math.max(1, attempts);
  let reason = "";
  for (let attempt = 1; attempt <= total; attempt += 1) {
    try {
      return { phrase: await read(), unread: null };
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
      if (attempt < total) onRetry?.(attempt, reason);
    }
  }
  return { phrase: null, unread: reason };
}
