---
"@a11ign/screenreader-worker": patch
---

`A11Y_NVDA_LOG_LEVEL` now writes `[general] loggingLevel`, the key NVDA 2026.1.1 reads; it wrote `logLevel`, which NVDA ignores, so the switch never worked. The accepted levels are NVDA's five: `DEBUG`, `IO`, `DEBUGWARNING`, `INFO` and `OFF` (`IO` is new; `WARNING` and `ERROR` are refused, because NVDA would replace them with `INFO`). NVDA reads the level when it starts, so one reboot with the variable set is needed, and clearing the variable does not restore the earlier level.
