# The "Restore pages" window over a capture (A11-910)

Exam 7 (`fj-20261223T102139Z-2611ce`, worker 0.30.0) lost 18 captures on a11y-worker-8 and a11y-worker-12: NVDA's
title was `Restore pages`, not the page's.

## Measured on a11y-worker-8, 2026-12-23 (Edge 156.0.4314.42)

A scratch copy of the box's capture profile (`exit_type: Crashed`), with the page-state stores deleted as a clean
start deletes them, launched with the worker's arguments, `--remote-debugging-port` and `--app=about:blank`, in the
interactive session. The capture profile itself was only read. Visible windows were listed 20 s after each launch.

| Case | Launch | Restore window | `exit_type` after |
| --- | --- | --- | --- |
| 1 | the arguments of worker 0.30.0 (`--disable-session-crashed-bubble`) | **opens** | `Crashed` |
| 2 | `--hide-crash-restore-bubble` in its place | none | `Crashed` |
| 3 | 0.30.0's arguments, `exit_type` set to `Normal` first | none | `Normal` |
| 4 | case 1, closed with `taskkill` without `/f` | **opens** | `Crashed` |

The window is a top-level window of class `Chrome_WidgetWin_1`, titled `Restore pages`, owned by the browser window,
and it does not take the foreground.

The same four cases with `--app=<a file URL>` opened no window in any case. That launch's window was titled with the
page's title alone; `--app=about:blank` gave `New tab - Profile 1 - Microsoft Edge`. A scratch profile made by one
forced end, with no copy of the capture profile, was tried only with a file URL, so it says nothing.

One real capture on the box (`fj-20261223T114607Z-1f4ab2`, worker 0.30.0) had the `Restore pages` window open from its
start, and NVDA named the page. So the window can be there without NVDA naming it.

## The cause

The profiles on the two boxes are stuck at `Crashed`. A clean close leaves it (case 4), so one bad exit repeats on
every later launch until the offer is dismissed, which no capture does.

## Why the other boxes did not show it

Read with no `msedge` running, the other nine (a11y-worker-6, 7, 9, 10, 11, 13, 14, 15 and 16) held
`exit_type: Normal`, so they were not offered a restore. a11y-worker-8 and 12 held `Crashed`. A box with Edge running
always says `Crashed`. These readings were taken about an hour after exam 7, not during it.

**Not known:** what ended a browser badly on the two boxes the first time. **A guess:** NVDA names the window only
when its title is asked while the offer has its attention, which is why the two boxes showed it on most captures and
not all.

## What the worker does

- Writes `exit_type: Normal` into `Default/Preferences` in each clean start, before its launch (`browserExitState`
  mark). A launch that reuses the browser has no clean start and relies on the switch.
- Launches with `--hide-crash-restore-bubble`.
- Refuses at the start, as `foreign-window`, when a browser window that is not the page's is in front, or NVDA's title
  is such a window's (`browserWindowAtStart` mark).

The window list the refusal reads (`browserWindowsScript`) was run on a11y-worker-8 against case 1 and case 2: it
listed `Restore pages` and the browser window in case 1, and the browser window alone in case 2.

**Unchecked live:** the released worker itself on a box whose Edge was ended by force. That is the ticket's after-merge
line.
