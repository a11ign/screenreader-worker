/**
 * The listeners a document has (A11-1138), so that a one-time one can be said as such: the trace does not say it.
 *
 * Listing a node makes Chromium COMPILE its inline `on*` handlers that have not run, which can raise an `error` or a
 * `securitypolicyviolation` the page hears. So a node with such an attribute is never listed, and nor is the whole tree at
 * once where one has it. `DOM.getDocument` reads the attributes and runs nothing.
 */
import type { Devtools } from "./devtools.ts";
import type { Listed } from "./join.ts";

const GROUP = "a11yPageTimeline";
const ELEMENT = 1;
const AT_ONCE = 50;

type Node = {
  nodeType: number; nodeName: string; backendNodeId: number; attributes?: string[];
  children?: Node[]; shadowRoots?: Node[]; contentDocument?: Node;
};

const hasHandler = ({ attributes = [] }: Node) => attributes.some((name, index) => index % 2 === 0 && name.startsWith("on"));

function elementsOf(root: Node): Node[] {
  const found: Node[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === ELEMENT) found.push(node);
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) walk(child);
    if (node.contentDocument) walk(node.contentDocument);
  };
  walk(root);
  return found;
}

async function listOne(session: Devtools, objectId: string, deep: boolean, found: (listener: Listed) => void) {
  const { listeners } = await session.send("DOMDebugger.getEventListeners", { objectId, ...(deep ? { depth: -1, pierce: true } : {}) });
  for (const { scriptId, lineNumber, columnNumber, type, once } of listeners) found({ scriptId, lineNumber, columnNumber, type, once });
}

async function evaluated(session: Devtools, expression: string): Promise<string> {
  const { result } = await session.send("Runtime.evaluate", { expression, objectGroup: GROUP });
  return result.objectId;
}

/** The elements with no inline handler, one at a time, at most `limit` of them. */
async function listElements(session: Devtools, elements: Node[], found: (listener: Listed) => void) {
  for (let from = 0; from < elements.length; from += AT_ONCE) {
    await Promise.all(elements.slice(from, from + AT_ONCE).map(async ({ backendNodeId }) => {
      // An element may go while it is asked; the others are still asked.
      try {
        const { object } = await session.send("DOM.resolveNode", { backendNodeId, objectGroup: GROUP });
        await listOne(session, object.objectId, false, found);
      } catch { /* gone */ }
    }));
  }
}

/** Every listener on the window and in the document that can be listed without running page code. */
export async function listListeners(session: Devtools, limit: number, found: (listener: Listed) => void) {
  const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true });
  const elements = elementsOf(root);
  const inline = elements.some(hasHandler);
  // `<body onerror>` and `<frameset onload>` are handlers of the window.
  if (!elements.some((node) => (node.nodeName === "BODY" || node.nodeName === "FRAMESET") && hasHandler(node))) {
    await listOne(session, await evaluated(session, "window"), false, found);
  }
  await listOne(session, await evaluated(session, "document"), !inline, found);
  if (inline) await listElements(session, elements.filter((node) => !hasHandler(node)).slice(0, limit), found);
  await session.send("Runtime.releaseObjectGroup", { objectGroup: GROUP });
}
