# Replaying a delegated browser task

Use a Windows or macOS checkout with Electron and locked dependencies installed, and the Phase 1 commit available locally. Each command runs one fresh hidden Electron process. Use a new directory and retain failures and exit codes. The scripted run uses local Responses events with a 220 ms delay per call and no account or provider usage. It exercises production execution and real Chromium input.

```bash
set -e
bun install --frozen-lockfile
out=out-test/delegation-repeat
mkdir -p out-test
mkdir "$out"
for i in 1 2 3; do
  for task in form import dialog move animation loading; do
    for arm in phase1 on; do
      bun scripts/bench-delegation.ts --scripted terra "$arm" "$out/$arm-$task-$i.jsonl" "$task"
    done
  done
done
bun scripts/report-delegation.ts "$out"
```

The following live trials use the existing Tomo ChatGPT account and consume plan allowance. Quit Tomo first. Each trial verifies model availability before the timer starts. The optional final workload argument can also be `import`, `dialog`, `move` `animation` or `loading`.

```bash
out=out-test/delegation-live
mkdir -p out-test
mkdir "$out"
for i in 1 2 3; do
  for model in terra astra; do
    for arm in phase1 on; do
      bun scripts/bench-delegation.ts --live "$model" "$arm" "$out/$model-$arm-$i.jsonl" form
    done
  done
done
bun scripts/report-delegation.ts "$out"
```

- `phase1` bundles production sources from `616d57704136ab3de76a553251af005bfabfb187`. `off` uses the candidate with both observation flags disabled. `on` enables `TOMO_INITIAL_OBSERVATION` and `TOMO_CONTINUOUS_OBSERVATION`. All arms preload snapshot and type definitions, use HTTP/SSE and retain production per-action permissions and verification. `terra` requests GPT-6.1 Terra Low. `astra` requests GPT-6.3 Astra High with adaptive worker effort. Check actual effort counts.
- The test host calls the primary composer's preload method `window.api.jobs.send` through the production IPC handler. Jobs, Chat, Team and the driver run against a disposable database. Only the primary receives the initial browser panel assignment. Success requires a worker, a completed reply to its report and independent form readback. The test excludes Svelte rendering, human typing time, private account data beyond authentication, other installed services and native desktop access. Title generation, memory and prompt suggestions are disabled.
- The browser-only bot uses an in-memory partition containing a single local form at `https://event.test/draft`. The protocol handler serves the page from a string. External page requests and new windows are blocked and hidden reads have no view factory. Page scripts requested by the bot are disabled. The window is hidden, 640 × 480 guest, software rendering, no background throttling. The fixture never takes desktop focus.
- The form asks for Spring in Subject and Paris in City. The observer runs in an isolated world and counts presses, edits, wrong destinations, incorrect values, repeated edits and submissions. During the first request with usable refs, the import replaces Subject with a completed field, the dialog opens a modal with a dismissal link, the move shifts Subject and the animation updates a separate clock every 32 ms. The optional loading case clears a busy progress bar without moving a target. The dialog task authorizes closing the notice. The scripted planner reads only the latest model-visible refs and filled state. After stale evidence, it must obtain another snapshot if no fresh evidence arrived. Scripted results measure the execution path and cannot predict autonomous planning.
- The timer starts immediately before the preload call. First press and edit use page event timestamps. Completion includes the primary report reply and up to one 10 ms polling interval under normal scheduling. Counts through first press include concurrent primary requests. Worker counts use the first response with a dispatched browser action. Observation ages come from the worker trace at dispatch and include only actions with a known observation time. Usage sums provider input and output if every request has trace coverage. Images count each transmitted base64 image, with bytes measured after decoding. Explicit approvals or pauses end the trial without answering them. Unknown false-pause classifications stay unknown. A successful trial cannot rule out conversational hesitation.
- For instrumented candidates the observer records the first production target, loading or dialog signal between DOM mutation and first press, without scheduling additional probes. Animation alone is a negative control. These timings use the hidden renderer and main-process wall clocks, so they do not measure physical display latency. CPU is the difference in summed Electron process CPU time at the two endpoints. Process churn can affect it. Working set sums Electron processes at both endpoints and every 200 ms, can count shared pages more than once and can miss short peaks. GPU utilization is unavailable in these software-rendered runs. The offline report groups each platform, Electron version, planner source, model, workload and arm separately. P95 is nearest rank and equals the maximum for small groups.

## Scripted Windows results, 16 December 2026

Windows 11 Home build 26300, AMD Ryzen 7 7435HS (16 logical processors), 23.7 GiB physical memory, GeForce RTX 4050 Laptop GPU, Electron 44.7.2 with hardware acceleration disabled. The Responses stand-in received the Terra Low configuration with HTTP/SSE and preloaded tools. These were scripted calls with real Chromium input. No authenticated model requests ran in this series. Each row covers three fresh processes per arm. The Phase 1 group ran first, followed by the working candidate. For new comparisons, alternate arms as in the commands above.

Both arms completed **18/18 tasks**. The observer counted zero wrong targets, incorrect actions, duplicate edits, submissions and explicit false pauses in both arms. Neither arm sent an image (zero bytes), and provider token counts are unavailable. Times are median / nearest-rank p95 in milliseconds. Each arrow goes from Phase 1 to the candidate. A call count without a range was the same across all three attempts.

| Case | Calls through first press | Total calls per task | First press | First edit | Primary report completion |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stable form | 5 → 4 | 7 → 6 | 999 / 1002 → 758 / 769 | 1005 / 1010 → 766 / 777 | 2568 / 2587 → 2338 / 2338 |
| Delayed import | 7 → 6 | 9 → 8 | 1452 / 1464 → 1241 / 1250 | 1460 / 1470 → 1246 / 1258 | 2014 / 2024 → 1802 / 1806 |
| Unexpected dialog | 9 → 8 | 12 → 11 | 1940 / 1941 → 1707 / 1715 | 2958 / 2964 → 2726 / 2733 | 4524 / 4530 → 4315 / 4323 |
| Moved control | 7 → 6 | 9 → 8 | 1459 / 1471 → 1241 / 1254 | 1465 / 1481 → 1251 / 1265 | 3037 / 3050 → 2824 / 2826 |
| Loading completion | 5 → 4 | 7 → 6 | 1771 / 1777 → 768 / 1508 | 1778 / 1785 → 774 / 1514 | 3352 / 3354 → 2339 / 3084 |
| Unrelated animation | 5 → 4 | 7 → 6 | 1835 / 1847 → 1594 / 1597 | 1841 / 1855 → 1600 / 1603 | 3423 / 3433 → 3179 / 3185 |

All 18 candidate workers received the initial primary panel observation, costing 4.77 / 7.19 ms to prepare and 7.41 / 10.34 ms through validation. Scripted requests fell from 153 to 135 because this removed one initial read per task. Both arms rejected a stale plan on every import, dialog and move, nine times each. Import needed only the City edit. The dialog's first press dismissed the notice. Loading and animation required no extra call or stale interruption. The comparison cannot isolate a latency improvement from recovery alone. Hidden guest scheduling can move the first press by hundreds of milliseconds.

| Case | Candidate mutation to probe, ms | Candidate age at dispatch, ms (actions) | CPU time, ms | Working-set growth, MiB |
| --- | ---: | ---: | ---: | ---: |
| Stable form | No mutation | 762 / 1269 (6) | 225 / 265 → 260 / 281 | 17.71 / 18.49 → 14.07 / 18.17 |
| Delayed import | 87 / 91 | 246 / 249 (3) | 201 / 204 → 208 / 229 | 15.88 / 16.36 → 12.72 / 12.80 |
| Unexpected dialog | 87 / 87 | 500 / 1510 (9) | 371 / 390 → 391 / 411 | 20.20 / 21.42 → 15.96 / 16.38 |
| Moved control | 85 / 89 | 752 / 1254 (6) | 256 / 300 → 303 / 327 | 17.46 / 18.00 → 14.91 / 15.27 |
| Loading completion | 91 / 95 | 1138 / 2021 (6) | 275 / 288 → 246 / 268 | 16.95 / 17.04 → 13.49 / 17.68 |
| Unrelated animation | No signal | 1591 / 2095 (6) | 281 / 284 → 274 / 286 | 17.43 / 17.71 → 13.64 / 13.65 |

The 80 ms local probe interval produced **12/12 signals** at 87 / 95 ms overall, no misses and no false positives in three animation trials. These controlled mutations ran just after the request started, without varying their timing relative to the poll. This supports the under-150 ms goal for this hidden DOM fixture only. All 36 candidate actions recorded an observation age, 1050 / 2094 ms overall. The Phase 1 checkpoint has no equivalent probe or age measurement.

Across the six equally weighted workloads, first press was 1621 / 1941 → 1245.5 / 1715 ms, completion 3193 / 4530 → 2818 / 4323 ms and CPU time 273 / 390 → 271 / 411 ms. Working-set growth was 17.40 / 21.42 → 13.86 / 18.17 MiB. The starting process footprints differed (493 / 553 → 547 / 553 MiB), as did the sampled peaks (511 / 565 → 561 / 567 MiB). With three attempts per workload, different process footprints and fixed order, these results do not establish a memory saving or isolate the cost of polling.
