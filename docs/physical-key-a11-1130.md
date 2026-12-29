# A11-1130: a key our reader presses carries its physical key

The add-on pressed every key with scan code 0, so a page read an empty `KeyboardEvent.code` (`focus-place-a11-1124.md`).
`a11ign/nvda-speech-stream#46` gives each key the scan code Windows holds for it. This is what one box saw of that build.

**A key both readers send now gives a page the same `code`, and 18633's eight stops agree.** Typed text differs: ours gives the
keyboard's `code` and guidepup none.

## Set-up

Box `a11y-worker-7`, 29 December 2026. Worker 0.39.5 (a trial, code `343b57037dcd232b`), Edge 156.0.4314.42, NVDA 2026.3.2,
Windows 26300.9711, our add-on from run 52580393905. **38 minutes** of box time, of 45: woken 18:22:49Z, back on the
manifest (code `e0750baae1d7c498`, protocol 52, our NVDA taken off) 19:01:08Z.

| Page | ours | guidepup |
|---|---|---|
| `focus-place/keyed-slider.html` | fj-20261229T182829Z-3686c7 | fj-20261229T182834Z-16fb8e |
| `physical-key/keys.html` | fj-20261229T182846Z-1ccd66 | fj-20261229T182858Z-16a902 |
| 18633 | fj-20261229T184049Z-24c544 | fj-20261229T184054Z-2e041c |

`physical-key/serve.ts` served the first two pages and wrote down every `keydown` of `keys.html`, one list a reader.

## The slider

Both readers say "second slide, code Tab, … off screen" and the same of the third. Before the change ours said `code none` and
not "off screen" (fj-20261229T172545Z-037bd0, build 52333225670).

## 18633

122 Tab stops each, and the two lists of announcements are the same at every one. Stops 72, 73, 75 and 77 to 81
(counting from 0) say "off screen" under both.

## Every key that reached `keys.html`

84 `keydown`s under ours, 424 under guidepup.

| key | code | location | repeat | modifiers | ours | guidepup |
|---|---|---|---|---|---|---|
| Tab | `Tab` | 0 | false | none | 25 | 25 |
| Escape | `Escape` | 0 | false | none | 23 | 23 |
| Enter | `Enter` | 0 | false | none | 1 | 1 |
| Space | `Space` | 0 | false | none | 1 | 1 |
| ArrowDown | `ArrowDown` | 0 | false | none | 1 | 1 |
| ArrowRight | `ArrowRight` | 0 | false | none | 1 | 1 |
| Delete | `Delete` | 0 | false | none | 1 | 1 |
| Home | `Home` | 0 | false | ctrl | 2 | 2 |
| a | `KeyA` | 0 | false | ctrl | 1 | 1 |
| h | `KeyH` | 0 | false | none | 1 | 1 |
| k (passed to the page) | `KeyK` | 0 | false | none | 1 | 1 |
| k, i, t, s, g, r, n (typed, one each) | `KeyK`, `KeyI`, … | 0 | false | none | 7 | 0 |
| e (typed) | `KeyE` | 0 | false | none | 3 | 0 |
| k, i, t, s, g, r, n, e (typed) | (empty) | 0 | false | none | 0 | 10 |
| 1 to 6 (typed, one each) | `Digit1` … `Digit6` | 0 | false | none | 6 | 0 |
| 1 to 6 (typed, one each) | (empty) | 0 | false | none | 0 | 6 |
| Control | `ControlLeft` | 1 | false | ctrl | 3 | 305 |
| Shift | `ShiftLeft` | 1 | false | shift | 0 | 31 |
| Alt | `AltLeft` | 1 | false | ctrl+alt | 0 | 7 |
| Unidentified | (empty) | 0 | false | none | 7 | 0 |
| Unidentified | (empty) | 0 | false | ctrl | 0 | 2 |
| Unidentified | (empty) | 0 | false | ctrl+alt | 0 | 5 |

## What differs, and why

The first eleven rows are equal. The rest are these, and none is a scan code:

- **Typed text.** guidepup types through `WScript.SendKeys`, which gives the page an empty `code`. Ours gives each character the
  `code` a keyboard would. The ticket's Decisions hold typed text to a keyboard's `code`, not to guidepup's.
- **Modifiers pressed alone.** guidepup presses a Control before each action, and the Control, Shift or Alt of a key NVDA runs
  as a script. Ours runs the script and sends nothing. Its three Controls are those of Control+a and the two Control+Home, with
  the same facts as guidepup's. The Decisions leave these out of the count.
- **`Unidentified`.** NVDA's own placeholder: when it takes the main key of a chord whose modifiers could act alone, it sends the
  unused key `VK_NONE` so the application sees that something was pressed (`keyboardHandler.py`,
  `KeyboardInputGesture.executeScript`). Seven under each reader, the same `key`, `code`, `location` and `repeat`. The modifier
  flags differ. **The limit, in plain words:** a person's own keyboard holds Ctrl+Alt while NVDA runs such a script, and our
  reader presses no modifier for it, so a page that acts on `ctrlKey` or `altKey` of an `Unidentified` `keydown` can still
  tell the readers apart. The ticket's Decisions accept this: these flags are listed and not counted, and pressing a script
  chord's modifiers is filed only if a later comparison finds a page whose speech differs for it.

## Keys that did not reach the page

Of `src/own-nvda/keys.ts` and of `press`, on this page:

- **Quick navigation** (`f`, `m`, `d`, `l`, every Shift+letter; `e`, `g`, `r`, `t` other than as typed text): NVDA takes them as
  commands in browse mode.
- **NVDA keys** (NVDA+f7, control+space, numpad6, upArrow, f5, tab, t, space): NVDA's own commands.
- **Table moves** (control+alt+arrows): NVDA's commands inside a table. What the page gets is the `Unidentified` above.
- **Keys inside the Elements List** (Alt+letter, Tab, Home, ArrowDown): they go to NVDA's own dialog.
- **Control+End**, the worker's caret anchor: NVDA moves its own caret in browse mode.
- **Most presses of Control+Home and ArrowDown:** the same. Only those pressed in focus mode reached the page, two and one.
- **Shift+Tab** was pressed by no probe on this page, so this run says nothing of it. `test/physical-keys.mjs` of
  `nvda-speech-stream` checks it on real Windows and Edge, in the build's own run.

## The build, for the next measurement

Run 52580393905 (`32c2ed92`), add-on fingerprint `2e0510018adc`, listed in `src/own-nvda/builds.ts`. It also holds A11-1075's
repair of a lost document, which 52333225670 does not: a comparison with captures of the older build has two differences.

The pin file is kept on the agents host at `~/.local/share/a11ign/fleet-records/a11-1130/own-nvda-pin.json`, with a copy of the
artifact beside it, and the build's files are on the control plane in `/var/lib/a11y/own-nvda/a11-1130/`:

```json
{
  "repository": "a11ign/nvda-speech-stream",
  "runId": 52580393905,
  "commit": "32c2ed92cbafaac7149870cc7d448db9fc2eb8f8",
  "artifact": "nvda-2026.3.2-a11ign",
  "archive": "a11-1130/nvda-2026.3.2-a11ign.zip",
  "archiveSha256": "d1d8a1e63cfacd23ab3ab5e28c11524bbb01d0cc7043f2038d50d39de551a174",
  "fileList": "a11-1130/nvda-2026.3.2-a11ign.files.sha256",
  "fileListSha256": "41504cbbe418a9bd92f5b6ef496c5df9f834b8d3cbd8eb64bd61400d28179909"
}
```
