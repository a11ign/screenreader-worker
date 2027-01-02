The page-as-opened rules, shown on a box on the released worker (A11-1243, step 2 of 2).

Acceptance:

```bash
grep -n -A3 'Shown on a box' docs/page-as-opened-a11-1243.md
grep -c 'fj-20270102T01' docs/page-as-opened-a11-1243.md
pnpm exec rstest run src/page-settle src/escape-in-browse-mode src/document-focus
```

## Ticket

Closes A11-1243

Worked against the ticket as updated 2027-01-02T00:17:36.332Z

Ticket: https://linear.app/a11ign/issue/A11-1243/the-worker-reads-a-page-only-when-it-is-drawn-and-its-own-keys-do-not

## What changed

Documentation only: the results of step 2 in `docs/page-as-opened-a11-1243.md`, and the acceptance file. The two rules merged in pull request 310 and were released before this; 0.50.0 was the release tried.

## How it was verified

One box (`a11y-worker-8`), `@a11ign/screenreader-worker` 0.50.0, our reader, 10 captures, 49 minutes of box time. The box is back on the manifest and read back.

| Part of the ticket | Shown by |
|---|---|
| 1. Settled while still being drawn | 18140 and 18662: every `pageSettled` has the finished shape, and the walk has the load's tab stops. Held by `src/page-settle.test.ts` |
| 2. The Escape before the read-through | 18511: held in browse mode, and the video's button says `Pause` where 22 of 22 earlier captures said `Play`. Held by `src/escape-in-browse-mode.test.ts` |
| 3. Quiet wait with no browse buffer | gone: every `bufferQuiet` of the page captures says `ready`. Held by `src/document-focus.test.ts` |
| 4. Nothing typed on 18164 | gone: `typed: true` in 2 of 2 |

Smoke (18100, 18114): `CORRECTNESS: ok`. A fresh agent checked the figures against the records and found four wrong or misleading ones, all corrected. Clean Code review ran: the diff has no code, so it changed nothing. `atomaut break-check`: see below.

Seen and not changed: on 18511 one load settled at 336 tab stops where later loads had 338; each capture adds 4 to 10 s of settle waiting (18140: 10.1 s, where the plan expected under 10).

## Break check

break-check: no fault to try in what changed since origin/main, so nothing was run.

## Decisions made without a person

- Technical (from the plan): which parts are open? 1 and 2; 3 and 4 were already mended.
- Technical (from the plan): is part 1 one page's fault? No, so the rule changes for every page.
- Technical (from the plan): the wait ends after 1,500 ms of stillness, at most 12 s. No longer gap was seen here, so the number stands.
- Technical (from the plan): the cost, planned at under 10 s a capture, is accepted; 18140 measured 10.1 s.
- Technical (from the plan): the Escape is needed only in a focus mode NVDA entered by itself.
- Product (from the plan): the rule covers the sweeps and the walk's start too.
- Technical (from the plan): a modal a probe opened is still closed at the sweeps and the walk.
- Technical (from the plan): two pull requests, since a box runs only published releases. An ADR is not needed.
- Technical: 18140, 18662 and 18511 were captured in frozen mode as the scored pages are; 18164 as in the report that named it, not frozen.
- Technical: one box, not two; two one-pass jobs a page, since one job refuses two passes on one box.
- Technical: 18140's typing is not fixed here. It is no part of the four, and the ticket says nothing outside them changes.

## Found on the path

- The typing probe types nothing into 18140's `editable` combo box, because it looks for the word `edit` (`src/capture-probes.ts`, `probeTypedFeedback`). Same before this ticket. Left open; filed through found-on-path.json.

## After merge: how and by whom

None — the box smoke and captures are in this pull request.

no-release: documentation and the acceptance file only.

Outside-Region: .acceptance/admin~a11-1243-the-worker-reads-a-page-only-when-it-is-drawn.md — the acceptance command

🤖 Generated with [Claude Code](https://claude.com/claude-code)
