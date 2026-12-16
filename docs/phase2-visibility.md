# Why two edits take longer in a hidden browser panel

[LUV-111](https://linear.app/pandacover-labs/issue/LUV-111/explain-the-delay-between-edits-in-background-browser-panels) · Windows 11, Electron 44.7.2, 16 December 2026. This is a separate scripted experiment using the Phase 1 browser input path at `616d577`. The first-observation experiment and continuous capture were off.

**The second hover accounted for nearly the entire gap.** Chromium took 947 ms at the median to acknowledge the second mouse move in a hidden window. The same command took 0.57 ms in a visible window. The page received the movement late. The first edit's readiness and verification checks took similar times in both conditions.

## Matched replay

The [live-model study](first-action-latency.md#visible-panel-check) observed a 1,014 ms hidden versus 84 ms visible median interval between edits. This replay removed the model and network entirely to isolate Chromium and local execution. Both conditions used the same production browser service, verified two-field draft, fresh 640 × 480 webview, local page, 1.2 s idle period, software rendering and disabled background throttling on host and guest. The script alternated which condition ran first in each pair and called the same guest focus method. Only the host's visibility setting differed.

Each cell is median / nearest-rank p95 in milliseconds over ten attempts per condition. With ten samples, p95 is the maximum. Percentiles describe individual stages and do not sum to the total.

| Main process interval | Hidden | Visible |
| --- | ---: | ---: |
| First mouse press dispatch to second mouse press dispatch | **1013.01 / 1016.79** | **64.38 / 72.04** |
| First press through text insertion acknowledgment | 7.60 / 10.40 | 9.90 / 12.40 |
| Insertion acknowledgment to verification start, including readiness | 49.97 / 59.17 | 48.76 / 53.18 |
| First field verification | 1.76 / 2.09 | 1.63 / 2.22 |
| Second target preparation before hover | 4.36 / 5.81 | 3.82 / 5.06 |
| Second mouse move dispatch to acknowledgment | **947.11 / 953.62** | **0.57 / 0.64** |
| Post-hover recheck through second press dispatch | 1.41 / 1.74 | 0.84 / 1.27 |

The page independently timed callbacks relative to the first input event. These measurements overlap the main-process intervals. The animation callback measures a rendering opportunity. It cannot establish when pixels reached a display.

| Renderer callback after first edit | Hidden | Visible |
| --- | ---: | ---: |
| Zero-delay timer | 0.85 / 57.20 | 0.15 / 2.00 |
| Next animation frame | 1000.70 / 1005.50 | 2.95 / 5.70 |
| Mouse movement over City | 1003.45 / 1007.90 | 55.15 / 60.10 |
| Second mouse press | 1005.10 / 1010.20 | 56.45 / 61.80 |

Seven of ten hidden trials delivered the movement within 0.2 ms of the first animation callback. In three trials the callback arrived early while movement remained delayed. This is consistent with frame-related input scheduling in a hidden Chromium guest. Establishing the precise compositor or input-queue mechanism would require Chromium tracing. Disabling background throttling alone did not prevent the delay.

## Focus and correctness

In the main comparison Electron reported host and webview focus only for visible runs. The page reported `document.hasFocus() === false` before input in both groups. In a second comparison the visible window used `showInactive()`. Both window and guest reported no focus in all six attempts. The gap persisted with focus held constant.

| Condition | Successful | Failures | Wrong actions | Inter-edit median / p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Hidden | 10/10 | 0 | 0 | 1013.01 / 1016.79 |
| Visible | 10/10 | 0 | 0 | 64.38 / 72.04 |
| Hidden, inactive comparison | 3/3 | 0 | 0 | 1014.33 / 1015.05 |
| Visible, inactive comparison | 3/3 | 0 | 0 | 68.27 / 68.84 |

The page checked each mouse press, edit order and exact values, untouched Notes and no submission. Each edit also passed production verification. This measures a hidden Electron window. A webview parked behind a different chat in an otherwise visible window can have different scheduling.

Keep production behavior unchanged. Shortening readiness would leave most of this interval intact. Skipping hover or its subsequent target check could miss a moved or replaced control. Making a background window visible would break isolation. A future alternative needs matched tests for hidden scheduling, maintained foreground focus, cancellation and changed targets before adoption.

## Reproduce

Use a disposable Windows desktop with locked dependencies and Electron installed. The first command shows and focuses windows. The second shows windows without requesting host activation. Both use temporary profiles and emit local timings and counts. Keep the two groups separate.

```sh
bun scripts/bench-visibility.ts 10
bun scripts/bench-visibility.ts 3 --inactive
```
