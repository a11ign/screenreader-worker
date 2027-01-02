# The tree recorded whole, and what recording changes (A11-1296 step 3)

Measured on 2 January 2027 on one box (`a11y-worker-10`), with worker 0.54.0 and the add-on of run 53285203757. Counts only: the captures hold page text and stay on the agents host, in `~/.local/share/a11ign/fleet-records/a11-1296/` (ADR 0047).

## What follows from this

- **The bound no longer cuts.** No buffer was dropped or cut in any of the 9 recorded captures of five pages.
- **Recording is not neutral: it stays off for figures.** On page 18170 a recorded capture reads something else than an unrecorded one (30 Tab stops against 54). A recorded capture may explain a miss; it never scores one.
- **Two pages were not read:** 18710 and 18600. The box time ran out (see "Box time"). The ticket's Decision of 2 January leaves them to the capture of all scored pages (A11-1286).
- **For A11-1286:** its Decision has that capture record only if this measurement shows that NVDA says the same with recording on as off. **It does not show that**: 18170 differs. With recording off there, 18710 and 18600 are not recorded by it either.
- `complete` is `false` on every capture. The gaps are keys and words with no ready document, silent keys and focus reads that failed, never a bound or a loss.

## How to ask

The request field is `ownTreeRecording: true`, and `pageTimeline: true` records what the page did. In a fleet job:

```bash
fleet capture submit --pages pages.json --boxes <n> --body-json body.json --label <ticket>
# body.json: {"ownTreeRecording": true, "pageTimeline": true}
```

**A recapture needs the add-on of run 53285203757 on the box**, and a worker of 0.54.0 or later. With an older add-on the field still records, drops past 64 buffers of a document and has no order of events, and the capture says so. The build, as downloaded from the run: archive `sha256 18f5b848ba5439fc5d9c65139e2e55b3232d3dcc57c80b45a9464989a01a50c8`, file list `sha256 9840a91c6a5883575e5d66fbac331d62fc4d2687302a0517e2b8023e37a20b19`, commit `dcd02f714c4db6cde0229b883bbaf8d8ae6626be`. The pin was not moved.

## Completeness

A11-1139's figures are of one capture a page with the 64-buffer bound (buffers counted from the kept captures). "Not run" is what `box_tree` could not run of a page's keys.

| page | A11-1139: sent / cut / not run | now: sent / dropped / cut | keys with no buffer | not run now |
|---|---|---|---|---|
| 18100 (3 captures) | 99 / 4 / 22 | 104 to 105 / 0 / 0 | 17 of 497 | 14 |
| 18170 (3 captures) | 123 / 0 / 14 | 120 to 125 / 0 / 0 | 18 of 336 to 345 | 14 |
| 18604 | 95 / 35 / 74 | 131 / 0 / 0 | 13 of 560 | 15 |
| 18679 | 87 / 109 / 224 | 196 / 0 / 0 | 11 of 914 | 14 |
| 18685 | 86 / 87 / 170 | 180 / 0 / 0 | 10 of 610 | 13 |
| 18600 | 102 / 78 / 168 | not read | not read | not read |
| 18710 | 112 / 38 / 89 | not read | not read | not read |

Missing checkpoints, by reason (no events were lost and no reads were cut):

| page | at a word: no ready document | before the key: a silent key | before the key: no state before it | focus chain: a read that failed |
|---|---|---|---|---|
| 18100 | 15 to 16 | 17 | 1 | 9 |
| 18170 | 18 to 20 | 18 | 4 | 9 to 10 |
| 18604 | 16 | 13 | 3 | 9 |
| 18679 | 12 | 11 | 1 | 5 |
| 18685 | 14 | 10 | 2 | 6 |

The page's timeline is not always whole, and says so in its own `dropped` mark. On 18170 it lost events from about 90 s after the first key of each recorded capture and left out about 500 entries past its byte bound. On 18685 it left out about 12,900 entries past the byte bound. On 18679 it did not watch 297 elements.

## `box_tree` reads the recordings

`python3 -m box_tree` with the pass `owner-17`, as A11-1139 ran it:

| page | keys run | as the box said | not run |
|---|---|---|---|
| 18170 | 291 | 283 | 14 |
| 18679 | 889 | 887 | 14 |
| 18685 | 587 | 581 | 13 |
| 18100 | 461 | 455 | 14 |
| 18604 | 530 | 513 | 15 |

It was run from `announcement-emulator` at the commit before MathCAT (the parent of `d8cc13cf`), because no bundle on the host holds what the later stand-in imports. `box_tree/record.py` differs from main in one error message.

## Recording on against off

18100 and 18170, three captures each way, in turn (on, off, on, off). "On" sent both fields, "off" neither. Each figure is the number of items that differ between two captures: the range over the pairs on one side, then over the nine pairs across. Times are left out.

| what is compared | 18100 on/on | 18100 off/off | 18100 on/off | 18170 on/on | 18170 off/off | 18170 on/off |
|---|---|---|---|---|---|---|
| headings, landmarks, fields, graphics, links, lists, transcript, controls, changes | 0 | 0 | 0 | 0 to 7 | 0 to 10 | up to 34 |
| Tab stops | 0 | 0 | 0 | 0 to 2 | 0 | 24 to 26 |
| the page's focus events | 0 | 0 | 0 | 0 | 0 | 48 |
| speech, phrase by phrase | 1 to 4 | 1 to 2 | 1 to 6 | 4 to 39 | 8 to 25 | 97 to 140 |
| late speech | 3 to 5 | 3 to 7 | 2 to 7 | 3 to 8 | 2 to 4 | 4 to 20 |
| keys sent | 0 | 0 | 0 | 0 to 15 | 0 to 17 | 76 to 90 |
| what caused each phrase (key or NVDA event) | 1 to 4 | 1 to 2 | 1 to 12 | 0 to 15 | 3 to 20 | 76 to 93 |
| each key with its causes and words, in order | 1 to 3 | 1 to 2 | 1 to 5 | 4 to 39 | 6 to 23 | 97 to 139 |
| NVDA's mode at each key | 0 | 0 | 0 | 0 to 13 | 0 to 17 | 50 to 76 |
| buffer refreshes (count and reason) | 0 | 0 | 0 | 0 | 0 | 0 |

No capture had a mode error, a failed or dropped mark, an error or a dialog.

| | 18170 recorded | 18170 not recorded |
|---|---|---|
| Tab stops | 30 | 54 |
| the page's focus events | 60 | 108 |
| links | 20 | 36 to 43 |
| keys sent | 336 to 345 | 391 to 408 |
| form fields / landmarks / lists / controls | 12 / 7 / 4 / 12 | 13 / 8 / 5 / 13 |

- **18100** reads the same lists both ways. Its speech differs by a handful of phrases, a little more across than on one side (12 causes against 4, 6 phrases against 4).
- **18170** is a carousel, and differs across far more than on either side.
- **Length.** 18100: 162.0 to 163.1 s recorded, 140.7 to 143.4 s not. 18170: 201.8 to 203.0 s against 176.6 to 180.9 s. From the first key to the last, 18100 takes 147 to 148 s against 135 to 138 s.
- **The start differs too.** A recorded capture starts its own NVDA; every unrecorded one here took a prepared start. That is part of what recording changes, and this measurement does not separate it from the recording or from the timeline.

**The cause on 18170 is not established.** A page that moves by itself is read at other moments when each key takes longer, but that was not measured. Narrowing it (the focus chain and the `read` events first) needs a new build and more box time, and was not done.

## Cost

On 18679 the record is 196 buffers, 111 MB unpacked and 6.8 MB packed of the 24 MB bound; 18685 is 9.0 MB packed, the largest. NVDA's main thread spent 2.8 s reading and 5.6 s in buffer states on 18679, and 17.5 s on 324 focus chains.

## Box time

77 minutes on `a11y-worker-10`, against the ticket's 60. The add-on swap failed once at the start and once at the end: after its reboot the worker's warm-up runs our NVDA, which holds the files to be replaced. A capture with `screenReaderBackend: "guidepup"` makes the worker quit it, and the swap then works. That took about 15 minutes, which the two pages not read would have fitted in.
