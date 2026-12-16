---
"@a11ign/screenreader-worker": patch
---

A `formState` can name `open:`, a button that shows the form, such as "Show search". The configured pass presses it once, before it looks for the fields, and leaves it open. It is not pressed if it reads expanded or pressed, or is not a button, and it is not taken for a field or the submit of the same name. `interaction.formFill.open` says what became of it: `{ control, found, pressed, state, why }`. A request without `open` is handled as before.
