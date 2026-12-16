# First-action latency · Phase 1 remains open

Windows, 16 December 2026. Live trials used the account signed in to Tomo, production worker and Responses clients, Electron 44.7.2 and fresh Chromium forms. The [original pilot](phase1-validation.md) provides the pre-Phase-1 comparison. The new trials measure the remaining delay. No model, reasoning, browser preload or transport default changed.

## Where the original 5.69 seconds went

The middle **individual** adaptive + preload trial in the original five took **5,685.59 ms** from worker setup to the first non-hover input dispatch. This timer excludes the coordinator, app startup, catalog lookup, fixture load, painting and everything after dispatch. It is narrower than the user's full wait.

| Original trace, in order | ms |
| --- | ---: |
| Plan requesting the page snapshot, first delta at 1,754.86 ms | 1,819.22 |
| Permission and DOM snapshot execution | 0.70 + 9.70 |
| Plan containing the edits, first delta at 3,807.64 ms | 3,808.41 |
| Remaining setup, orchestration and pre-dispatch checks combined | 47.55 |

**5,627.64 ms (99.0%)** fell inside the two model calls, including transport. The preloaded tool definitions avoided a separate discovery call. There was no screenshot or native desktop action. First verification came 73.69 ms after Chromium dispatch. Adding the full local step would double-count its preparation and include work beyond the endpoint. The historical record lacks transport milestones, so a finer split for that trial is unavailable.

### Instrumented repeat

The new median adaptive trial took **5,557.93 ms**. Its two plans took 2,218.14 and 3,284.31 ms. The table partitions that one trial. Rows are rounded independently.

| Interval | ms | Included work |
| --- | ---: | --- |
| Orchestration before first request, excluding tool wait | 8.08 | Worker setup and local bookkeeping |
| Remaining wait for tools | 16.37 | Concurrent MCP connections still pending at the first request |
| Request preparation across both calls | 1.39 | Build, credentials and serialization up to send |
| Send to first API event | 1,151.28 | Transport, gateway and initial server processing, including 11.65 ms from HTTP headers to events |
| First API event to first nonempty output delta | 4,243.93 | Inference proxy, 76.4% of time to first action |
| Remaining stream through completion | 101.96 | Includes generation, transfer and parsing |
| Completion to validated plans | 3.89 | Validation and bookkeeping |
| Between requests | 14.04 | DOM snapshot 7.82, permission 0.52 and orchestration 5.70 |
| Last plan to dispatch | 16.99 | Permission, target resolution, hover and rechecks |
| Tool discovery via model, screenshot capture, desktop input | 0 | None requested |

First verification followed 85.76 ms later. The client sees the first parsed event and first nonempty reasoning, argument or text delta. Queueing, network delay, buffering and inference overlap. Pure network RTT and GPU time need server-side data. The reporter excludes retries, fallbacks, incomplete and out-of-order milestones from the split. Existing traces remain readable.

## Live model comparison

Five attempts per configuration, same prompt, reset page, permissions, preloaded snapshot and type schemas and HTTP/SSE. Each round rotated which configuration went first. A fresh process checked availability before each attempt. Both GPT-6.1 Terra efforts were available. The clock starts after that check. The local observer checked each edit, the empty decoy field and submissions. **25/25 completed**, five per group, zero recorded incorrect actions, wrong targets, prompts, pauses, retries or fallbacks.

Times are median / nearest-rank p95 in milliseconds. Tokens are input plus output per task. Calls are totals. With five attempts the p95 is the maximum.

| Configuration | First action | End to end | Model call | Tokens | Calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| Terra 6.1 Low | 3970 / 4220 | 6842 / 8209 | 1599 / 2914 | 3362 / 4661 | 16 |
| Terra 6.1 Medium | 4244 / 5524 | 7188 / 8478 | 1802 / 4147 | 3351 / 3363 | 15 |
| Astra 6.3 Low | 6181 / 7436 | 9375 / 17248 | 2804 / 9572 | 3350 / 3378 | 15 |
| Astra 6.3 Medium | 5247 / 6019 | 9411 / 10963 | 2415 / 4196 | 3368 / 4670 | 16 |
| Astra 6.3 adaptive | 5558 / 7038 | 9943 / 11301 | 2418 / 4643 | 3376 / 4666 | 16 |

Terra Low reached the first edit 1.59 s sooner than Astra adaptive at the median. Even Terra Low exceeded the 1 s median model-step target. Astra adaptive used High through the first edit every time. Four runs switched to Low for the final message and one stayed High. All recorded reasoning token counts were zero. These simple forms cannot establish equivalent quality for ambiguous targets, recovery or desktop tasks.

### Visible panel check

Five additional Astra adaptive attempts displayed the same webview in a visible window. All five passed with zero observed incorrect actions or false pauses. The first action was 6413 / 6871 ms, end to end 8808 / 11685 ms and tokens 3358 / 4682. The gap between edits fell from 1014 / 3033 ms hidden to **84 / 2361 ms visible**. Local steps went from 336 / 1016 to **82 / 93 ms**. In both groups four trials grouped both edits and one needed another model call. This separate block supports a visibility effect on later input. It gives no evidence for skipping hover or target checks to speed up the first edit.

## Longer authenticated transport comparison

Astra 6.3 High reviewed 20 records per run. Each correct link revealed the next record. Each workflow used 23 calls, covering discovery, snapshot, 20 selections and the reply. The order was HTTP, socket, socket, HTTP with the second pair after two form rounds. A new process and isolated network pool were used per workflow. Catalog connections were closed before the first request.

| Transport and state | Calls | Send to event | Event to first delta | Start to first delta | Start to validated plan |
| --- | ---: | ---: | ---: | ---: | ---: |
| HTTP/SSE cold pool | 2 | 661 / 728 | 1791 / 1966 | 2453 / 2561 | 2840 / 2917 |
| WebSocket cold | 2 | 104 / 116 | 3046 / 4620 | 3451 / 5006 | 3832 / 5319 |
| HTTP/SSE warm pool | 44 | 614 / 856 | 1399 / 3758 | 2039 / 4401 | 2376 / 4780 |
| WebSocket warm | 44 | 105 / 324 | 2202 / 5983 | 2320 / 6161 | 2671 / 6448 |

Socket upgrade cost 300 / 307 ms, included in cold start-to-plan time. Each connection carried one full request and 22 incremental continuations. HTTP used Electron's reusable pool. The API exposes no connection IDs, so individual TCP reuse is unconfirmed. DNS and TLS caches may survive a pool reset. Cold calls performed discovery and warm calls did different work. Compare transports within each row pair. Calls within a workflow are correlated. Percentiles across stages cannot be added.

| Transport | Correct tasks | First action | End to end | Tokens per task |
| --- | ---: | ---: | ---: | ---: |
| HTTP/SSE | 2/2 | 7641 / 8118 | 79548 / 82446 | 67696.5 / 67901 |
| Persistent WebSocket | 2/2 | 10726 / 14448 | 85962 / 102204 | 67002.5 / 67391 |

All 80 selections were correct, with zero observed false pauses, retries or fallbacks. The observer scored the page, without grading final prose. The warm socket delivered an event 510 ms sooner at the median. Its validated plan arrived **295 ms later** at the median and **1,668 ms later** at p95. The two implementations also differ in client stack and incremental context. Keep HTTP/SSE as the default. Two independent workflows per transport cannot establish a general tail estimate.

## Contribution of each change

These are differences of medians from the [earlier five-attempt groups](phase1-validation.md), rounded after subtraction. Negative means faster or fewer tokens. The groups ran in blocks and varied in service time and plan shape. Do not sum the rows or infer a speed guarantee.

| Change and control | First action, ms | End to end, ms | Tokens/task | Model calls across five |
| --- | ---: | ---: | ---: | ---: |
| Common Phase 1 changes, High vs pre-Phase-1 High | +1181 | −617 | −1127 | 25 → 20 |
| Tool preload added to High | −2687 | −2394 | −1245 | 20 → 16 |
| Tool preload added to adaptive | −1892 | −1815 | −1240 | 20 → 15 |
| Adaptive added to High without preload | −506 | −603 | +1 | 20 → 20 |
| Adaptive added to High with preload | +289 | −24 | +6 | 16 → 15 |
| Combined pilot vs pre-Phase-1 High | −1217 | −3035 | −2366 | 25 → 15 |

- **Tool preload** makes tool schemas available immediately. Removing the model's tool-search turn explains the call reduction. Preloading does not fetch the page. The residual local wait for MCP servers was only 16 ms in the new median trial.
- **Adaptive reasoning** changes effort only after verified progress or replanning. It cannot account for a faster initial High call in these forms. No independent first-action improvement was demonstrated.
- **Browser sequencing** removed an intervening plan. The common build's inter-edit median fell from 3010 to 1015 ms. In [isolated Windows replays](../test/browser/readiness.md) separate and grouped local steps took 75.77 and 77.95 ms per field. The main benefit was one fewer call. Other changes in the common build prevent attributing the full time difference to grouping.
- **Browser readiness** reduced the isolated Windows field operation from 110 / 119 to 63 / 69 ms. A delayed menu changed from 340 / 362 to 342 / 352. There was no demonstrated first-action benefit from post-input readiness.
- **Desktop observation and capture overlap** did not run in these DOM-only forms. Neither can explain the 5.69 s. The desktop tests below measure whole operations. No isolated native speedup is established for focus polling, crop sampling or screen protection.
- **Transport and model choice** were measured separately above. Unlike the earlier short socket pilot, the long workflows showed slower median completion with sockets.

### What can overlap

1. Tool servers already start together, alongside effort lookup. Prepare immutable schemas and credential checks in parallel with worker startup, scoped to the active account and enabled tools. The 16 ms residual tool wait and 1.39 ms preparation bound the local opportunity in this trace. Warm the existing pool during authorized setup if needed. The 1.15 s send-to-event interval contains server time and is not an estimate of recoverable connection setup.
2. The largest candidate is avoiding a model turn whose only purpose is asking to observe the page. For an already authorized, in-scope panel, a fresh initial DOM observation could overlap other setup and accompany the initial request. Measure its effect on context size, irrelevant page exposure, stale references and accuracy. The observed 2.22 s snapshot-request plan is an upper bound for that trial, before accounting for the larger first prompt. This experiment has **not** been enabled.
3. Independent reads can proceed together. Target checks that depend on the current page, a preceding edit or the user's focus must stay ordered. Reuse the existing observation only while current. Starting speculative input or sending unrequested screen content would invalidate the comparison. There is no screenshot to parallelize in the measured browser task.

## Reproducing the live trials

Use a native checkout with locked dependencies, Electron installed and a signed-in Tomo profile. Quit Tomo first. Use the same display scale and browser settings. Live runs consume account allowance. This Bash sequence creates one validated trace per fresh process. Use a new directory on every repeat and retain failures. The last five windows are visible.

```bash
set -e
out=out-test/latency-repeat
mkdir -p out-test
mkdir "$out"
run_trial() { bun scripts/bench-phase1.ts --live "$1" 1 "$out/$2.jsonl"; }
run_trial long-http http1
run_trial long-socket socket1
arms=(terra-low astra-low terra-medium astra-medium final)
for i in 0 1 2 3 4; do
  for j in 0 1 2 3 4; do
    a=${arms[$(((i+j)%5))]}
    run_trial "$a" "$a-$((i+1))"
  done
  if [[ $i == 1 ]]; then
    run_trial long-socket socket2
    run_trial long-http http2
  fi
done
for i in 1 2 3 4 5; do run_trial visible "visible-$i"; done
bun scripts/latency-report.ts "$out"
```

The offline report checks platform, effective effort, model, transport and equal group sizes. It withholds cold/warm attribution for short, retried or mixed-transport workflows. Raw trace files remain local under `out-test/latency`. Repeat across workloads and time windows before making a routing decision.

## Native desktop validation

Windows used a separate, visible, disposable Electron window and the production Windows accessibility and input adapter. Plans were scripted locally. The keyboard tests used the real worker tool loop with scripted Responses messages. The editor test called the tools directly. The harness supplied the overlay and consent environment. No native screenshot went to a model. These trials validate execution and readback, leaving live desktop planning and prompt-to-completion latency unmeasured.

### Keyboard workflows

Each timing covers the worker sequence, including local checks and scripted responses. Window startup and independent readback are outside the timer. Each mode used five fresh windows. The pre-Phase-1 source was `a673a45c4644dccbd53daf3177310806a2d4d352`. Separate mode gives each action its own scripted response.

| Sequence, ms | Pre-Phase-1 separate | Candidate separate | Candidate grouped | Action responses per task |
| --- | ---: | ---: | ---: | ---: |
| Find and enter text | 184 / 195 | 170 / 187 | 179 / 183 | 2 → 1 |
| Fill, Tab, fill | 201 / 247 | 207 / 223 | 201 / 226 | 3 → 1 |

All 30 scored keyboard attempts passed with zero observed incorrect edits. Grouping saved one or two model round trips. Local times vary by tens of milliseconds with scripted responses and do not establish an independent local speedup.

The Find observer checked focus, text, the untouched Replace field and the unchanged paragraph. The form observer checked both values, final focus and untouched Notes. These checks do not measure autonomous false pauses or token usage.

### Drawing

The pinned build selected the tool and color, captured the window and stopped on the drag in one diagnostic run. Before the fix, ordinary drags and continuous paths both encountered the same refusal during development. A generic document hit could not identify the canvas, and the fallback recognized only freehand tools. The implementation now accepts a uniquely selected shape tool for this path and uses the existing native canvas verifier, including the post-hover check. An uncertain press is never replayed. Tests cover disabled, ambiguous and changed targets and interrupted gestures. No app name or benchmark coordinate is used by production code.

All five scored post-fix drags in the actual Excalidraw 0.18.1 component produced exactly one centered rectangle with blue stroke, independently read from the scene. Center tolerance was 40 CSS pixels per axis at default zoom. A separate continuous-path smoke check also passed. Median / p95 tool times were 35 / 38 ms for the rectangle selector, 349 / 392 ms for the color, 171 / 196 ms for the screen observation and 453 / 540 ms for the drag. These are whole tool durations, including native preflight and tool overhead. The fixed 350 ms fixture setup wait before reading swatches is outside the tool timings. Only final scene state was scored for the drawing.

### Repeat or finish the native checks

Run from a native Windows or macOS checkout on a disposable unlocked desktop with screen and accessibility permissions. The commands send real keys and pointer input. Use a new local editor build directory. The editor dependency is test-only and installed outside the checkout.

```bash
bun install --frozen-lockfile
assets=$(mktemp -d)
cp test/desktop/editor.jsx "$assets/"
(
  cd "$assets"
  echo '{"private":true,"dependencies":{"@excalidraw/excalidraw":"0.18.1","react":"18.3.1","react-dom":"18.3.1"}}' > package.json
  bun install --ignore-scripts
  cp node_modules/@excalidraw/excalidraw/dist/prod/index.css editor.css
  bun build editor.jsx --target=browser --outfile=editor.js --production --minify
)
for i in 1 2 3 4 5; do
  for task in search form; do
    bun scripts/bench-desktop.ts --native "$task" --separate
    bun scripts/bench-desktop.ts --native "$task"
  done
  bun scripts/bench-desktop.ts --native editor "$assets"
done
bun scripts/bench-desktop.ts --native editor "$assets" --path
```

For baseline replay, use `bun scripts/phase1-baseline.ts`, copy only `scripts/bench-desktop.ts` and `test/desktop` into the corresponding paths in the printed temporary checkout, install its dependencies and repeat the separate keyboard plans and editor probe there. Retain output, exit status and failed stages for every attempt. The baseline does not support the grouped keyboard plan.

- **Blocked on Windows** — DaVinci Resolve was absent from registered installations, normal installation paths and running processes. No Inspector edit was attempted. Follow the [disposable Resolve project procedure](resolve-pauses.md#capturing-an-authorized-reproduction), checking only the selected clip changed from 1.00 to 1.10. Synthetic replays cannot establish native behavior.
- **Blocked on macOS** — no Mac was accessible. Run the same native commands there, including Cmd+F and independent readback, and record the OS, screen scale, permissions, app versions and failures.
- **Outstanding live-model desktop comparison** — the available Windows session was a shared desktop. A fresh test window isolates scripted input, while unconstrained desktop observation can include unrelated screen content. Use a clean dedicated desktop with Tomo signed in and the [matched baseline and candidate procedure](phase1-validation.md#desktop-sequencing-and-outstanding-native-work). Record real model choices, first action, end to end, incorrect actions, false pauses and usage separately from these scripted checks. Keep unknown outcomes unscored.
