/**
 * The request's `pageTimeline` (A11-1138). Off unless it says `true`, and refused beside `auth`: a timeline of a login
 * would hold the keys of a password.
 */
export function pageTimelineOptionFor(parsed: { pageTimeline?: unknown; auth?: unknown }): { pageTimeline?: true } {
  const value = parsed.pageTimeline;
  if (value === undefined || value === false) return {};
  if (value !== true) throw new Error(`pageTimeline is true or false, got ${JSON.stringify(value)}`);
  if (parsed.auth !== undefined) {
    throw new Error("pageTimeline cannot be combined with auth: it would record the keys of the sign-in");
  }
  return { pageTimeline: true };
}
