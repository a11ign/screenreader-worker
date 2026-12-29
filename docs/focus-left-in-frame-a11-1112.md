# A focus left in a frame: the way back to browse mode (A11-1112)

After the dialog probe on 18182, NVDA's focus was the document of a frame, NVDA had no browse-mode buffer for it, and
the capture failed `browse-mode-not-proven`. Read on the boxes on 2026-12-29.

## Versions

- `@a11ign/screenreader-worker` 0.38.1, worker code `01bd33646d931c83` (trial core `a391f501606c`).
- NVDA 2026.3.2, Edge 156.0.4314.42, Windows build 26300.9711.
- Our add-on: `nvda-speech-stream` run 52333225670 (`ff2fd97a`), on `a11y-worker-11`. guidepup on `a11y-worker-12`.

## What each way did

Our reader, 18182, one capture each. The generated `frame.html` does not show the fault (see below).

| Way | Job | After the dialog probe |
|---|---|---|
| Leave the frame (`restoreTopDocumentFocus`, no key) | `fj-20261229T045845Z-3b095a` | NVDA in browse mode at the second ask. First line read: `graphic, U dot S. flag`, the page's |
| NVDA+Space on the frame's focus object | `fj-20261229T045850Z-26e5c5` | No speech for the key, no mode at three asks, `browse-mode-not-proven` |

The second way used a request field, `browseModeWayBack: "toggle"`, that 0.38.1 carried for this reading only. It is
removed again. So the order stays: the frame is left first.

## The proof

Every restore was proven and no capture failed.

| Page | Our reader | guidepup |
|---|---|---|
| `frame.html`, 3 captures | `fj-20261229T050831Z-19ec0e` | `fj-20261229T051310Z-2f33c7` |
| `tab-bar.html`, 3 captures | the same job | the same job |
| 18182, 3 captures | `-045845Z-3b095a`, `-050836Z-0f7747`, `-050848Z-144728` | `-051317Z-002cd7`, `-051329Z-2f0f93`, `-051342Z-228eb8` |

## Time on a page where the walk reaches the browser's tab bar

`tab-bar.html`, guidepup, three captures. 0.37.4 (`fj-20261229T035046Z-00a672`) against 0.38.1:

- The dialog restore is the same: one ask, `anchorToTop`, about 3.9 s.
- From the end of `focusContext` to the end of its restore: 2.2 to 2.8 s before, 6.5 to 7.6 s after. Before, that probe
  only anchored and the keyboard stayed outside the page. Now the page is brought to the front and browse mode proven.

## Why, in NVDA 2026.3.2's source

- `api.py` `setFocusObject` sets the focus object's `treeInterceptor` from what it finds at that moment, or to `None`.
- `NVDAObjects/__init__.py` `_get_treeInterceptor` keeps that answer for as long as the object is the focus, so a new
  focus event is what makes NVDA look again. Leaving the frame gives it one.
- `globalCommands.py` `script_toggleVirtualBufferPassThrough` acts on the focus or an ancestor that has a
  `treeInterceptorClass`. On the box it gave no mode here. Why was not traced.

The generated `frame.html`, with the frame focused before the page's `load` event, at it and 50 ms after it, was proven
in browse mode at the first ask on 0.37.4 with guidepup (`fj-20261229T035046Z-00a672`, `fj-20261229T040743Z-3748f0`).
The repository holds the `load` variant only; the other two were served for those runs.
18182 is the only box test of the fault.
