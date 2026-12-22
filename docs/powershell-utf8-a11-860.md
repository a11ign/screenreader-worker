# One-box smoke of the UTF-8 PowerShell helper (A11-860)

Release `@a11ign/screenreader-worker@0.26.8`, which holds step 1 (#190), smoked on `a11y-worker-6` on 2026-12-22 by the A11-707 procedure in `CLAUDE.md`.

**The smoke passed. It shows that captures still work. It does not show the encoding fix:** step 1's `powershell-windows` CI job proves that, on real Windows PowerShell 5.1.

## What ran

| | |
|---|---|
| box | `a11y-worker-6`, a trial owned by A11-860 |
| trial core | `a11ign` `fe7fda51d80bf9e319febaf5da0384922e6a7096` (branch `trial/a11-860-core-worker-0.26.8`, on the manifest's core `684de51056d3`) |
| worker code | `5936b67530156a24` (manifest, 0.26.0) to `d069d43c182119c2` (0.26.8) and back |
| capture protocol | 41 to 45 and back |
| NVDA, Edge, guidepup | 2026.3.2, 156.0.4314.42, 0.41.1, the same on both releases |
| job | `fj-20261222T174619Z-0e0458`: pages 18100 and 18114, one pass, `--steps 600`, `"frozenPage": {}` |
| gate baseline | `fj-20261222T111137Z-195a1c` (`src/worker-agreement/0.26.0.json` in control) |

## `environment.windowsVersion`

Read from the box's `/health` with control's own `probeWorker` (`src/fleet-status.ts`); `fleet:status` prints only the build.

| when (UTC) | worker code | `windowsVersion` | `windowsBuild` |
|---|---|---|---|
| 17:42:00, before the deploy | `5936b67530156a24` | `Microsoft Windows 11 Pro 10.0.26300` | 26300.9711 |
| 17:46:13, on the trial | `d069d43c182119c2` | `Microsoft Windows 11 Pro 10.0.26300` | 26300.9711 |
| 18:08:09, put back | `5936b67530156a24` | `Microsoft Windows 11 Pro 10.0.26300` | 26300.9711 |

Identical, so this part of the capture cache key did not move.

## Result

Both captures are `done` (HTTP 200), and none failed. Neither record holds `reportFocus timed out`, `NVDA read ""` or `structure-sweeps-skipped`.

| page | transcript entries | headings | links | Tab-walk focus reports |
|---|---|---|---|---|
| 18100 | 90 | 17 | 51 | 66 |
| 18114 | 361 | 39 | 84 | 150 |

`a11ign-gate-report` (screenreader-fleet 0.16.5), whole output:

```
captures                 2   baseline   124
failed                   0   baseline     6
withStructure            2   baseline   124
allSweepsSkipped         0   baseline     0
emptyWithStructure       0   baseline     0
dialogAtStart            1   baseline     8
walk endings         {"left-page":1,"cap":1}
baseline endings     {"left-page":74,"stalled":24,"cap":26}
CORRECTNESS: ok
```

## Putting the box back

The first put-back did not finish. It ran as the control plane's systemd unit `a11y-fleet-deploy`, and at 18:02:35, during its `Reboot` task, another run's put-back of `a11y-worker-8` stopped that unit and started its own under the same name. The command here still exited 0 and printed `deploy.yml completed`. The box came back serving the manifest's code, but its trial record stayed.

The put-back was run again on the idle unit: `ok=34 failed=0 unreachable=0`, `a11y-worker-6` at `684de51056d3` serving `5936b67530156a24`, `trial put back: a11y-worker-6 read back on the manifest; their trial records are cleared`, and `trials.json` on the control plane was empty.

All three deploys (the trial and both put-backs) passed `--ref=main`, `--allow-protocol-change` and `--allow-offline` for `a11y-worker-2` to `5`, which are parked. Those four were not woken.
