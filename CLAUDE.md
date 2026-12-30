## If you are an agent, start with these

```bash
pnpm run doctor                  # can I run right now? every check names its own fix
pnpm run doctor -- --json        # same, machine-readable, with a next_command field
```

**Read `next_command` and do that.** `doctor` exits 0 when a run can proceed, which is not the
same as everything already running:

> **A stopped worker VM is the correct resting state, not a fault.** A run starts what it needs and
> releases it when it is done, so `all stopped` means ready rather than broken. Do not hunt for
> another worker and do not open the UTM GUI — just run the capture.

The only worker states that are actually broken: a VM running but not answering `/health`, or no VM registered at all. `doctor` answers VM state, worker health, page server, judge backend and whether a run was left mid-flight. For local-VM pooling (multiple UTM guests on this Mac, deprecated in favour of the bare-metal fleet) — `training:capture`, `worker:ctl -- pool`, `A11Y_WORKERS`/`A11Y_VM_AFTER`/`A11Y_LOCAL_VM` — see [the pool commands](docs/local-worker-vm.md#for-a-long-run-use-more-than-one-worker-moved-from-claudemd-458).

Local-VM pool sizing was measured before the fleet moved to bare metal (disk-bound negative scaling, ~8 GB/guest, a second guest halving reliability). [Measurements →](docs/fleet-capacity-history.md#update-three-workers-now-scale-and-the-negative-scaling-section-below-is-out-of-date)
## What the screen reader drives

`docs/screenreader-coverage.md` is the map: every user behaviour we drive, the field it lands
in, and — the part that matters — **what we do not drive yet**, with the guidepup command for
each. Read it before adding a probe, and update it when you do. A behaviour missing from that
table is not a missing feature; it is a claim this project cannot currently make.

`probeForms` defaults **ON in the GitHub Action and OFF in the CLI** — the split follows who owns the
page, not what the tool prefers. A workflow runs against your own app, where submitting is intended and
3.3.1/4.1.3 are otherwise structurally unreachable; the CLI can be aimed at any URL, and pressing *Book*
on a stranger's site is not a review. `chooseProbe` is exported and unit-tested for exactly that gate.

Other probes beyond the default set are opt-in over the wire (`probeFocus`) so a capture
never pays for evidence nobody asked for. `focusOrder` costs ~8 s on a ~15 s CORPUS capture; on real pages, 72.5 s and 16.3 s.
## Captures are cached — and the cache is keyed on more than the page

A full run is 1,715 cases, two captures each (`screenreader-dataset/manifest.json` -> `cases`, read
2026-09-23T14:26Z on the lab), so `pnpm run training:capture` reuses evidence on disk when nothing that
shapes it has changed. The key covers the page directory (every file), the capture options,
NVDA and Edge versions, **the Windows build and architecture**, the provisioning revision, and
`CAPTURE_PROTOCOL_VERSION`.

- **The OS is in the key because a fleet can have more than one image** — an ARM64 and an x64 guest must never blend evidence into one corpus. `provisionRevision` is a further guard: unstamped guests report `"unstamped"` rather than assuming a match.
- **`RUNS_ROOT` / `A11Y_RUNS_ROOT`** move where `runs/` itself resolves to, for a machine where it's mounted elsewhere.
[Full detail on the OS key, the recapture cost, and provisionRevision →](docs/capture-cache-incidents.md#the-os-key-provisionrevision-and-runs_root)

A cache-key version memoised on process identity lied for five days while Edge auto-updated underneath it; memoise on file identity instead. [Incident →](docs/capture-cache-incidents.md#a-cache-key-that-was-memoised-and-lied-for-five-days)

A capture survives a lost socket: `POST /capture` names it with a client-minted `captureId`, `GET /capture/<id>` replays the result — 404 means not retained, never "never ran." [Mechanism →](docs/capture-integrity-plan.md#a-capture-survives-a-lost-socket-name-it-then-ask-for-it-again)
## Readiness: `ready`, not `ok`

`/health` reports `ready` alongside `ok`. **Dispatch on `ready`.** `ok` only ever meant "the HTTP
server is answering", and a worker answered it while NVDA could not start — which is how the pool's
dominant failure hid for a day.

**`ready` is about the ENVIRONMENT, not the screen reader**: Edge is resolvable,
`ForegroundLockTimeout` is 0, and the worker is free. `screenReader` and `warmedUp` are **reported
and deliberately not gated on** — gating on them is what produced the NVDA restart loop that put
modal dialogs on guest desktops. (This paragraph used to claim `ready` meant "NVDA is up and
answering". It never did, and believing it is why the cold-start failure below went unnoticed.)

**Memory is part of the environment** (A11-650): `ready` also gates on `checks.freeMemory`, free memory at or above
`A11Y_FREE_MEMORY_FLOOR_MB` (default 1536). One Edge renderer reached 5.3 GB on an 8 GB guest, outlived its capture,
and the box said `ready: true` at 480 MB free while 9 of 13 captures failed. Below the floor the reason names the
numbers, and a request recovers first (ends the capture browser, kills strays, waits up to `A11Y_LOW_MEMORY_RECOVERY_MS`),
then answers **503 `fault: "low-memory"`**, never 429: 429 is "busy" and a caller re-queues it, this box is sick. After
every capture the tabs are closed, and the browser is ended when a capture-profile process is over
`A11Y_RENDERER_LIMIT_MB` (default 2048) or the capture was abandoned. Mid-capture a watchdog samples every
`A11Y_RENDERER_WATCH_MS` (10 s) and fails the capture `renderer-over-limit`. Each tick also adds a `rendererMemory` mark
(`largestMb`, `processType`, `processCount`, and the server's capture-relative `atMs`) to the capture's diagnostics, so a `renderer-over-limit` record
shows the curve and the phase it grew in (A11-700). The same mark carries `freeMb`, `programs` (the 6 largest by image name,
each `name`, summed `mb` and `count`), `tracked` (Edge, NVDA and node while they run, however small) and `programsMb` (all of them; working sets count shared pages twice), a `boxMemory`
mark says what was free (`freeMb`) when the capture started, and `/health.browserMemory.largestProgram` names the largest
(A11-1095; `node scripts/box-memory-report.ts <fetched job dir>...` reads them). Diagnostics, not evidence of speech. The frozen prelude caps the live
`setInterval`s of one callback (`page-memory-rule.ts`): a page that re-arms its own interval on every tick doubled its
timers each second and grew the renderer about 90 MB/s (`docs/renderer-memory-a11-700.md`). The limit's default is unchanged. The process list is a timer sample
(`/health.browserMemory`, with its age), never read on `/health`'s path; only `freemem()` is live.

`ready:false` right after a boot is **normal and self-correcting** — it means "not yet", not
"broken". `worker-ctl.sh up` waits for it, and each pool worker waits for its own before taking work.
Warm-up retries are capped (3 attempts, 30 s apart) because retrying on every poll cycles NVDA, and
cycling NVDA destabilises the speech channel.

A worker that fails three captures in a row is **evicted** from the pool and everything it failed goes
back to the queue; the run summary names it.

The browser version is evidence: Edge 152's spec-aligned `form`→`section` role change flipped announcements repo-wide overnight, caught by `check-signals` before it reached a model. [Incident →](docs/capture-cache-incidents.md#the-browser-version-is-evidence-too-and-edge-152-proved-it-by-renaming-a-container)

`guidepup` is pinned at 0.41.1 (NVDA 2026.3.2, [the upgrade](docs/guidepup-0-41-1-a11-813.md)), and `screenReaderSettings` (e.g. `speech.reportLanguage`) is a cache-key input alongside it. See `docs/adr/0033-guidepup-exact-pin-is-evidence-not-dependency-hygiene.md` for the decision, [the incident](docs/capture-cache-incidents.md#guidepup-is-pinned-at-0310-and-the-version-is-evidence) for detail.

Quick navigation cannot reach whatever element the caret sits on — NVDA searches by start position. The default probe order works only because the read-through leaves the caret at the bottom. [Detail →](docs/nvda-behavior-incidents.md#quick-navigation-can-never-reach-the-element-the-caret-is-on)

NVDA consumes the first Escape after a focus probe switches focus mode on — a dialog-escape probe must press twice. [Detail →](docs/nvda-behavior-incidents.md#nvda-eats-the-first-escape-and-anchortotops-escape-does-not-test-what-you-think)

An object-vs-count comparison bug in `evidence:check` made `formChanges`/`stateChanges` always compare SAME regardless of content, fixed 2026-09-01. Grep for the shape everywhere it recurs. [Detail →](docs/nvda-behavior-incidents.md#evidencecheck-compared-the-interaction-channels-by-count-fixed-2026-09-01)

Activating a control turns focus mode ON and it STICKS, so later quick-nav letters get typed into the page instead of navigating — corrupted 353 captures with every check green. Always restore browse mode (`nvda.press("Escape")`) after activating a control. [Detail →](docs/nvda-behavior-incidents.md#focus-mode-makes-quick-nav-keys-type-themselves-into-the-page)

A fact stated in two or more places, with nothing comparing them, caused five incidents in one day. Delete a copy, derive one from the other, or pin them equal with a test. [Table →](docs/operational-lessons.md#a-fact-stated-twice-and-the-copies-drifted-five-of-these-in-one-day)

2.4.1, 2.4.2 and 2.4.3 are markup-valid-at-every-instant failures a static analyser structurally cannot reach. [Detail →](docs/operational-lessons.md#three-criteria-a-static-analyser-structurally-cannot-reach)

A remedy applied at ONE call site when the behaviour is reachable from several is this repo's most expensive recurring shape. Confirm a fix by its diagnostic MARK, never a green result. [Table →](docs/operational-lessons.md#a-fix-applied-at-one-call-site-when-the-behaviour-reaches-several)

A hand-written field list silently skipped `routeChange` (an object, not an array) in two tools. Derive the list from an exhaustive `Record<Union, ...>` instead. [Incident →](docs/operational-lessons.md#a-list-of-fields-to-check-and-the-one-field-with-a-different-shape)

A comment naming an ambiguity, above code that resolves it by assumption, cost real findings three times. Find the signal that is NOT ambiguous instead. [Table →](docs/operational-lessons.md#a-comment-that-names-an-ambiguity-above-code-that-resolves-it-by-assumption)

A 1-in-125 contaminant slipped past `gate:stability` because `repeat-capture` never compared the two interaction-evidence fields. Both gaps are fixed. [Incident →](docs/operational-lessons.md#two-blind-spots-let-a-1-in-125-contaminant-into-the-corpus)

A fixed `sleep()` expiring early once inverted a finding (a correct page read as "nothing announced"). Wait for the real condition; a remaining `sleep()` must only be a poll interval. [Detail →](docs/nvda-behavior-incidents.md#wait-for-the-condition-never-sleep-a-duration)

A mute NVDA accepts keystrokes and looks perfectly healthy, and the relay's port (6837) is held by the worker itself, so an open port proves nothing. `ensureSpeechChannel` asks NVDA to speak before every capture and restarts it if it does not. [Detail →](docs/nvda-worker-runbook.md#the-speech-channel-is-a-socket-and-a-dead-one-looks-exactly-like-a-healthy-nvda)

A guest whose NVDA is broken can produce ZERO failures — the worker's retry absorbs it. Watch `/health.vitals.recoveries`, not `failures`. [Incident →](docs/nvda-worker-runbook.md#a-guest-whose-nvda-is-broken-looks-perfectly-healthy-watch-recoveries)

A freshly booted worker used to fail its first capture, every time, invisibly retried by the run. The worker now retries once itself first. [Fix →](docs/nvda-worker-runbook.md#a-freshly-booted-worker-used-to-fail-its-first-capture-every-time)

NVDA's mute rate is stochastic and tied to host load, not a fixed lifespan — ~45% survived to the 25-capture recycle the worker had until A11-1046, which starts a new NVDA for every capture. [Measurements →](docs/nvda-worker-runbook.md#what-degrades-is-nvdas-speech-channel-not-the-vm-and-it-fails-on-a-survival-curve)

Recovery is keyed on `FAULT.*` codes, never on `error.message` — a reworded comment would silently break message-based matching in production. [Why →](docs/nvda-worker-runbook.md#recovery-is-keyed-on-fault-codes-never-on-message-text)

429 `a capture is already in progress` on every request means a wedged `busy` flag, not a dead machine — restarting NVDA repeatedly is what wedges it. [Detail →](docs/nvda-worker-runbook.md#the-worker-is-dead-is-usually-a-wedge-not-a-death)
## Housekeeping is automated — do not do it by hand

Anything a human has to remember is something that does not happen. What runs itself now:

- **Worker VMs** — a run starts what it needs and puts each back as it found it. Stopped is the
  correct resting state.
- **The dataset page server** is leased and refcounted — a one-case run once killed a server a 48-capture `evidence:check` was still using, silently, because Edge serves its own error page on a dead port. The last holder out stops it; a crashed holder cannot pin it forever. [Incident →](docs/operational-lessons.md#the-page-server-refcounting-incident)

- **NVDA and Edge** — every capture starts from a clean state (A11-1046): its own NVDA, its own Edge and its own copy of a
  profile made once per Edge version. After a capture answers, the worker ends both and prepares the next pair; a failed
  capture and an authenticated one end them before answering. An idle worker never restarts NVDA on a timer (see above for why).
  [`src/prepared-start.ts`](src/prepared-start.ts), [`docs/clean-start-a11-1046.md`](docs/clean-start-a11-1046.md)

**Three env vars govern where the page server lives and where a worker fetches from it, all with
sensible defaults you will not need to touch unless something is already using port 5050 or 8765:**

- `A11Y_PORT` — the port a `nvda-worker` instance itself listens on. Defaults to `8765`. Set it when
  running more than one worker process on the same host (each needs its own port), or when 8765 is
  already taken.
- `DATASET_PAGES_PORT` — the port the local page server (above) listens on and the port a worker is
  told to fetch dataset pages from. Defaults to `5050`. Set it alongside `A11Y_PORT` for the same
  reason: more than one concurrent run on one host, or a port collision.
- `DATASET_BASE_URL` — overrides the computed page-server URL outright. `hostPagesBase()` normally works this out itself; set this when that computation is wrong for your network. [Full detail →](docs/lab-cli.md#dataset_base_url-the-full-computation)

`pnpm run doctor` reports what it cannot fix: strays on the pages port, a VM running but not
answering, a run left mid-flight. It is read-only by design — it never kills anything — so the one
manual step left is acting on what it tells you.

`pnpm run lab:pipeline` runs the ordered stages of a capture/lab run and stops at the first failing stage. See [Lab Pipeline](docs/lab-pipeline.md#producing-evidence-is-a-pipeline-and-it-is-one-command) for the catalogue and fleet-consistency guards.

Every other `pnpm run <name>` script moved to [npm Scripts](docs/npm-scripts.md#every-other-command-and-when-you-would-reach-for-it). `docs/commands.md` covers the disjoint `scripts/*.mjs`-with-no-entry population.

`lab:status`, `lab:log` and `lab:fetch` exist because reading a job's own output once took eleven hand-written pipelines. Write reports to `runs/` and fetch them. [Detail →](docs/lab-cli.md#make-the-failure-bubble-up-or-you-will-dig-for-it-every-time)

Audit first, then fix — reasoning about a mechanism instead of measuring evidence cost a needless recapture twice in one evening. [Examples →](docs/lab-cli.md#the-order-that-would-have-saved-the-evening-audit-first-then-fix)

An unused Ansible extra var and an unrecognised CLI flag are the same defect: silently discarded, so the default runs and reports success. Fixed with declared `params` and `refuseUnknownFlags`. [Detail →](docs/guard-population-boundaries.md#a-flag-nobody-reads-and-an-extra-var-nobody-reads)

A cheap pre-check decides whether to bother running the real one; it is never licence to conclude the real one will pass. [Table →](docs/operational-lessons.md#a-guard-that-already-existed-and-a-weaker-check-substituted-for-it)
Two captures of a FROZEN page must be identical (A11-697). A request with `frozenPage` (`{}` or `{ "clock": "<ISO instant>" }`) captures in frozen-page mode: Edge starts on `about:blank` with `--host-resolver-rules` leaving only the page's own host resolvable, a guard session on the page target (held for the whole capture) registers a prelude that fixes `Date` (until `load`, then it runs on) and seeds `Math.random`/`crypto`, blocks every request to another host (IP literals included) and records it, the clean start is forced, and before the first read the capture waits for network idle plus a scroll pass. The marks are `frozenPageGuard`, `frozenPage` and `frozenPageBlocked` (origin, path and type, never a query string). It refuses `auth`; without the field nothing changes. [`src/frozen-page.ts`](src/frozen-page.ts)
## Environment facts
- ESM throughout (`"type": "module"`). `.ts` for the control plane, `.mjs` for the capture worker (it runs under plain Node on the VM) — see `docs/adr/0031-the-worker-ships-plain-mjs-with-no-build-step.md` for why, and what was rejected to get there.
- **The judge is our own trained scorer.** `JUDGE_BACKEND` defaults to `local` — the 27 KB of heads in
  `packages/scorer/models/screenreader-scorer/` over a frozen MiniLM encoder. `codex`, `anthropic` and `openai` remain
  available for comparison and are **never** the default.
  > It defaulted to `codex` until 2026-08-04 — a gate that does not exercise what ships is not a gate. `JUDGE_BACKEND=openai` also works against a local server (Ollama, LM Studio, vLLM). See `packages/cli/README.md` for the consumer-facing config, [the incident](docs/operational-lessons.md#judge_backend-defaulted-to-codex-until-2026-08-04) for why it mattered.

- Don't manually `taskkill nvda.exe` — let Guidepup own NVDA's lifecycle, or the speech-capture channel destabilises. Killing the worker with `Stop-Process` orphans its NVDA; guidepup quits it on the next cold start, but expect to see it.
- No NVDA and no Edge profile is carried from one capture to the next (A11-1046). `A11Y_REUSE_NVDA`, `A11Y_REUSE_BROWSER` and the request fields `reuseScreenReader`/`reuseBrowser` are accepted and change nothing.
- The guest is provisioned as an **appliance**: Windows Update may install but not reboot, and Edge's background mode, startup boost and auto-updater are off. It used to reboot itself mid-run and leak Edge processes.
Capture timing has TWO populations. On the ~12 s CORPUS capture the largest phase was `windowsActivate`, ~10 s / ~37%, when these were measured (before A11-1046, when keeping Edge alive was the only fix). On a REAL page it is ~0.3 s — one tenth of one percent — and `sweep` leads. [Both measurements →](docs/nvda-worker-runbook.md#capture-timing-and-the-windowsactivate-cost-analysis-from-environment-facts)
## The capture path — `capture-probes.ts`, `capture-pure.ts`, `browser-session.ts`

**These rules govern `src/capture-probes.ts`, `src/capture-pure.ts` and `src/browser-session.ts`** (moved here from a retired role brief, #2406, so they load for whoever edits those files).

- **`capture-probes.ts`** holds the ~30 probes and the order they run in. It is the most consequential file on the path, because **a probe's evidence is decided by where it sits in the sequence**.
- **`capture-pure.ts`** holds the pure verdicts a probe's evidence is turned into: the half that can be tested without NVDA, and therefore the half that must be.
- **`browser-session.ts`** is the CDP side: censuses, the focus-event log, anything evaluated in the page.
- **A probe field has three states where two would be tempting.** *Confirmed false* and *could not determine* never share a value, and a skip names its reason.

**A merge under `src/` makes the fleet STALE**: `worker:code` reads it, and the documented response is `fleet:deploy`, which reboots every guest and is the fleet driver's command, not an engineer's. So a change here is committed and held for a recapture window, not merged into a running capture; say so on the row and hand it to the agent that drives the fleet, as a row write.

**Say which half of a claim you proved.** This code can prove a pure function and prove an ordering; it cannot prove that a blur leaves NVDA's tab ring where it expects, which needs a real capture. Name the two every time — *certain: the asymmetry and the missing containment; unknown: the rate* is the shape — and route the unknown half to the fleet's driver instead of settling it by argument.

## The repository (moved here from the old root `README.md`, #3748)

The repository root IS the published package, `@a11ign/screenreader-worker` (**AGPL-3.0-or-later**; `README.md` is its npm page and is
shipped in the tarball), and `src/nvda-speech/` beside the worker's code holds the Python port of NVDA's announcement composition:
**GPL-3.0-or-later** (derived from NVDA; an SPDX line on each `.py`), never part of the tarball. It is not a package: there is no
workspace file and no second `package.json` (ADR 0043, Decision 7), and CI's `layout-check` step keeps it so. Both came from
[`a11ign/a11ign`](https://github.com/a11ign/a11ign) with their history.

The worker is at the root so that a clone of this repository at `packages/nvda-worker` on a guest puts `src/` where the guests read it
(`run-server.cmd`'s `cd /d %~dp0..\..\..`, the stamp, the Ansible tasks): **do not move `src/`.**

**The worker has no authentication.** Anyone who can reach its port can drive the browser and the screen reader on that machine
(`SECURITY.md` in `a11ign/a11ign` says what else somebody must know first). Run it only on a machine and a network you control.

```bash
pnpm install --frozen-lockfile
pnpm test        # what the `gate` check runs on every pull request and merge-queue entry
```

`main` takes pull requests only, each with one approving review, through the merge queue. This repository releases on its own, not with
`a11ign/a11ign`: a change that should reach npm carries a changeset (`pnpm exec changeset`); **its merge is the release**, with no version
pull request (`.github/workflows/release.yml`, `.changeset/README.md`). The publish uses npm trusted publishing over OIDC with provenance
and no stored token.

**A worker change that touches capture timing, focus, frozen mode or NVDA handling, once released, is smoked on ONE box before any multi-box trial or gate (A11-707).** 0.22.0 held the page's clock and every capture then failed (`reportFocus timed out`, `NVDA read ""`); unit tests and a real Chromium could not see it, because only a real NVDA reads the browser-side accessibility tree. The smoke is after the release and before the trial, not before the merge: control trials only npm-published worker versions, and no pre-release is published for this. There is no CI gate (hosted runners cannot reach the fleet). The author of the change runs it, about 5 minutes, one box:

1. Pick one free box (`fleet lease list`). In `a11ign`, on a throwaway branch that descends from the core commit the box is on (a deploy only moves a guest forward), set `@a11ign/screenreader-worker` in `package.json` (range and override) to the released version and run `pnpm install`; push it. Its head is `--trial-core`.
2. In control: `pnpm run fleet:deploy -- --limit=<box> --trial=nvda-worker@<version> --trial-core=<sha> --allow-protocol-change`, then `pnpm run fleet -- capture submit --pages <pages 18100 and 18114> --body-json <body with "frozenPage": {}> --boxes <box> --passes 1 --trial nvda-worker@<version> --label <ticket>`.
3. Pass: both captures are `done`, no record carries `reportFocus timed out` or `NVDA read ""`, NVDA's transcript is not empty, and a focus report is present. Quote the job id and the result on the ticket and in the trial's pull request.
   Pass ALSO requires structure found on every page that has it (A11-711): at least one smoke page has headings or links (the smoke cannot see the failure otherwise), and no capture failed with `structure-sweeps-skipped`. Fetch the job with `fleet job fetch <id> --to <dir>`, then run `a11ign-gate-report --dir=<dir>/<id> --baseline=<dir>/<the last good gate's job>` (screenreader-fleet's bin, which takes only the `=` form; 0.11.0, the release pinned on 30 December, does not ship it, so install a later one in a scratch folder; the last good gate is the `job` of the newest report in control's `src/worker-agreement/`, fetched the same way). Its last line must be `CORRECTNESS: ok` and `withStructure` at least 1. Quote the report's whole output on the ticket with the job id.
4. On failure the box returns to the last good version (the same deploy with that trial) and the change is reverted forward at once; no multi-box trial or gate runs on it.
