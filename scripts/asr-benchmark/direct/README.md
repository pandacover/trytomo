# Direct launch replay

**Use direct launch on the final transcript for normal testing.** Early dispatch can beat the end of speech on clear requests, with a significant cost on deliberate interruptions.

| Local dispatch policy | Correct app / 40 requests | Before speech end / 40 | Wrong destination / 40 | Unwanted launches / 40 challenges |
| --- | ---: | ---: | ---: | ---: |
| Final only | 28 | 0 | 0 | 2 |
| Two matching linked prefixes or final | 30 | 25 | 0 | 12 |

The remaining direct requests had no local match. The challenge set includes 12 revisions, 12 cancellations and 16 negatives, intentionally overrepresenting corrections. All 12 early mistakes were on revisions or cancellations. The host withheld further work on 10 of those and two otherwise correct direct launches when the final transcript disagreed. On two cancellations Moonshine transcribed “stop” as “stock” and “pause” as “pores.” Both modes missed those cancellations. An OS request cannot be recalled once sent.

For “Open Excalidraw and draw a cat for me,” the US voice triggered the simulated launch at 1,978 ms, 322 ms before estimated speech end. The GB voice needed the final at 2,785 ms, 695 ms after speech ended. Both finals still said “cap.” On the separate 24 single-app requests, 19 triggered the correct local launch with zero model calls. Five had no direct match. None of the 16 controls caused a direct launch.

## Method

One Windows x64 Tiny int8 worker received 100 ms frames on a wall clock from WSL Bun through the [production adapter](../../../src/main/pill/moonshine.ts). The replay used the [same synthetic app names](apps.json) as the local vocabulary test. It waited for worker readiness before the first clip, then reused the worker across 80 hashed Piper clips with two seconds of appended silence. No microphone, live desktop, real index or remote model was involved.

The [scorer](score.ts) sends those [recognized events](events.json) to the production pill controller, once with finals only and once with early dispatch enabled. Each clip starts a fresh simulated session. The controller has input permission, instant successful foreground checks, an indexed fake OS launcher and a scripted model that returns one reply without taking actions. Interactions settle between events. The scorer rejects duplicate dispatches and model requests on partials. It counts the time of the triggering recognition event relative to the estimated acoustic end. That is the earliest possible request time. It excludes focus checks, OS activation and rendering. A correct destination does not establish that the remaining instruction was understood or performed.

The separate standalone replay uses the [40 saved final transcripts](../app-index/extra.json) for 24 app requests and 16 controls. The scorer verifies that local launches in this set made zero model calls. Timing, CPU and memory for real launches remain unmeasured.

## Reproduce

From this directory in WSL, rescore without inference using `bun --no-env-file score.ts`. To record fresh events, use the [verified earlier fixtures](../accuracy/protocol.md#replay-the-audio) through WAV generation. Keep the current worker and use the same Windows Tiny installation and WSL variables. Timing varies by load.

```bash
out=$(mktemp -d)
bun --no-env-file record.ts "$root" "$tiny/venv/Scripts/python.exe" "$(wslpath -w "$PWD/../../moonshine/worker.py")" "$(wslpath -w "$tiny/models")" "$out/events.json"
bun --no-env-file score.ts "$out/events.json"
```
