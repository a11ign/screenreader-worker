/** The shapes `focused-identity.test.ts` stands in for DevTools with. Types only. */

/** What a socket answers a command with. */
export type Reply = (method: string, parameters: { expression?: string }) => unknown;

/** How a socket behaves: `opens: "never"` neither opens nor fails. `listed` is a frame's entry in the target list. */
export type FrameStub = { opens?: boolean | "never"; reply?: Reply; delayMs?: number; listed?: unknown };

/** The page's socket, and `frame`, how one on a frame's target behaves. */
export type SocketStubs = FrameStub & { frame?: FrameStub };

export type Listener = (event: unknown) => void;
