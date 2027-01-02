/** What `last-line-nodes.ts` reads of a capture made with `ownTreeRecording`, and what it says of each line. */

/** NVDA's buffer as a key's script found it. `buffer` is JSON's `null` where a bound left it out. */
export type BufferState = { buffer?: number; offset?: number; error?: string };

export type Tree = { before?: BufferState; now?: BufferState; buffers?: { number: number; packed: string }[]; cut?: Record<string, number> };

export type Utterance = { phrase?: string; from?: { tree?: Tree }; afterStep?: number };

export type OwnRecord = { event: "ownNvdaRecord"; steps: { key: string; utterances?: Utterance[] }[]; late?: Utterance[] };

export type Mark = { event?: string };

export type Capture = { capture?: { diagnostics?: Mark[] }; diagnostics?: Mark[] };

export type Control = { role: string; tag: string; uniqueID: string };

export type Node = Control & { ancestors: Control[] };

/** Where in the buffer a line was read: the node, or why there is none. */
export type Place = { offset?: number; node: Node | null; why?: string };

/** `offset` and `node` are where the cursor stood as the line was said; `wentTo` is where its key left it. */
export type Line = Place & { key: string; step: number; line: string; wentTo: Place };

/** What the capture had said of its buffers by one line: each one's markup, and what the bounds had left out. */
export type Seen = { buffers: Map<number, string>; cut: Map<string, number> };

/** A control of the markup a test makes. */
export type TestElement = { id: number; role: string; tag: string; extra?: string };
