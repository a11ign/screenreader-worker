# A11-903: the buffer refresh is pressed in the mode NVDA is in

On the boxes, worker 0.29.1 read 18181's 47 lines with our NVDA, and its first line differed from guidepup's: guidepup's started
"out of edit, " and ours did not. Ours left focus mode before `NVDA+F5`, so NVDA refreshed its buffer; guidepup does not, so the
key reaches the page. The toggle is removed. The mode check before each read-through stays.

Acceptance:

```bash
pnpm exec rstest src/read-in-browse-mode src/own-nvda src/blank-transcript src/screen-reader
pnpm run typecheck
pnpm exec eslint .
```
