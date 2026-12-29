# What holds a capture box's memory (A11-1095)

## Answer

**No memory is lost from capture to capture, so no code changes.** 61 captures in a row with our own reader on one box
left 3320 MB free at the start of the 61st against 3238 MB after the 5th: **+2.5%, within 10%**. No program grew
steadily on either box.

The `memory-low` lines of 2026-12-28 fit one page's peak. Page 18634 takes the box down while it is being read, and the
memory is back at the next capture.

## The runs (2026-12-28 22:29Z to 2026-12-29 about 02:35Z)

Two 8 GB boxes on a trial of worker 0.37.2 (code `db1619fc621c847f`), one capture after another, the same 61
development pages in the same order with 18634 in place 30.

| box | reader | captures | job |
|---|---|---|---|
| a11y-worker-11 | our own | 61 whole (`steps` 600, typing and dialog probes), all `done` | `fj-20261228T222907Z-39ed05` |
| a11y-worker-14 | guidepup | 61 with `maxMs` 15000 and the optional probes off, all `done` | `fj-20261228T222912Z-2d0a92` |
| a11y-worker-14 | guidepup | 18634 once whole, then 5 times short, all `done` | `fj-20261228T222918Z-1e747e`, `222931Z-012e8a`, `222943Z-0ca8fb`, `222955Z-1dd04f`, `223008Z-210fa1`, `223021Z-025e9b` |

The short options did not make a capture much shorter (a median of 192 s against 183 s for the whole ones of our
reader), so guidepup's run took as long as ours. Why was not looked at.

The records are on the agents host, in `~/.local/share/a11ign/fleet-records/a11-1095/jobs/`. The tables come from
`node scripts/box-memory-report.ts <job dir>` over one job at a time.

## Free memory at the start of each capture (MB)

| box | 1st | 2nd to 5th | after the 5th | lowest from the 6th on | after the 60th | verdict |
|---|---|---|---|---|---|---|
| a11y-worker-11 (own) | 4694 | 2930 to 3007 | 3238 | 2882 | 3320 | +2.5%, within 10% |
| a11y-worker-14 (guidepup) | 4719 | 3507 to 3720 | 3287 | 3287 | 3846 | +17.0%: **more** free, so not a loss |

One start on box 11, the 16th, was 11% under the value after the 5th (2882 MB); the next was 3007 MB, as high as the highest of the
2nd to 5th, and no later start was that low again.
The large drop is after the 1st capture only: the first capture of a freshly started box takes about 1.7 GB on box 11
and 1 GB on box 14, and it stays taken while captures follow one another (see the pause below).

## Each program, MB at the first sample after 1, 20 and 60 captures

A program's figure is the sum of all processes of that image name. Growth is fitted over the captures that named the program: all 61, but 42 (box 11) and 56 (box 14) for
Memory Compression.

| program | own: 1 / 20 / 60 | own: growth a capture | guidepup: 1 / 20 / 60 | guidepup: growth a capture |
|---|---|---|---|---|
| `node.exe` (the worker) | 1421 / 1565 / 1496 | +4.0 | 664 / 851 / 835 | -0.3 |
| `msedge.exe` | 851 / 934 / 923 | +0.5 | 859 / 921 / 941 | +0.1 |
| `nvda.exe` | 191 / 192 / 197 | -0.0 | 191 / 191 / 199 | -0.0 |
| `svchost.exe` | 1044 / 994 / 996 | -0.2 | 1078 / 1013 / 1002 | -0.4 |
| `msedgewebview2.exe` | 485 / 402 / 363 | -0.9 | 503 / 397 / 327 | -0.9 |
| `MsMpEng.exe` | 363 / 266 / 263 | -1.0 | 313 / 234 / 240 | -0.5 |
| Memory Compression | 200 / 342 / 201 | -2.1 | - / 334 / 320 | -0.3 |
| in no program (approximate) | | +1.5 | | +2.6 |

`node.exe` on box 11 is the largest positive figure, and it is not a steady rise: its mean over the
four quarters of the run was 1291, 1466, 1347 and 1511 MB. 60 captures cannot rule out a slope of a few MB a capture.

It is one process (the sample counts 1), so it is the worker itself. It is small when a freshly started box begins its
first capture (50 MB), reaches 1.4 GB inside that capture on box 11, and stays high while captures follow one another.
It is not held for good. Both 61-capture jobs were resumed after a restart of the job service at 00:24Z, and in the pause
before it (about 6 minutes on box 11, 4 on box 14) the memory came back: box 11's next capture started with 4749 MB free
and `node.exe` at 64 MB, box 14's with 4425 MB. The worker had not restarted.

## Page 18634

| box | reader | capture | free at its start | lowest free inside it | `msedge.exe` then | free at the next capture |
|---|---|---|---|---|---|---|
| 11 | own | whole, in the run | 3049 | 1652 | 2005 | 3399 |
| 14 | guidepup | short, in the run | 3826 | 2276 | 2864 | 4015 |
| 14 | guidepup | whole, alone | 3871 | 2260 | 2213 | 3828 |
| 14 | guidepup | short | 3828 | 1841 | 2950 | 4152 |
| 14 | guidepup | short | 4152 | 2835 | 1618 | 4104 |
| 14 | guidepup | short | 4104 | 1892 | 2961 | 4127 |
| 14 | guidepup | short | 4127 | 2496 | 2718 | 3965 |
| 14 | guidepup | short | 3965 | 1753 | 3015 | - |

- Its lowest is under every other page's: on box 11 the next lowest capture of the run was 2345 MB.
- `/health` calls memory low under 1536 MB. No sample of these captures went under it. The samples are 10 s apart, and
  what Edge takes differs by more than 1 GB from one read of the page to the next, so a box that starts the page with
  about 3000 MB free can cross the limit. That fits the lines of 2026-12-28, when free memory was not yet recorded: all 7 fell inside a capture of
  18634, on both readers, and every capture under way at a line ended `done`.

## What was not done, and why

- **No change to the floor of 1536 MB, to the limits, or to any clean-up.** Nothing is left behind to clean up, and no
  capture failed.
- **A11-1046's clean start** was not the question in the end: the boxes of 2026-12-28 already ran it (0.35.2).
- **Why 18634 needs so much memory in Edge** is left alone: the memory comes back.
- Boxes 2 to 5 were not touched.
