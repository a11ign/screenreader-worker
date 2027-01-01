# The Tab walk's start after a reload, measured on a box (A11-1220, step 2)

Step 1 (pull request 304) made a walk after a reload confirm its start. This is the check of that on a fleet box, and what the records show of the cause.

## Result

All 4 captures of development page 18662 that were made reloaded before the walk, confirmed their start, began at the top and walked 150 distinct stops. In each of the 4 the first try landed in the middle of the page. **Why the reader's cursor is not at the top after the first cursor key is not found.**

## Before the change

Captures of 18662 under `~/.local/share/a11ign/fleet-records`, re-read on 2027-01-01.

| Captures of 18662 | Reader | First stop | Distinct of 150 |
|---|---|---|---|
| 23 without a reload (since 27 December) | both | `Hello Fresh` | 150 |
| 28 Dec 06:04, reload | guidepup | `Email`, an edit field | 34 |
| 29 Dec 09:01, reload | guidepup | `California Supply Chains Act`, in the footer | 27 |
| 29 Dec 13:29, reload | guidepup | `google-play-badge`, in the footer | 10 |
| 30 Dec 18:22, reload | guidepup | `google-play-badge` | 10 |
| 28 Dec 06:15, reload | own | the document itself | 150 |
| 30 Dec 16:47, reload | own | `Skip to main content` | 150 |

## The browser alone

The worker's `FOCUS_RESET_EXPRESSION` on 18662 in headless Chromium 159.0.8154.6, with focus on a button of the welcome dialog: Tab went to `Skip to main content`, then `HelloFresh`, in 3 of 3 tries. The DevTools accessibility tree held 39 links and 235 headings both with focus in the dialog and out of it. That is not what Windows gives NVDA, and the boxes run Edge, not this build.

## The run

Box `a11y-worker-8`, 2027-01-01, trial of `@a11ign/screenreader-worker` 0.46.3 (code `d243418439e42c3b`, capture protocol 69, core `e72b5ccb`). The box was put back on the manifest and read back at 03:35Z.

### Smoke

Job `fj-20270101T025220Z-32f7fb`, pages 18100 and 18114, frozen mode. Both `done`, no `reportFocus timed out` and no `NVDA read ""`. `a11ign-gate-report` (screenreader-fleet 0.18.0) against the 0.46.0 gate, `fj-20261231T072124Z-2cdeb7`:

```text
captures                 2   baseline   129
failed                   0   baseline     1
withStructure            2   baseline   129
allSweepsSkipped         0   baseline     0
emptyWithStructure       0   baseline     0
dialogAtStart            1   baseline    14
walk endings         {"left-page":1,"cap":1}
baseline endings     {"left-page":72,"stalled":28,"cap":28,"none":1}
CORRECTNESS: ok
```

### Page 18662, guidepup

Every row: `walkStartReload.reloaded: true`, `startConfirmed.confirmed: true`, 150 distinct of 150, `loop: null`. "Before" is the count of tab stops before the landing element.

| Job | Count at load, at walk | Try 1 landed (before) | Tries | First stop of the walk |
|---|---|---|---|---|
| `fj-20270101T025226Z-34fe1c` | 175, 401 | `Recipe Directory` (275) | 3 | `Hello Fresh` |
| `fj-20270101T025239Z-3e087e` | 185, 401 | `Email`, edit (269) | 2 | `Skip to main content` |
| `fj-20270101T025253Z-36660e` | 175, 401 | `Email`, edit (269) | 2 | `Skip to main content` |
| `fj-20270101T025307Z-36c45a` | 188, 401 | `Recipes` (273) | 3 | `Hello Fresh` |

Six captures were submitted, one job each. The stop rule was met after the third; the fourth was already on the box and was kept, and the other two were cancelled.

### The fixture

`src/fixtures/walk-start/late-content-and-trap.html`, served from the agents host. All 5 reloaded (18, then 178), confirmed, and walked 150 distinct stops.

| Job | Reader | Tries | First stop |
|---|---|---|---|
| `fj-20270101T025347Z-09c93e` | guidepup | 1 | `Skip to main content` |
| `fj-20270101T025400Z-3e1926` | guidepup | 1 | `Skip to main content` |
| `fj-20270101T025414Z-039b21` | guidepup | 1 | `Skip to main content` |
| `fj-20270101T025427Z-039a15` | own | 2 | `Early link 1` |
| `fj-20270101T025440Z-37dc45` | own | 1 | `Skip to main content` |

**The fixture does not reproduce the fault.** Its first try never landed in the middle of the page, so these captures show that the confirmation runs on a box and accepts a good start, and could not have shown that it corrects a bad one. The 18662 captures show that.

## The cause, as the tries show it

- In all 4 captures of 18662 the first try's cursor key was answered with `heading, level 4, Welcome! You've landed on our US site`, the welcome dialog's heading, and not with the top of the page. The Tab then landed 269 to 275 tab stops down. In two of them it landed on `Email`, where the bad walk of 28 December began.
- From the second try on, focus is reset before the cursor key. The Tab then landed at the top (0 or 1 stops before it). The key was answered with `Skip to main content` in two captures and with nothing in the other two, so an empty answer does not mean that the key was lost.
- So the first cursor key did not take the reader to the top of the page. **Why is not found.** The fixture's first try is answered with its dialog's heading too, and its Tab still lands at the top. The Tab on 18662 did not go to what follows the dialog's heading either, so the records do not say where the cursor was when Tab was pressed.

No further change is proposed: the confirmed start corrects the walk without knowing the reason.
