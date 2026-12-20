---
"@a11ign/screenreader-worker": patch
---

The configured form's three walks (the fill, the `open:` control and the `submit:` control) end on NVDA's "no next form field", on silence, or on 25 identical announcements in a row, no longer on the first repeated announcement: two controls announced alike ("Add to basket, button" twice) no longer leave every later field `unbound` or the `open:` control not found, and a missing submit ends at the page's end instead of after 150 stops (A11-749). `formFill.stopped` can now be `silent` or `repeat` as well as `exhausted`. The `submit:` walk presses a button of the submit's name before any other control of it, so a form whose box and button are both named "Search" records `Search, button` in `formChanges[].control`, not the box; a form with no such button still submits on Enter in its box. The `configuredForm` mark of a submit carries `submitRole` (`button` or `not-a-button`). The capture protocol is now 35.
