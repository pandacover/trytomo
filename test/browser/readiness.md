# Browser readiness benchmark

Run `bun scripts/bench-readiness.ts 20` with a display and the baseline commit available locally. An optional second argument selects another baseline revision. The harness loads the browser service, target checks and readiness helpers for each revision in separate Electron processes using temporary local pages. It measures each browser service call from dispatch request through the returned snapshot, including actual Chromium input and page scripts. It excludes fixture setup, model calls and rendering the panel.

Each scenario runs sequentially in the same hidden webview with the service’s visible-panel setting. Running several hidden windows concurrently caused intermittent missing text on the first insertion with both builds. The serial run models a single controlled panel. The harness checks the clicked element and the snapshot for each sample and fails if either is wrong.

## Phase 1 measurements

Run `bun scripts/bench-readiness.ts 20 a673a45`. The first Windows comparison stopped on a stale target. The harness now waits two animation frames for the hidden page to lay out before observing it in both builds. It still fails on a stale target. In the completed runs, each version passed all 100 trials per platform with zero wrong clicks or stale snapshots. Each cell shows median / p95 in milliseconds using nearest rank.

| Scenario | Windows a673a45 | Windows Phase 1 | Linux a673a45 | Linux Phase 1 |
| --- | ---: | ---: | ---: | ---: |
| Type in a field | 110 / 119 | 63 / 69 | 116 / 118 | 73 / 76 |
| Menu enabled after 260 ms | 340 / 362 | 342 / 352 | 344 / 345 | 347 / 349 |
| Redirect after 150 ms | 623 / 647 | 586 / 634 | 616 / 619 | 618 / 626 |
| Unchanged screen | 513 / 523 | 516 / 520 | 520 / 522 | 522 / 524 |
| Continuous animation | 515 / 524 | 517 / 524 | 520 / 521 | 522 / 524 |

Field entry benefited from probing immediately. The other cases still depend on page transitions or the bounded fallback. The separate `bun test/browser/verified.mjs --bench` fixture alternates 20 two-field drafts per mode. On Windows, separate entries took 75.77 / 89.92 ms per field and a verified sequence took 77.95 / 92.59 ms. All values matched and no form was submitted. Grouping lets the worker skip one intervening model request. These local timings exclude that request.

The Linux runs used Xvfb. These isolated measurements exclude the model. See the [live Windows pilot](../../docs/phase1-validation.md) for authenticated transport and Astra comparisons. Native macOS, Excalidraw and Resolve still need matched worker traces.

## Earlier local results

Linux, Xvfb, software rendering, 20 samples per case and version. Times are in milliseconds, using nearest-rank percentiles. Neither version returned stale snapshots or clicked the wrong target in this run.

| Scenario | d255b4a median | d255b4a p95 | Readiness median | Readiness p95 |
| --- | ---: | ---: | ---: | ---: |
| Type in a field | 518 | 519 | 113 | 117 |
| Menu enabled after 260 ms | 867 | 868 | 347 | 352 |
| Redirect after 150 ms | 867 | 869 | 614 | 620 |
| Unchanged screen | 867 | 868 | 515 | 526 |
| Continuous animation | 1564 | 1568 | 515 | 518 |

The animation case includes Chromium’s scheduling of input in a hidden webview. Its timing can vary with the display and compositor. Use these numbers for comparing the local fixtures only.
