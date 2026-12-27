---
"@a11ign/screenreader-worker": minor
---

The release says which builds of our NVDA's add-on it takes. `node dist/own-nvda-build.mjs` answers for the install on a box, and with `--list` for a build's file list, so a deploy can fail on an add-on the worker would refuse instead of the first capture that asks for our NVDA. A build the release does not list is refused.
