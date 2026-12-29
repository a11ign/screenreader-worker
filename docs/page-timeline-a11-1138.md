# The page timeline (A11-1138)

Two readers can differ on a page because of something the page did: a one-time Tab listener ran, a counter started, a video
was at another place. A capture asked with `"pageTimeline": true` also records what the page did, on the clock the
capture's keys use (`sentAtEpochMs`). It is **for finding causes only** and never part of a production capture: it is off
unless the request says `true`, nothing in the CLI or the Action sends it, and the record says `measuringOnly: true`. It is
refused with a 400 when it is not a boolean, and beside `auth`, whose keys would hold a password.

Both readers use one browser start, so one recorder serves both. `fleet capture submit --body-json` passes the field on.

## Where it is

One mark in the capture's `diagnostics`, `"event": "pageTimeline"`, beside `ownNvdaRecord`. A capture that fails in the
worker's own steps keeps it; one the worker abandons (the hard timeout) answers before it is written, and one whose
browser was ended holds only what had already arrived, which the mark's `error` says. To print it beside a unit, take the
`entries` whose `atEpochMs` falls between that unit's `sentAtEpochMs` and the next one's.

## The record

| Field | Meaning |
|---|---|
| `version` | `1` |
| `startedAtEpochMs`, `endedAtEpochMs` | when the recorder started and finished, on the worker's clock |
| `clock` | `startOffsetMs`, `endOffsetMs`: epoch ms minus trace ms, measured at both ends; `driftMs`: their difference, spread over the entries |
| `cost` | `startMs` to start, `listMs` in listing listeners and watching elements, `readMs` to read at the end, `traceBufferPercent` |
| `dropped` | what a bound left out: `entries` and `bytes` by kind, `elementsNotWatched`, and `lostFromEpochMs` |
| `quiet` | `timers` and `frames` that changed nothing: counted, not listed |
| `unseen` | what this way of recording cannot see, in words |
| `error` | why the record is partial, or `null`. A recorder that cannot start or read never fails a capture |
| `entries` | in order of time |

Every entry has `atEpochMs`, `kind`, `node` and `cause`: the index of the entry it happened inside, or `null`.

| `kind` | Also has |
|---|---|
| `key` | `type` (`keydown`, `keyup`), `key`, `code`, `isTrusted`, `defaultPrevented` (`null` if not read), `by` |
| `focus` | `type` (`focusin`, or `focusout` to nowhere with `node: null`), `by`, `place` |
| `listener` | `type` (the event it ran for), `place`, `once` (`null` if not known), `by` |
| `media` | `type` (`play`, `pause`, `seek`), `clock` (`currentTime`, s), `by`, `place` |
| `timer`, `frame` | `by`, `place`; listed only when something is its effect |
| `scroll` | `x`, `y` |
| `inView` | an element that came into view |
| `change` | `type` (`inserted`, `removed`, `text`, `style`, `attribute`, `state`, `scrolled`), `attribute` (its name, never its value), `place`, `by` |
| `pointer` | `type`, `isTrusted`, `x`, `y` (screen), `afterScroll` when the browser made it after a scroll |

A **node** is `{ tag, id, classes, role }`, each cut at 80 characters: never its text, name, value or `href`. `role` is the
`role` attribute, and is `null` on a `change`, whose node the trace names. A **place** is `{ url, line, column, function }`,
counted from 1. **`by`** is `page`, `browser` or `worker`: the worker's own probes run scripts with no URL (so does a
page's `eval`).

## Example

A Tab brought the focus to `#second`; then `m` ran the page's listener, which moved the focus to `#third`.

```json
[
  { "kind": "key", "type": "keydown", "key": "m", "code": "KeyM", "isTrusted": true, "defaultPrevented": false, "by": "browser",
    "node": { "tag": "button", "id": "second", "classes": null, "role": null }, "atEpochMs": 1798582400608.2, "cause": null },
  { "kind": "listener", "type": "keydown", "once": false, "by": "page", "atEpochMs": 1798582400608.9, "cause": 0,
    "place": { "url": "http://127.0.0.1/focus.html", "line": 6, "column": 80, "function": "moveOn" },
    "node": { "tag": "button", "id": "second", "classes": null, "role": null } },
  { "kind": "focus", "type": "focusin", "isTrusted": true, "by": "page", "atEpochMs": 1798582400609.4, "cause": 1,
    "place": { "url": "http://127.0.0.1/focus.html", "line": 7, "column": 61, "function": "moveOn" },
    "node": { "tag": "button", "id": "third", "classes": null, "role": null } }
]
```

## How each thing is taken, and why

Chromium's trace (`Tracing`) is used wherever it says the thing, because it changes nothing in the page. It is joined with
the `Media` domain and with a small script in an isolated world, whose globals the page cannot reach.

The script reports with `console.timeStamp`, which writes into the trace. A binding would need `Runtime.enable`, which a
page can detect by having an error formatted. Each report is then on the trace's clock and sits inside the event it is
about. The script listens on `window` only, capturing and passive: a listener on an element makes assistive technology
call it clickable. It has no `MutationObserver`: one in an isolated world changes the order of the page's own microtasks.

| Thing | Way | Why |
|---|---|---|
| Keys | trace for time, `key`, `code`; the script for `isTrusted`, target, `defaultPrevented` | the trace has none of the last three. `defaultPrevented` is read at a later event or at the end, when every listener has run |
| Focus | trace for whether a script made it, and its line; the script for the target | `focusin` has a stack only when a script made it |
| Listeners | trace (`FunctionCall`); `DOMDebugger.getEventListeners` on `window` and the document for one-time ones | the trace does not say `once`. They are listed at the capture's marks, never between the keys of a walk |
| Media | `Media` for play, pause, seek; trace for what asked; the script for the element and its clock | `Media` names no element and no script |
| Timers, frames, scrolling, changes, view | trace; a DevTools-only style rule for attributes that draw nothing; an `IntersectionObserver` for view | a rule naming an attribute makes Chromium put its change in the trace, with the script's line. The page's `styleSheets` do not hold it |
| Pointer | the script for type, target, position; the trace for listeners | the browser makes boundary events after a scroll, before the `scroll` event, and the trace does not name them as such |

## Bounds

Chromium's trace buffer is 200 MB, `recordUntilFull`. The record holds at most 20,000 entries and 4 MB; keys, focus, media
and listeners are kept first. At most 2,000 elements of a document are watched for coming into view. What the two record
bounds leave out is counted by kind. If Chromium's own buffer fills, `lostFromEpochMs` says from when events are missing;
Chromium does not say how many.

## What it cannot see

- **A listener of an event a script made** (`focus()`, `click()`, `dispatchEvent`): the trace names only the calls the
  browser made itself. The entry of the script that made the event is there, and a `play()` or a change from inside such a
  listener is placed at that script, or at its own line where the trace has a stack.
- Frames in another process and closed shadow roots.
- What ran before the recorder started, and a change made before the document was first styled.
- An attribute that draws nothing and is not one a screen reader reads.
- A place inside a library such as jQuery is the library's, not that of the code that called it.

## In the logs

The worker logs one line, numbers only (`pageTimeline: N entries, D dropped, M ms`). No entry, node or address is logged,
and nothing goes to Grafana. Script addresses stay in the capture's record, as the page's own address already does.
