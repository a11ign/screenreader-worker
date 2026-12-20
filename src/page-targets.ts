/**
 * The tabs open when NVDA named the page (A11-752): a diagnostic that says why a second tab was open. It never
 * gates or closes anything, and never throws.
 */
import { endpoint } from "./browser-session.ts";
import { errorText } from "./error-text.ts";

const MAX_LISTED = 10;

export type PageTargets =
  | { count: number; targets: { url: string; attached: boolean }[] }
  | { unreadable: string };

export async function readPageTargets(
  { fetchImpl = fetch, timeoutMs = 3_000 }: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<PageTargets> {
  try {
    const listed = await fetchImpl(endpoint("/json/list"), { signal: AbortSignal.timeout(timeoutMs) });
    if (!listed.ok) return { unreadable: `CDP /json/list returned HTTP ${listed.status}` };
    const all: { type?: string; url?: string; webSocketDebuggerUrl?: string }[] = await listed.json();
    const pages = all.filter((t) => t.type === "page" && !t.url?.startsWith("devtools://"));
    return {
      count: pages.length,
      // A target another client holds is listed without a webSocketDebuggerUrl.
      targets: pages.slice(0, MAX_LISTED).map((t) => ({ url: t.url ?? "", attached: typeof t.webSocketDebuggerUrl !== "string" })),
    };
  } catch (error) {
    return { unreadable: errorText(error) };
  }
}
