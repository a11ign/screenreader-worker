---
"@a11ign/screenreader-worker": patch
---

The clean-state step ends the capture profile's browser before it deletes the profile's page-state stores. An earlier Edge that was still running held `Default/History` and `Default/Sessions` open, so two captures in a row failed `browser-state-not-cleared` and the gate job dropped the box (A11-679). Every process of the capture profile (matched on `--user-data-dir`, so an Edge on another profile is never touched) is ended with an awaited `taskkill /f /t`, and the worker waits up to 10 s for them to leave. A store that is still locked is retried once, after the processes are ended again, and only then is the capture refused. The refusal names the holder from the Windows Restart Manager, for example `held by msedge.exe (pid 4312)`, or says that no holder was found or could not be read. The blind 6 x 500 ms retry is removed.

A capture that fails before it reads the page now ends its browser and stops the screen reader, whatever the fault (a reused browser is still kept, as before). On `wrong-page` it ends the whole profile, because a launch onto a running profile hands the URL to the old instance and the window on screen is the earlier one. The marks are `profileProcessesEnded` (`found`, `remaining`, `waitedMs`, and `listError` when the process list could not be read) and, on `browserStateCleared`, `holders` and `attempts`.

`CAPTURE_PROTOCOL_VERSION` does not change: what a capture records is the same.
