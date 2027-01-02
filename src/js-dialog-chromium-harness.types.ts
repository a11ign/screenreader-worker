/** What `Input.dispatchKeyEvent` is asked, as far as a test reads it. */
export type KeyEvent = { type: string };

/** The walk's wait for the dialog the page opens. */
export type DialogWait = () => Promise<void>;
