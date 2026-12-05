# Source baseline (no builds or performance tests)

Measured from checked-out Alpha Git-tracked files in `v5/apps/` before Beta 5 optimization; excludes untracked files and installed dependencies. These are source sizes, **not** WeChat package or runtime metrics.

| Source | Head | Registered pages | Cloud function folders | Tracked files | JS/WXML/WXSS/JSON bytes | Image bytes |
|---|---|---:|---:|---:|---:|---:|
| Admin | `2672c4f` | 21 | 6 | 209 | 1,023,536 | 1,198,971 |
| Guest | `cd70932` | 8 | 2 | 138 | 466,363 | 1,198,971 |

32 shared image paths have identical content hashes (1,198,971 bytes per app). Seven JavaScript files exist in each `clientAuth` folder; dedupe only after checking actual imports and deploy packaging. Admin `manageApplications/index.js` is over 2,200 lines. `wx-server-sdk` package versions differ (`~3.0.4` and `~2.6.3`); do not mechanically upgrade. The original Beta source contains user changes and inaccessible cloud placeholders and is not the measured baseline.

No cloud-operation counts, memory, load latency or actual packaged size measured. No tests, builds, emulator, Preview or cloud operations run.
