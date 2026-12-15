# Browser readiness benchmark

Run `bun scripts/bench-readiness.ts 20` with a display and the baseline commit available locally. An optional second argument selects another baseline revision. The harness loads that revision’s Browser.ts and the working version in separate Electron processes using temporary local pages. It measures each browser service call from dispatch request through the returned snapshot, including actual Chromium input and page scripts. It excludes fixture setup, model calls and rendering the panel.

Each scenario runs sequentially in the same hidden webview with the service’s visible-panel setting. Running several hidden windows concurrently caused intermittent missing text on the first insertion with both builds. The serial run models a single controlled panel. The harness checks the clicked element and the snapshot for each sample and fails if either is wrong.

## Local results

Linux, Xvfb, software rendering, 20 samples per case and version. Times are in milliseconds, using nearest-rank percentiles. Neither version returned stale snapshots or clicked the wrong target in this run.

| Scenario | d255b4a median | d255b4a p95 | Readiness median | Readiness p95 |
| --- | ---: | ---: | ---: | ---: |
| Type in a field | 518 | 523 | 111 | 117 |
| Menu enabled after 260 ms | 868 | 868 | 340 | 348 |
| Redirect after 150 ms | 868 | 870 | 616 | 618 |
| Unchanged screen | 867 | 868 | 517 | 518 |
| Continuous animation | 1566 | 1568 | 516 | 518 |

The animation case includes Chromium’s scheduling of input in a hidden webview. Its timing can vary with the display and compositor. Use these numbers for comparing the local fixtures only.
