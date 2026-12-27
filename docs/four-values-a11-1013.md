# Four values our NVDA never gave on 18128, 18129 and 18158 (A11-1013)

In A11-1005's 40 held pages (worker 0.30.7, NVDA 2026.3.2, frozen with `holdTimers`), both of guidepup's counted captures had
these and neither of ours did. The raw captures are on the agents host under `~/.local/share/a11ign/a11-1005/judged/<job>/`.
Line numbers in `src/` are those of the commit that adds this page; NVDA's are `source/speech/speech.py` of 2026.3.2.

## 18128, `interaction.focusReveal.revealedNames`: "5 suggestions available" (and the two names at the list's end)

**Ours. Fixed. Established.**

* The field is not speech. `walkToReveal` (`src/capture-probes.ts:5521`) reads Chromium's accessibility tree before and after a
  Tab, and `namesThatAppeared` (`src/capture-pure.ts:2205`) keeps what is new, up to 10 names. With one name fewer, the list
  ends elsewhere, which is all the second difference ("suggestions", "available") is.
* The name is a live region the page fills when its search box takes focus. An earlier Tab walk had filled it: our NVDA said it
  there (step 246) and not at the reveal walk's Tab onto the same box (step 275).
* Between the two walks both readers ask for a buffer refresh (`src/capture-setup.ts:747`). guidepup's key reached Edge and
  reloaded the page (`documentReplaced: true`, jobs `fj-20261226T175923Z-10874b` and `fj-20261226T182028Z-09d66f`), so its
  region was empty again. Ours was refused because NVDA was in no document (`whyNotPress`, `src/browse-buffer-refresh.ts:32`;
  the mark `browseBufferRefreshSkipped`, jobs `fj-20261226T175924Z-376b07` and `fj-20261226T182026Z-23b7a4`).
* The fix: where that refresh is refused for want of a document, the reveal walk loads the page again first, by the sequence the
  Tab walk uses (`reloadWhereRefreshRefused`, `src/walk-start-reload.ts`; the mark `revealStartReload`). A reload that leaves the page empty skips the reveal walk
  (`emptyAfterReload`). A page that does not hold the keyboard is not loaded again. That reason is now also given when NVDA is in no document **and** the page does not
  hold the keyboard, which before was recorded as the former: it is A11-943's case, where a reload emptied 18182.

## 18129, `structure.links[0]`: "content info landmark" before the footer's logo link

**Ours. Fixed. The mechanism is established; its trigger is likely, not proven.**

* NVDA says a landmark only on entering it: a control field is announced when it was not in the stack of the text last spoken
  (`getTextInfoSpeech`, `speech.py:1586-1588` reads that stack, `1697` announces what is not in it, `1992` saves it).
* Our link sweep's `Control+End` (`pressCaretToEnd`, `src/capture-probes.ts:2610`) landed on the footer's contact number and
  said "content info landmark" (step 77), so the `Shift+K` after it said the logo without it (step 78). Jobs
  `fj-20261226T181915Z-389482` and `fj-20261226T182128Z-232597`.
* The page's last element, "Back to Top", lies after the footer and is shown and hidden as the page scrolls. From there, the
  link up enters the footer and gets the landmark, which is guidepup's line (jobs `fj-20261226T181914Z-11733b` and
  `fj-20261226T182130Z-0cb358`). guidepup's log does not say where its `Control+End` landed.
* The census just before that key counted 63 links, the button among them, and NVDA landed before it: its buffer was
  likely behind the page.
* The fix: our NVDA's buffer is quiet for 100 ms, or 500 ms have passed, before a sweep's `Control+End`
  (`anchorAtSettledEnd`, `ANCHOR_QUIET`, `src/capture-probes.ts`). The `sweep` mark's `anchorQuiet` says how each wait ended.
  It costs at least 100 ms per end anchor. If a capture still lacks the landmark, that mark says whether the buffer changed
  during the wait; a longer wait is not the answer to a buffer that did not.

## 18158, `transcript[0]`: "clickable" before the first heading

**Not our reader's. No change.**

* "clickable" is said on entering a clickable control field (`speech.py:1697-1707`), against the same stack as above, so only
  in a document NVDA has not already spoken it from.
* In both counted guidepup captures the first NVDA+F5 reached Edge and reloaded the page (`documentReplaced: true`, jobs
  `fj-20261226T181837Z-2cd342` and `fj-20261226T200348Z-37a0d3`). In both of ours NVDA took the key
  (`src/capture-setup.ts:747`; jobs `fj-20261226T181839Z-144c98` and `fj-20261226T182039Z-35c01d`), as the step intends, and
  "clickable" had been said while the page loaded.
* It follows the reload, not the reader. guidepup's void capture of 18158 (`fj-20261226T182042Z-04c89c`) was not reloaded and
  has no "clickable". On 18130 the one capture of ours that was reloaded said "clickable, Top of page"
  (`fj-20261226T181902Z-25cb63`), and the others said "blank".
* Over all of A11-1005's captures the first refresh reloaded the page 15 times for each reader.
* Making ours say it would mean discarding NVDA's memory before the read. On 18114 our load-time speech also had "clickable"
  while neither reader's first line does (`fj-20261226T181911Z-08f4f5`), so that would break a page that agrees today.

## What is not checked

Nothing here has run on a box. The tests script NVDA and the browser. Two captures of each reader on the three pages, on a
trial of the release, are the check; on 18158 ours is expected to lack "clickable" still.
