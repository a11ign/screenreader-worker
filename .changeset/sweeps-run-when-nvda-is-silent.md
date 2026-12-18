---
"@a11ign/screenreader-worker": patch
---

The structure sweeps run again (A11-710). `ensureBrowseMode` no longer presses NVDA+Space and waits for the words "browse mode", which a default NVDA never speaks (it plays a sound), so it refused every sweep. Focus decides: the check blurs and presses Escape when focus would type, and is established when focus then reads clear. NVDA saying "focus mode" still vetoes. The no-typing guarantee (per-key focus read, input watch) is unchanged.
