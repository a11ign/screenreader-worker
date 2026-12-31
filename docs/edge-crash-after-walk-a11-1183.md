# Edge's crash in the load after the Tab walk: what was tried (A11-1183)

31 December 2026. One trial box, `a11y-worker-9`, worker release 0.46.1, Edge 156.0.4314.42, page `http://192.168.1.108:18511/`,
our own reader. Every job is labelled `A11-1183`.

## Answer

* **The call:** the load after the walk (`navigate` in `takeKeyboardBack`). This comes from the marks in the records of real
  crashes made before this release, read with the code (below). **No real crash happened under the new step marks**, so they have
  not named one themselves.
* **The module: not found.** The loop ran 32 rounds and Edge did not crash. No real `browser-crashed` line with a module has come
  from a box.
* What in Edge ends, and what of ours brings it on, is still not known.

## Which call, and what is only a pattern

`dialogWatchCarried` is written inside the reload's `navigate` seam (`dialogKeepingSeams`, `src/capture-probes.ts`): after the
window was brought to the front and the tab stops were counted, and just before the load. In the two records of job
`fj-20261231T094140Z-26ffec` read again here (18145 pass 1, 18150 pass 1), the walk ends `left-page`, `dialogWatchCarried`
follows 35 and 57 ms later with `error: null`, and the next thing that needs the browser fails. So the browser was still
answering just before the load.

Pattern, not cause: the other forced loads of a capture use the same `navigate` and no crash is known there. What differs after
the walk is that the keyboard had just been in Edge's own controls.

## The crash by hand

Job `fj-20261231T121729Z-12b292`, body `walkReturnLoop: { seconds: 1, crashBrowser: true }`. DevTools' `Browser.crash` was sent
in the load after the first walk. The capture was taken again and answered `200` / `done`.

The earlier attempt:

```json
{ "fault": "browser-lost", "crash": { "dump": "read", "exceptionCode": "0x80000003", "module": "msedge.dll",
  "moduleVersion": "156.0.4314.42", "offset": "0x559bb20" } }
```

Its last step mark before the crash is `navigate`. The box's line, from `atomaut monitoring logs --match=browser-crashed`:

```text
2026-12-31T12:19:10.382Z a11y-worker-9 a11y-box [error] error=browser-crashed box=a11y-worker-9 job=fj-20261231T121729Z-12b292 reader=own exit=0x80000003 during=capture module=msedge.dll module_version=156.0.4314.42 offset=0x559bb20 exception=0x80000003
```

This shows that the dump is found and read on a box. Its exception code is the one of a requested crash, not the real crash's
`0xc0000005`, so its module and offset say nothing about the cause. That the profile is removed with the dump in it was not looked
at on the box; `src/edge-crash-dump-windows.test.ts` checks it in CI.

## A good capture is as fast as before

Time from `focusOrder` to `keyboardReturn`:

| Captures | Milliseconds |
| -- | -- |
| Three ordinary captures with the marks (`…121737Z-1f4653`, `…121750Z-194af4`, `…121804Z-1a84b7`) | 2,576, 2,514, 2,467 (median 2,514) |
| 18511 before, both passes of `fj-20261231T094140Z-26ffec` | 2,686, 2,511 |
| All 150 walks that left the page in that job, every page | 1,236 to 5,766 (median 1,916) |

The new median is inside that range, which is the check, and level with the same page before. It is above the median across all pages. `src/clean-start.test.ts` ("a capture that goes well starts no dump read") and
`src/keyboard-return-steps.test.ts` ("a marked reload makes the calls an unmarked one does") hold that the marks add no browser call.

## The loop

The body is that of an ordinary capture plus `walkReturnLoop`. Each job starts one NVDA and one Edge and repeats the walk and the
return.

| Job | `seconds` | Job time | Rounds | Left the page | Crashes |
| -- | -- | -- | -- | -- | -- |
| `fj-20261231T123424Z-1f32ca` | 540 | 9 min 43 s | 11 | 11 | 0 |
| `fj-20261231T123430Z-013e11` | 540 | 9 min 55 s | 11 | 11 | 0 |
| `fj-20261231T125519Z-2bf651` | 500 | 8 min 51 s | 10 | 10 | 0 |

32 rounds left the page, 0 crashed, in 28 and a half minutes of box time. With none in 32, the rate per round is below about 9%
(3/n, 95%). A11-1151 counted 2 crashes in 323 captures, about 0.6%, and at that rate 32 rounds show a crash about one time in six.
**This does not show that the crash is gone.** The loop also does not do what a capture does before its walk (the read-through and
the other probes), and it ran with our reader only.

## Next

A box on this release or a later one reads the dump of the next real crash. The line in Grafana then names the module and offset,
and the capture's step marks name the call. The fleet was still on 0.46.0 when this was written.
