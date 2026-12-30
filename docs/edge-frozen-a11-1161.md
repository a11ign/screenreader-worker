# A frozen Edge: `edge-frozen` and the `edgeFrozen` mark (A11-1161)

A browser is **frozen** when its process runs and its DevTools port is silent. A browser that has **crashed** or is **lost** keeps the
meaning `browser-ends-in-capture-a11-1151.md` gives it, except that a frozen one is no longer told as lost.

A watch beside each attempt asks `/json/list` every 3 s. After 45 s with no answer to one question it looks at Edge's window thread once
(at most 5 s; a silence counts once the port has answered, in this attempt or when the Edge was prepared ahead of it), writes the mark and fails the attempt as `edge-frozen`. The worker stops NVDA, ends Edge, waits up to 30 s for the failed
attempt to stop, and takes the capture again if the budget allows. The mark is in `earlierAttempts[0].diagnostics` after a retry that
succeeded, and in `diagnostics` otherwise. Grafana gets one `edge-frozen` line per freeze, with the reader.

A fault with another cause (`renderer-over-limit`, `hard-timeout`) keeps its own code, with the mark beside it.

## The mark

```json
{ "event": "edgeFrozen", "silentMs": 45003,
  "look": { "ok": true, "ms": 900, "hung": true, "cycle": false, "endsAt": "nvda",
    "chain": [ { "kind": "thread", "status": "blocked", "process": "msedge" }, { "kind": "send-message", "status": "blocked" },
               { "kind": "thread", "status": "running", "process": "nvda" } ] },
  "openCalls": { "count": 1, "first": [ { "method": "Page.navigate", "sentMsAgo": 46000, "waiting": false } ] },
  "nvda": { "found": true, "frozenSeconds": 45.2, "threads": [ { "name": "MainThread", "frames": [ "core.pyc:1028 main" ] } ] } }
```

(An example of the shape, not a reading.)

* `hung`: what `IsHungAppWindow` says. It does not decide the outcome.
* `chain`: Windows' wait chain from the window's thread, at most 16 links.
* `endsAt`: the process of the last thread beyond Edge's own waiting one, or `null` when Windows names none. **`null` clears nobody**: the
  wait chain does not follow every kind of wait, a plain event for one.
* `openCalls`: the DevTools calls with no reply, the 20 oldest, methods only. `waiting: false` is one the worker had stopped waiting for.
* `nvda`: where NVDA's own threads were, when it stood still too. NVDA's watchdog logs a stack of every thread 15 s after its main thread
  stops, and again every 15 s; the last one in `nvda.log` is read at the verdict. Our reader starts NVDA with its log at INFO; guidepup's
  NVDA takes the level from its own `nvda.ini`. Module, line and function only, the 30
  innermost frames of each thread. `{ "found": false, "reason": … }` is `not-frozen` (the log tells of no freeze: the
  watchdog sees only what runs inside a core pump), `log-off` (the configuration turned the log off, so nothing is known), `no-log` or `unreadable`.
* A look that failed is `{ "ok": false, "ms": …, "reason": … }`, with `timed-out`, `no-window`, `not-windows`, `failed` or `unreadable`.

At start the worker runs the look once against no window and logs `edge thread look: ready, N ms`, or why not.

## Link kinds

| `kind` | The thread before it waits for |
| --- | --- |
| `thread` | (a thread itself, with its process) |
| `send-message` | another thread to handle a window message it sent |
| `critical-section`, `mutex` | a lock |
| `alpc` | a reply on a local inter-process port |
| `com`, `com-activation` | a COM call, or a COM server to start |
| `thread-wait`, `process-wait` | a thread or a process to end |
| `socket-io`, `smb-io` | input or output |
| `unknown` | something Windows does not name |
