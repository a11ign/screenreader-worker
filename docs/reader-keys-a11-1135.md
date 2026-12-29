# A11-1135: why media, a counter and the focus differ between the two readers on four pages

**Four causes, not one. None is the window's state, and nothing of ours is changed.** Each comes from a key that one
reader sends or a wait that one reader has, and the page's own script answers it. Three were reproduced on a generated
page on a box in every capture. The counter was reproduced only in part: our reader read the finished figure every time,
and guidepup read it part way in 1 of 3.

## The run

Box `a11y-worker-14`, 29 December 2026. Worker 0.39.11 (a trial), our add-on from run 52580393905, NVDA 2026.3.2,
Edge 156.0.4314.42. **38 minutes** of box time, one box, deploy to read-back (21:42Z to 22:20Z).
The page is [`src/fixtures/reader-keys/index.html`](../src/fixtures/reader-keys/index.html), served by
`physical-key/serve.ts`; `page.test.ts` runs its rules in Chromium. Three captures a reader, alternating, and one of ours
with `ownCatchUp: false`. The request is A11-1126's for 18511 (`probeFocus` only, `steps` 600).

| | captures |
|---|---|
| ours | `fj-20261229T220218Z-1bf1d2`, `fj-20261229T220236Z-2ac12f`, `fj-20261229T220302Z-106333` |
| guidepup | `fj-20261229T220223Z-08aed7`, `fj-20261229T220248Z-302647`, `fj-20261229T220318Z-3092bd` |
| ours, `ownCatchUp: false` | `fj-20261229T220331Z-04a5c5` |

A first round (`fj-20261229T214928Z-31c23e` and six after it) is used only for Escape, Control and autoplay: the page's
videos had `controls`, and the Tab walk of both readers ended on them after three stops (`stalled`).

The logs and the fetched jobs are on the agents host in `~/.local/share/a11ign/fleet-records/a11-1135/`.

## Window, focus and activation: the same

Each capture loads the page twice: the load it reads (about 50 to 90 s of log) and a second of 3 to 4 s. The figures
here are of the first.

Both readers: the window visible, focused from 0.9 to 1.3 s after the page started and still focused, 30 to 46 animation
frames a second (about 33) and 10 timers of 100 ms. The page had no user activation through the read-through, and had it
by the first Tab of the Tab walk, under both. What granted it is not in the log: in several loads it is there before that
Tab. Guess 1 and guess 2 of the ticket are not causes. For guess 2: Blink grants activation on a `keydown` that is neither
a modifier nor Escape (`third_party/blink/renderer/core/input/keyboard_event_manager.cc` lines 253 to 260 at tag
156.0.8078.159), so the keys that differ here (Control, Shift, an early Escape) grant none.

Autoplay: the muted video played in every load. The unmuted one was refused now and then under both readers: in the
second round in 1 of 3 of guidepup's read loads, 0 of 4 of ours and all 7 of the short second loads, and in the first
round in 2 of 3 of our read loads. Why is not known, and none of the four differences rests on it.

## The keys that reach the page

| | ours | guidepup |
|---|---|---|
| Escape | 5 | 5 |
| Tab | 12 | 10 |
| Control, alone | 0 | 161 to 163 |
| Shift, alone | 0 | 31 |

guidepup presses Control before every action (`@guidepup/guidepup` 0.41.1, `lib/windows/NVDA/NVDAClient.js`,
`#stopReading`, line 244, called at line 192; `stopSpeech` is the Control key in `keyCodeCommands.js`).

## 18511: the video's clock. It is when the read-through starts

**Cause.** The page pauses every video on the `keyup` of Escape (`$(document).keyup`, in its `bundle.js`), and the worker
presses Escape just before the read-through (`src/capture-setup.ts:2008`, `anchorWith`). The clock then stands still, so
it reads the same at any later age. Ours comes to that Escape later because it first waits for a quiet buffer
(`src/capture-core.ts:626`, `markBufferQuiet`; A11-969); guidepup has no such wait.

**Log.**

| | Escape reaches the page | the video pauses at | the page's clock reads |
|---|---|---|---|
| ours, 4 captures | 15.7 to 17.2 s | 15.1 to 16.6 s | 15 or 16 s |
| guidepup, 3 captures | 4.2 to 4.6 s | 3.6 to 4.0 s | 3 s |

This agrees with the owner's reading of the kept captures (the ticket's Decisions), and adds why the value stays.
A11-1126's paced captures reached this part late, so they did not test it.

**As a person's NVDA: neither.** A person who opens a page does not press Escape. The difference is accepted as one of
when the worker starts.

## 18654: one more Tab stop. guidepup's Control uses up the page's listener

**Cause.** The cookie script adds `addEventListener('keydown', …, { once: true })`, and only inside it asks whether the
key is Tab. So the **first key of any kind** uses the listener up. Under guidepup that is a Control.

**Log.** `trap-used` is `Tab`, focus moved, in 4 of 4 of ours, and the consent box is a stop. It is `Control`, focus not
moved, in 3 of 3 of guidepup's, and there is no such stop.

The ticket's Decisions infer an earlier **Tab** under guidepup and say "if so, ours is right". The key is a Control and
not a Tab; a person presses neither between two Tabs, so the answer holds. On the generated page the listener is added
when the link before the box is focused; on the real page it is added 200 ms after the banner shows, so guidepup's first
Control of the read-through already takes it.

**As a person's NVDA: ours.** No Control is added to our keys to match guidepup.

## 18606: Pause or Play. guidepup's Control presses the focused button once more

**Cause.** The slider is FlexSlider, which binds its Pause link to `click touchend MSPointerUp keyup`. Any `keyup` on the
focused link toggles it. The Tab that lands on the link toggles it once, and guidepup's Control before NVDA+Tab toggles
it again.

**Log**, guidepup (`fj-20261229T220223Z-08aed7`), from the Tab onto the button:

| after the Tab | on the button | it reads |
|---|---|---|
| 0 ms | `keyup` Tab | Pause |
| 0.23 s | `keyup` Control | Play |
| 0.51 s | `keyup` Control | Pause |

The stop's words are NVDA+Tab's, asked between the two Controls: **Play** in 3 of 3 of guidepup's, **Pause** in 4 of 4 of
ours, which send no `keyup` there but Tab's.

The ticket's Decisions ask for the pointer and the time first. **The pointer is not the cause here:** it is parked at
(0, 0) under both readers (`pointerParked`), and no load logged a pointer event on the slider, which holds on a
`mouseenter`. The time between the Tab and NVDA's question matters only through the Control sent in it.

**As a person's NVDA: ours.** A person who presses Tab and then NVDA+Tab releases no other key on the button.

## 18634: the counter. Our reader waits for the count to end

**Cause.** The figure is not the `animateStats` block, which counts once. It is the theme's Rankings block
(`Drupal.behaviors.cuhkRankings` in `themes/custom/cuhk_main_site/js/script.js`): it counts for 600 ms (`COUNT_MS`)
**each time** it comes into view and goes back to 0 when it leaves. So nothing reloads: NVDA's next jump to the link
scrolls it into view again and restarts the count. Ours holds a key while the page is changing near what it reads
(`src/page-caught-up.ts`, the `near` wait, A11-1091); guidepup asks at once.

**Log**, the Tab stop on the counter:

| | says | our wait |
|---|---|---|
| ours, 3 captures | 10th | `near`, ended `quiet`, 701 ms in `…1bf1d2` |
| ours, `ownCatchUp: false` | 9th | none |
| guidepup, 3 captures | 10th, 10th, 9th | |

A11-1126's captures of 18634 itself show the same wait on the key that differs: our `k` was held 660 to 698 ms as `near`,
and said 10TH where guidepup's link list said 1TH. **One limit of the generated page:** its links and headings sweeps
read 0th under both readers, so it shows the rule at a Tab stop and not at a `k`.

**As a person's NVDA: a judgement, not a measurement.** A person who hears the line before the link gives a 600 ms
count time to end, so the settled figure is the likelier one to be heard. Accepted, by the rule of A11-1091.

## The eight units, for A11-1132

| unit | page's part | ours | guidepup | class |
|---|---|---|---|---|
| 18511/stops/22 | video's slider | 19 s | 3 to 5 s | accepted: when the worker's Escape pauses the video |
| 18511/transcript/459 | video's clock | 0:19 | 0:03 to 0:05 | accepted: the same |
| 18606/stops/12 | slider button | Pause | Play | guidepup's: its bare Control presses the button |
| 18606/stops/90 | slider button | Pause | Play | guidepup's: the same |
| 18634/links/54 | counter | 10TH | 0TH or 1TH | accepted: we wait for the count to end (A11-1091) |
| 18654/stops/6 | consent dialog | a stop | none | guidepup's: its bare Control uses up the listener |
| 18654/focusContext/0 | a focus context's control | Search tabs button | VINEBOX tab | guidepup's: follows from stops/6 |
| 18654/focusContext/4 | the same | Search tabs button | VINEBOX tab | guidepup's: follows from stops/6 |

The two `focusContext` units were **not reproduced**: the capture body has that probe off. That they follow from the
extra stop is an inference.

## Why a page that does not change costs 6 s of `bufferQuiet`

`quietMs` is 6000 (`src/buffer-quiet.ts:9`): our reader reads once the buffer has been unchanged for that long, and a
page that never changes pays all of it (18606: 6,011 ms, `changes: 0`). The number comes from
`measure/quiet_wait/choose_wait.py` of `a11ign/nvda-speech-stream`: the first whole second past the latest **first**
change seen on the page recorded most often, which was 5.48 s after the refresh (18182).

**No signal the worker has ends it sooner without risk.** The buffer's updates and the page's own answer (loaded,
nothing changed for a time) say what has happened, not what a timer will still do; a page that first changes at 5.48 s
looks finished before then. Not measured: whether the late change on such a page follows a network request, which the
browser could say in advance. If it does, a wait could end on an idle network and no pending request; a timer's change
would still be missed.

## Also seen

- Where a page moves the focus 600 ms after a Tab, pace decides what is read. In the first load of each reader, the next
  Tab came 0.41 s after the one that reached that button under ours and 1.05 s under guidepup: ours read the landing link
  as a stop of its own, guidepup did not. This is none of the eight units.
- guidepup's Control, Shift or Alt for a key NVDA runs as a script is what a person's keyboard sends, and ours sends
  none (accepted by A11-1130). Its Control before **every** action is what a person does not send.
- Our reader still presses Control before an Enter (`src/own-nvda/session.ts`, A11-1012), so a page with listeners like
  these can tell our Enter from a person's.
