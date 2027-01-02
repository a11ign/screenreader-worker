/** The shapes of `capture-window.ts` and `capture-window-devtools.ts` (A11-1262). */

export type Size = { innerWidth: number; innerHeight: number };

export type RestedSize = Size & { limitReached: boolean };

/** What the sizing asks of the browser, so its order can be tested without one. */
export type SizingWindow = {
  /** Is the window on a holding page that an earlier call saw come to rest? */
  isAtRest: () => Promise<boolean>;
  /** Keep that with the holding page's document, which ends it. */
  noteAtRest: () => Promise<void>;
  state: () => Promise<string>;
  maximize: () => Promise<void>;
  size: () => Promise<Size>;
  /** Navigate to the holding page, resolving once it is the loaded document. */
  hold: () => Promise<void>;
  rest: () => Promise<RestedSize>;
  close: () => void;
};

export type OpenSizingWindow = () => Promise<SizingWindow>;

/** What the `windowSized` mark holds, less `tookMs`. */
export type Sized = Record<string, unknown>;

export type Diag = { mark: (event: string, detail?: Record<string, unknown>) => void };

/** One diagnostics entry, or one viewport reading. */
export type Mark = { event?: string; [key: string]: unknown };

/** What `navigationOutcome` answers, as a test stands it in. */
export type NavigationEntry = { url: string; status: number; responseEnd: number };

export type Comparison = { between: "opening and start" | "start and end"; from: Mark | undefined; to: Mark };

/** A DevTools socket with its calls numbered and its replies matched. */
export type Connection = {
  send: (method: string, parameters?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  close: () => void;
};

export type Reply = {
  id?: number;
  result?: { windowId?: unknown; bounds?: { windowState?: string }; result?: { value?: unknown } } & Record<string, unknown>;
  error?: { message?: string };
};

export type Waiting = Map<number, (reply: Reply) => void>;

export type Call = { waiting: Waiting; id: number; method: string };

/** The two sockets the sizing needs, and the window they are about. */
export type SizingSockets = { browser: Connection; tab: Connection; windowId: unknown };

export type PageTargetToSize = { id?: string; webSocketDebuggerUrl: string };

export type BrowserVersion = { webSocketDebuggerUrl: string };
