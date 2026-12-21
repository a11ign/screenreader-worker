# Sweeps that stopped on `budget`: what was affected, and the check of the fix (A11-804)

A heading, graphic or link sweep walks backward from the page's end. Under protocol 37 and 38, when that walk stopped on `budget`,
the forward walk went on from where it stood: it re-read the rows just read, and the page's first elements were not recorded.
Protocol 39 (release 0.23.14) starts the forward walk at the top and stops it where it meets the backward walk.

Counts only. No page speech is in this file.

## Types affected

- **Heading, graphic and link**: affected, and changed in protocol 39.
- **Form field**: also re-reads after `budget`, and still does, by the ticket's decision (that sweep activates controls as it reads).
- **Landmark, list and frame**: walk both ways by design. Not changed.

## The cause, on the two pages the ticket's table did not explain

Exam 5 (`fj-20261221T163448Z-2f909f`, protocol 38), link sweep, both passes the same. Forward rows are those after `prevCount`; a
repeat is one that matches a backward row once leading container words are removed.

| page | rows from the backward walk | forward rows | of those, repeats |
| -- | -- | -- | -- |
| 18706 | 45 | 12 | 12 |
| 18603 | 47 | 14 | 13 |

The ticket's table counted from where the fleet's list and Foresay's part, which is a different place.

## Records under protocol 37 or 38, by job

Every finished fleet job submitted from 2026-12-20T13:51Z, as `fleet job list` showed them at 2026-12-21T19:59Z. A record is counted once
under a type when its sweep of that type has `prevStop: "budget"`. Failed captures, and records under another protocol, are not counted.
Every job's records could be fetched.

| job | ticket | state | protocol | records | with a `budget` backward stop on heading, graphic or link | heading | graphic | link | form field |
| -- | -- | -- | -- | -- | -- | -- | -- | -- | -- |
| `fj-20261220T135136Z-060504` | A11-763 | done | 37 | 64 | 58 | 30 | 16 | 58 | 12 |
| `fj-20261220T151906Z-19be76` | A11-767 | done | 37 | 126 | 86 | 41 | 22 | 86 | 14 |
| `fj-20261220T201008Z-362e5a` | A11-769 | done | 37 | 126 | 86 | 41 | 22 | 86 | 14 |
| `fj-20261221T083212Z-10e45d` | A11-790 | done | 37 | 4 | 3 | 1 | 1 | 3 | 1 |
| `fj-20261221T083220Z-07a26e` | A11-790 | done | 37 | 4 | 4 | 2 | 1 | 4 | 0 |
| `fj-20261221T083220Z-24f885` | A11-790 | done | 37 | 1 | 1 | 1 | 1 | 1 | 0 |
| `fj-20261221T083221Z-04577a` | A11-790 | done | 37 | 1 | 0 | 0 | 0 | 0 | 0 |
| `fj-20261221T101747Z-0a6e19` | A11-793 | cancelled | 38 | 22 | 14 | 6 | 6 | 14 | 0 |
| `fj-20261221T104103Z-349455` | A11-793 | cancelled | 38 | 5 | 4 | 1 | 1 | 4 | 0 |
| `fj-20261221T112039Z-0aaef9` | A11-793 | done | 38 | 123 | 83 | 39 | 22 | 83 | 14 |
| `fj-20261221T153453Z-0d1ab7` | A11-796 | done | 38 | 4 | 0 | 0 | 0 | 0 | 0 |
| `fj-20261221T155211Z-3dc1ee` | A11-794 | done | 38 | 4 | 3 | 1 | 1 | 3 | 1 |
| `fj-20261221T155220Z-32c672` | A11-794 | done | 38 | 3 | 3 | 2 | 1 | 3 | 0 |
| `fj-20261221T155221Z-1f7094` | A11-794 | done | 38 | 1 | 1 | 1 | 1 | 1 | 0 |
| `fj-20261221T155222Z-003b16` | A11-794 | done | 38 | 1 | 0 | 0 | 0 | 0 | 0 |
| `fj-20261221T163448Z-2f909f` | A11-798 | done | 38 | 93 | 85 | 48 | 24 | 77 | 14 |
| `fj-20261221T182700Z-295cd2` | A11-803 | done | 38 | 1 | 0 | 0 | 0 | 0 | 0 |
| `fj-20261221T185612Z-0f5003` | A11-803 | done | 38 | 1 | 0 | 0 | 0 | 0 | 0 |
| **total** | | | | 584 | 431 | 214 | 119 | 423 | 70 |

Jobs with no record under protocol 37 or 38: `fj-20261221T183135Z-3ddf1f` (done), `fj-20261221T182319Z-227a01` (done), `fj-20261221T174520Z-395876` (done), `fj-20261221T111626Z-102a84` (failed), `fj-20261221T111526Z-20ef23` (failed), `fj-20261221T110830Z-3e40cc` (failed), `fj-20261221T110342Z-2063ef` (failed), `fj-20261221T110218Z-2504da` (failed), `fj-20261221T104834Z-174b48` (failed), `fj-20261221T104338Z-316339` (failed), `fj-20261221T002348Z-264fd8` (done), `fj-20261220T193214Z-363a97` (done), `fj-20261220T171106Z-1fb46e` (done), `fj-20261220T153210Z-05f467` (failed), `fj-20261220T150227Z-3bab8b` (failed), `fj-20261220T150126Z-24f2c5` (failed), `fj-20261220T145601Z-25422c` (failed), `fj-20261220T145510Z-0b1d5b` (failed), `fj-20261220T144231Z-3e4436` (failed), `fj-20261220T142236Z-12dcf7` (failed).

## Why the protocol rose to 39

The same page can now give different rows after a `budget` stop, and the capture cache is keyed on the protocol. A protocol 38 record
stays valid as what it is, and no reader may treat it as a 39 one: after `budget`, 38 means `forward: "fromHere"`.

## The check on two boxes

2026-12-21, release 0.23.14 (worker code `9882f237968090be`), trial core `9f5434a90454` (throwaway branch
`trial/a11-804-core-worker-0.23.14`), `a11y-worker-6` and `a11y-worker-7`. Both boxes were put back on the manifest at 20:25Z and read
back `ready`, worker code `d27e9c0806f878a2`. Box 6 was off the manifest for about 30 minutes.

**One-box smoke** (`fj-20261221T195859Z-1e2de0`, box 6, pages 18100 and 18114, frozen body): 2 captures, 0 failed, both with structure;
`a11ign-gate-report` (screenreader-fleet 0.16.1) against `fj-20261221T112039Z-0aaef9`: `CORRECTNESS: ok`.

**The two pages**, served from separate copies of exam 5's saved pages with timers frozen (exam 5's files were not changed), one pass,
no `frozenPage` body, `--steps 600 --probe typing,dialog`:

| link sweep | 18706 (`fj-20261221T201448Z-280e59`) | 18710 (`fj-20261221T201126Z-1ced5e`) |
| -- | -- | -- |
| links by the census | 319 | 88 |
| protocol, `prevStop`, `forward` | 39, `budget`, `fromTop` | 39, `budget`, `fromTop` |
| `nextStop` | `budget` | `met` |
| rows: total (from the backward walk) | 86 (45) | 72 (48) |
| `meeting` | not met, 0 rows removed, none marked | met, run of 10, 6 rows removed |
| round trips backward, forward | 97, 97 | 97, 77 |
| forward rows that repeat a backward row | 0 | 0 |
| first 5 links of the record's read-through that are in the list | **4** | 5 |

**18706's first link is not recorded.** It is the first thing in the document, so `Control+Home` leaves the caret on it and NVDA's
"next link" moves to the second. The read-through hears it; neither walk does, because the backward walk stopped before the top. Every
walk that starts from the top does this, including the one after `cap`. 18710's first link is not the first thing in its document.

The ticket is closed with this miss stated, and it gets its own ticket, to land with A11-808 before the fleet moves
([A11-804](https://linear.app/a11ign/issue/A11-804/worker-after-a-budget-stop-the-forward-sweep-starts-mid-page-and-re),
"Decisions", Owner, 2026-12-21 20:45).
