/**
 * The files that make up the worker's code version — ONE definition, deployed with the worker.
 *
 * There were two copies of this list and a third derived by regex: `server.ts` hashed it for `/health.code`,
 * `check-worker-code.mjs` hashed it on the host to compare, and `deploy-worker.mjs` parsed the second one's
 * SOURCE to know what to push. Every copy had to agree on the contents **and the order**, or `/health.code`
 * compares a different set than was deployed and reports a mismatch that means nothing.
 *
 * The deploy script's own comment said why that mattered: "a file missing from the list deploys invisibly."
 * That is this repo's most expensive recurring shape — a fix applied at one site when the behaviour reaches
 * several — so the list is a module now, and it is in its own list so it is hashed and pushed like the rest.
 *
 * Order is part of the contract: the hash is a sha256 over the file contents in sequence.
 */
export const WORKER_FILES = [
  "capture-core.ts",
  // Split out of `capture-core.ts` so portable/host-side code can import CAPTURE_PROTOCOL_VERSION
  // directly instead of regex-scraping this file's text — architecture-audit.md §5, item 3. `capture-core`
  // imports it, so the guest runs it and it is hashed and deployed like every other worker file.
  "protocol-version.ts",
  // A11-1161: a frozen Edge: the watch (`capture-setup.ts` and `server.ts` import it), the look at its window thread, and the DevTools calls
  // still open (every module that opens a socket to the browser imports that).
  "edge-freeze.ts",
  "edge-thread-look.ts",
  "nvda-frozen-stack.ts",
  "cdp-calls.ts",
  // A11-1061: the errors only the box knows; `server.ts` and `capture-setup.ts` import it.
  "box-errors.ts",
  // A11-1183: what a crashed Edge's dump says; `box-errors.ts`, `capture-setup.ts` and `earlier-attempts.ts` import it.
  "edge-crash-dump.ts",
  // Split out of `capture-core.ts` 2026-09-05 (browser/NVDA lifecycle, and structural-navigation/probes
  // respectively). The guest runs both -- `capture-core.ts` imports from each -- so they are hashed and
  // deployed like every other worker file, on the same rule `desktop-prepare.ts` and `field-match.ts`
  // above already record: a file missing from this list deploys invisibly.
  "capture-setup.ts",
  "capture-window.ts",
  "capture-window-devtools.ts",
  "capture-window.types.ts",
  // A11-814: the worker's screen-reader interface and guidepup behind it. `capture-setup.ts` imports both. Guidepup-free.
  "screen-reader-session.ts",
  "guidepup-session.ts",
  // A11-814: OUR NVDA behind the same interface, and the per-capture choice between the two. `capture-setup.ts` and
  // `server.ts` import them, so the guest runs them. Guidepup-free.
  "screen-reader-backend.ts",
  // A11-1122: which speech answers a key; `own-nvda/session.ts` imports it.
  "page-speech.ts",
  // A11-1133: a key with no answer stays open to one until the next key; `own-nvda/session.ts` imports it.
  "own-nvda/late-answer.ts",
  // A11-1133: the press waits over the phrase log; `capture-probes.ts` imports it.
  "press-answer.ts",
  "own-nvda/session.ts", "own-nvda/session.types.ts",
  // A11-1126: our NVDA's paced capture, for measuring; `capture-core.ts`, `server.ts`, `page-clock-session.ts` and `tab-walk.ts` import it.
  "own-nvda/pace.ts",
  "own-nvda/client.ts",
  "own-nvda/keys.ts",
  "own-nvda/reading-mode.ts",
  "own-nvda/speech-text.ts",
  "own-nvda/tree-recording.ts", "own-nvda/tree-recording.types.ts",
  "own-nvda/lifecycle.ts",
  // A11-801: a stale kept NVDA is replaced before it is read, and a discarded attempt is kept apart. `capture-setup.ts` and
  // `server.ts` import them, so the guest runs them. Guidepup-free.
  "stale-screen-reader.ts",
  "earlier-attempts.ts",
  "capture-probes.ts", "capture-probes.types.ts", "capture-setup.types.ts",
  // A11-1183: the mark before each step of the keyboard's return, and the loop over the walk and that return; `capture-probes.ts`,
  // `capture-core.ts` and `server.ts` import them.
  "keyboard-return-steps.ts",
  "walk-return-loop.ts",
  // A11-913: the focus read before a quick-navigation key; `capture-probes.ts` imports it, so the guest runs it.
  "settled-focus.ts",
  // A11-915: a quick-navigation press that a page field cannot receive; `capture-probes.ts` imports it.
  "quick-nav-press.ts",
  // A11-943: the refresh key's guard; `capture-probes.ts` and `capture-setup.ts` import it.
  "browse-buffer-refresh.ts",
  // A11-913: NVDA's proof of browse mode after a probe; `capture-probes.ts` and `capture-setup.ts` import it.
  "browse-mode-proof.ts",
  // A11-1117: guidepup's NVDA's mode sounds; `capture-setup.ts` imports it.
  "mode-sound.ts",
  // A11-997: whether NVDA+F5 is pressed again before the first sweep; `capture-probes.ts` imports it.
  "refresh-before-sweeps.ts",
  "capture-pure.ts",
  "sweep-page-extent.ts",
  // Which walks a structure sweep makes (A11-695); `capture-probes.ts` imports it, so the guest runs it. Guidepup-free.
  "sweep-walk-plan.ts",
  "sweep-only-line.ts",
  "sweep-only-line.types.ts",
  // Where a forward walk from the top meets the backward one (A11-804); `capture-probes.ts` imports it, so the guest runs it. Guidepup-free.
  "sweep-meeting.ts",
  // Whether a sweep has found its place again after a cancelled key (A11-918); `capture-probes.ts` imports it. Guidepup-free.
  "sweep-place.ts",
  // The Tab walk's pure decisions (A11-666); `capture-probes.ts` imports it, so the guest runs it.
  "tab-walk.ts",  "tab-walk.types.ts",
  "focused-stop-name.ts", "focused-stop-name.types.ts",
  // A11-726: a focus read that degrades to "unread", and a navigation load that does not need the load event. `capture-probes.ts` and
  // `browser-session.ts` import them, so the guest runs them. Guidepup-free.
  "focus-read.ts",
  "navigation-load.ts",
  // The structure self-check (A11-711): a page with structure whose sweeps found none of it fails the capture.
  // `capture-core.ts` imports it, so the guest runs it. Guidepup-free.
  "structure-self-check.ts",
  // A11-1046: a capture NVDA read through UIA fails. `capture-core.ts` imports it. Guidepup-free.
  "read-through-uia.ts",
  // A11-750: a capture that ends on the browser's error page fails. `capture-core.ts` imports it. Guidepup-free.
  "ended-on-error-page.ts",
  // Clean, calmed captures (A11-667); `browser-profile.ts`, `browsers.ts` and `browser-session.ts` import it.
  "clean-capture.ts",
  // A11-1046: every capture's clean start: its record, the start made ahead and each capture's own profile.
  "clean-start.ts",
  "prepared-start.ts",
  "seed-profile.ts",
  // A11-698: the modal-dialog rule the focus reset and the walk share.
  "dialog-at-start.ts",
  // A11-743: the page dialog watch and the shape of its events; the guest runs both.
  "capture-events.ts",
  "dialog-watch.ts",
  "buffer-quiet.ts",
  // A11-973: our NVDA's document check and the route probe's wait; `capture-setup.ts` and `capture-probes.ts` import them.
  "document-focus.ts",
  "route-document.ts",
  "press-rest.ts",
  // A11-1049: the two-signal wait after a press, and its page watch; `capture-probes.ts` imports them.
  "end-of-speech.ts",
  "page-after-press.ts",
  "page-changes.ts",
  // A11-1124: records where the page and NVDA each have the focus before NVDA+Tab; `page-changes.ts`, `clean-capture.ts`,
  // `screen-reader-backend.ts` and `own-nvda/session.ts` import it.
  "focus-place.ts",
  "page-caught-up.ts",
  // A11-867: the same watch inside the page's frames; `browser-session.ts` imports it.
  "dialog-frame-watch.ts",
  "pre-walk-dialog-state.ts",
  "pre-walk-dialog-state.types.ts",
  "page-settle.ts",
  "page-settle.types.ts",
  "walk-start-reload.ts",
  // A11-1046: says whether the page is still as its last load left it; `browser-session.ts` imports it.
  "page-state-watch.ts",
  // A11-1076: what the browser says is on the page, and the gate that asks it after the read; `browser-session.ts` and
  // `capture-core.ts` import them.
  "page-content.ts",
  "page-not-read.ts",
  // A11-933: the page's own first link, for the heading probe's mark; `capture-probes.ts` imports it.
  "page-top.ts",
  // A11-808: the press step's decisions and order; `capture-probes.ts` imports it.
  "press-last.ts",
  // A11-782: names the sweep that changed the page; `capture-probes.ts` imports it.
  "sweep-growth.ts",
  "sweep-budget.ts",
  // A11-724: the hard timeout and the failure answer, run by `server.ts`.
  "hard-timeout.ts",
  // End the profile's browser before the clean-state step deletes its files (A11-679); `clean-capture.ts` and
  // `capture-setup.ts` import it, so the guest runs it.
  "profile-release.ts",
  // Split out of `server.ts` so a Linux test can import it without reaching guidepup; the guest runs
  // it, so it is hashed like every other worker file. `code-version.test.ts` refused the split until it
  // was listed here, which is that guard working.
  "file-version.ts",
  // Split out of `server.ts` so a Linux test can import the entry-point test without importing the server, which
  // starts its samplers and warm-up on load. `server.ts` imports it, so the guest runs it and it is hashed.
  "is-entry-point.ts",
  // An abandoned capture holds the worker busy until its orphan has ended (A11-691). `server.ts` imports it, so a
  // guest without it cannot start; guidepup-free so a Linux test runs it.
  "abandoned-capture.ts",
  // A11-1046: the marks and waits around a capture's start; `server.ts`, `capture-setup.ts` and the own NVDA import it.
  "start-timing.ts",
  // Frozen-page mode (A11-697): `server.ts` and `capture-setup.ts` import it, so the guest runs it and it is hashed.
  "frozen-page.ts",
  "page-memory-rule.ts",
  // A11-974: `frozenPage.holdTimers`; `frozen-page.ts`, `browser-session.ts`, `settled-focus.ts` and `dialog-frame-watch.ts` import it.
  "held-timers.ts",
  // A11-985: the held page's clock (`held-timers.ts` and `frozen-page.ts` import it) and the session that moves it
  // (`capture-setup.ts` imports it).
  "page-clock.ts",
  "page-clock-session.ts",
  "browse-mode-guard.ts",
  "configured-walk-focus.ts",
  "server.ts",
  "server-log.ts",
  "worker-recovery.ts",
  "capture-faults.ts",
  "error-text.ts",
  "capture-results.ts",
  "diagnostics.ts",
  "browser-profile.ts",
  "nvda-logging.ts",
  "desktop-dialogs.ts",
  // Split out of `server.ts` so a Linux test can import `prepareDesktop` without reaching guidepup; the
  // guest runs it (`server.ts` imports it for the real capture path), so it is hashed like every other
  // worker file. Same shape as `file-version.ts` above, for the identical reason.
  "desktop-prepare.ts",
  // The display mode and adapter, sampled on a timer so `/health` never shells out (#2673). `server.ts` imports
  // it, so a guest without it cannot start; guidepup-free for the same reason as the two files above.
  "display-sample.ts",
  // The capture browser's memory guard (A11-650). `server.ts` imports both, so a guest without them cannot start;
  // guidepup-free for the same reason as the files above.
  "browser-memory.ts",
  "browser-guard.ts",
  "browser-guard.types.ts",
  "js-dialog-watch.ts",
  // The Edge-updater guard's record, read for `/health` (#5021). `server.ts` imports it, so a guest without it
  // cannot start; guidepup-free for the same reason as the files above.
  "edge-updater-guard.ts",
  // The forms-config matcher (ADR 0024). capture-core imports it, so a guest without it cannot start —
  // which is exactly what `worker-files.test.ts` caught when this line was missing.
  "field-match.ts",
  "powershell.ts",
  "window-focus.ts",
  // A11-990: the windows at a capture that got no document; `capture-setup.ts` imports it.
  "window-snapshot.ts",
  "windows-trim.ts",
  "window-title.ts",
  "page-targets.ts",
  "browser-session.ts", "browser-session.types.ts",
  "browsers.ts",
  "pointer.ts",
  // ADR 0038's login interpreter and CDP driver. `capture-core.ts` and `server.ts` import it, so a guest without
  // it cannot start — the same reason as every file above.
  "auth-flow.ts",
  // What `auth-flow.ts` imports for a login the CLI sends as a `loginBlock` (a11ign#4998): the screen loop (pure), and the authenticator
  // code it types (`totp.ts`, from the secret `otpauth.ts` reads). A guest without them cannot import `auth-flow.ts`, so cannot start.
  "screen-loop.ts",
  "totp.ts",
  "otpauth.ts",
  // The seam between `capture-core.ts` and `auth-flow.ts`: it reaches the browser session and the capture's marks,
  // which the interpreter deliberately does not. `capture-core.ts` imports it, so it is deployed like the rest.
  "capture-auth.ts",
  // A11-1138: the page timeline, off unless a request asks: `capture-core.ts` and `server.ts` import it, so the guest runs it.
  "page-timeline/record.ts",
  "page-timeline/request.ts",
  "page-timeline/page-script.ts",
  "page-timeline/trace.ts",
  "page-timeline/window.ts",
  "page-timeline/window.types.ts",
  "page-timeline/join.ts",
  "page-timeline/bounds.ts",
  "page-timeline/devtools.ts",
  "page-timeline/listeners.ts",
  "page-timeline/style-rule.ts",
  "page-timeline/assemble.ts",
  "page-timeline/recorder.ts",
  "worker-files.ts",
  "code-version.ts",
];
