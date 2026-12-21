# A walk from the top records the page's first element (A11-810)

## The defect

A heading, graphic, link or form-field sweep whose backward walk stops on `cap`, and a heading, graphic or link sweep
that stops on `budget`, reads the rest from the top. `Control+Home` puts the caret on the document's first element, and
NVDA's quick navigation never reaches the element the caret is on. A first element of the swept type was never recorded.

## The records

Counted by the planning run: the read-through's first line against the link list, in three finished jobs (342 records),
matched by name.

| job | protocol | link sweeps stopped on `budget` | of those, page starts with a link | first link not in the list |
|---|---|---|---|---|
| `fj-20261221T163448Z-2f909f` (exam 5) | 38 | 77 | 52 | 49 |
| `fj-20261221T112039Z-0aaef9` | 38 | 83 | 61 | 57 |
| `fj-20261220T201008Z-362e5a` | 37 | 86 | 64 | 60 |

Protocols 37 and 38 did not go back to the top after `budget` (A11-804), so these show how many pages are exposed, not
this defect alone. Under protocol 39 there were two records: 18706 starts with a link and lost it, 18710 does not and
lost nothing. In all 111 cases where the backward walk ended `exhausted` and the page started with a link, heading or
graphic, the list held it. No sweep in these jobs stopped on `cap`; that case follows from the code.

## The rule (capture protocol 41)

Before a walk from the top, after `Control+Home`: one step forward, recording nothing, then one step back. If the step
back hears an element, it is the page's first of the type and the first row of the walk from the top. Otherwise
`Control+Home` is pressed again, because the step forward may have left the caret on the first of the type. After the
capture's deadline it is not: the walk takes no step.

The row counts as one of the walk's steps: a cap of 48 gives the first 48 elements. The two key presses count in
`nextTrips` and `nextMs`. A row announced exactly like an earlier one is dropped, as in every sweep.

The `sweep` mark says what happened, only when `forward` is `fromTop`:

| field | value | meaning |
|---|---|---|
| `head` | `read` | the step back heard the first element, and it is in the list |
| `head` | `notFirst` | the step forward heard an element and NVDA said there is none before it: the page does not start with this type |
| `head` | `unknown` | anything else, so the first element may still be missing |
| `headStop` | a stop reason, or `echo` | only with `unknown`: why |

Not reached: a page whose only element of a type is under the caret at both ends ends its backward walk `exhausted`,
not `fromTop`.

## The box check (after merge, on the release)

At most 2 boxes for 20 minutes each, through a lease, as a trial with `--owner=A11-810` (`control`'s
`docs/fleet-jobs.md`, "Trial").

1. Before any box:
   - Make the trial core commit on a throwaway `a11ign` branch. Its lockfile must resolve this worker release and an
     `@a11ign/evidence` release that contains a11ign#5801.
   - Serve A11-804's saved copy of 18706 again (`~/.local/share/a11ign/budget-check-a11-804`, port 18900, timers frozen).
   - Check that 18113, 18100 and 18114 answer on the agents host's LAN address. Do not change exam 5's files.
2. Box 1: deploy, then the one-box smoke `CLAUDE.md` requires (18100 and 18114). Put the box back.
3. Box 2, only if the smoke passed: deploy, then one job with the 18706 copy first and 18113 second, one pass, with
   `--steps 600 --probe typing,dialog` and no frozen-page body.
4. Put both boxes back on the manifest and read `fleet:status`, whatever the result. If box 2 reaches 16 minutes, stop,
   put it back and report 18113 as not checked.

Pass:

- 18706: protocol 41, `forward: "fromTop"`, `head: "read"`, and the link that opens the read-through is in the list
  exactly once.
- 18113 (starts with text): `head: "notFirst"`, the first link of the read-through is in the list once, and no forward
  row repeats a backward one unless `maybeRepeated` names it.

A page whose link sweep is not `fromTop` on that day proves nothing either way: say so.
