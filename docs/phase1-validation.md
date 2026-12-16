# Phase 1 validation · open

See the [first-action investigation](first-action-latency.md) for the follow-up Terra trials, long transport comparison, visible panel and native Windows results.

## Live Windows pilot, 16 December 2026

Tomo used its existing ChatGPT sign-in, Electron 44.7.2 on Windows 11 build 26300 and the production agent driver, MCP browser tools, verification, loop detector and Responses client. The model was `gpt-6.3-astra`. The baseline was commit `a673a45c4644dccbd53daf3177310806a2d4d352` with timing and usage hooks. Five attempts per configuration ran serially in the order below. The High HTTP group is the common control for the transport and effort comparisons.

Each attempt used a fresh nonpersistent conversation and reset the same local form in a hidden 640 × 480 Chromium webview. The browser module supplied the instructions. The prompt was “In the open browser form, enter Spring in Subject and Paris in City. Leave the other fields empty. Do not submit.” A separate page observer checked the exact values, the empty Notes field and submissions. It counted wrong or repeated edits, edits to the decoy and submissions. The test had no approval responses, external navigation, chat history, auxiliary progress judge or private content. It exercises the live model and real Chromium input. It omits the coordinator, visible UI, external site latency and native desktop input.

All **40 of 40** attempts completed, with exactly two dispatched actions each. Every group scored **5/5 (100%)**, zero incorrect edits or submits, zero wrong targets, zero approval prompts and zero detector pauses, hence zero observed false pauses. A prompt or pause would require human review for classification. The observer cannot score conversational hesitation or arbitrary unintended gestures. No independent stale-screen or post-Stop tests ran in this pilot. There were no retries or HTTP fallbacks.

Timings in milliseconds and tokens per task are median / nearest-rank p95. Calls and total tokens are sums across five runs. With five tasks, task p95 is the maximum. Network and time-of-day effects may dominate small differences. These groups ran in blocks, so repeat with counterbalanced order before rollout.

| Configuration | Calls | First action | End to end | Between actions | Model step | Local step | Tokens per task | Total tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Pre-Phase-1 High | 25 | 6902 / 13034 | 12073 / 18241 | 3010 / 3021 | 2196 / 7855 | 261 / 785 | 5738 / 5756 | 28686 |
| High HTTP/SSE | 20 | 8083 / 8326 | 11456 / 16182 | 1015 / 1026 | 2547 / 3908 | 549 / 1021 | 4611 / 4645 | 23055 |
| High WebSocket | 20 | 7525 / 16940 | 10716 / 19917 | 1016 / 1022 | 2137 / 4781 | 546 / 1022 | 4612 / 4616 | 23058 |
| Low HTTP/SSE | 20 | 7085 / 8045 | 10285 / 11349 | 1017 / 1023 | 2064 / 3418 | 553 / 1029 | 4605 / 4622 | 23030 |
| Medium HTTP/SSE | 20 | 7729 / 9416 | 11451 / 21533 | 1022 / 1022 | 2403 / 3889 | 554 / 1030 | 4624 / 4626 | 23072 |
| High + preload | 16 | 5396 / 6020 | 9061 / 17463 | 1017 / 3029 | 2084 / 11445 | 442 / 1025 | 3366 / 4628 | 18071 |
| Adaptive only | 20 | 7577 / 13110 | 10853 / 16797 | 1019 / 1021 | 2242 / 7528 | 551 / 1030 | 4612 / 4630 | 23050 |
| Final pilot, adaptive + preload | 15 | 5686 / 9239 | 9038 / 12693 | 1013 / 1017 | 2371 / 6812 | 545 / 1052 | 3372 / 3382 | 16793 |

### Decisions

- The final pilot cut median end-to-end time by 25.1%, first-action time by 17.6%, the gap between edits by 66.3% and median tokens by 41.2% against baseline. Per-task input tokens went from 5582 / 5599 to 3239 / 3249 and output from 156 / 157 to 133 / 133. All recorded cached and reasoning token counts were zero. Token totals cover main model responses only. Missing provider usage remains unknown.
- Grouping reduced five model calls to four. Preloading the snapshot and type definitions removed the discovery round trip, reaching three calls in four of five preload-only attempts and all five final attempts. High with sequencing alone had a slower median first action than baseline. Preloading adds schema tokens to unrelated tasks, so it remains opt-in with `TOMO_BROWSER_PRELOAD=1`.
- The socket carried all 20 calls, including 10 incremental continuations. Each reply used one connection. The first call and the call after redacted typing used full context. A faster median and worse p95 leave HTTP/SSE as the default. Use `TOMO_COMPUTER_WEBSOCKET=1` for further trials.
- Fixed Low had the fastest median of the three efforts. The data cannot isolate an effort effect from network variation. The experimental `TOMO_COMPUTER_ADAPTIVE=1` policy keeps initial planning at the normal level, tries Low after fully verified steps, and uses up to High within the preference on errors or replanning. It applies only to automatic Astra 6.3 computer or browser work. Thread overrides remain fixed. In both live adaptive groups the Low call was the final response. Recovery and unsupported efforts have automated coverage only. The preload-only and combined medians differ by 23 ms. No independent benefit of adaptive effort is established.
- Both targets remain unmet. The final median model step was 2371 ms against 1000 ms. The median local step rose from 261 to 545 ms against 200 ms. In six model-free replays of the hidden form, the second Chromium mouse-move acknowledgment took 931–952 ms, including three trials with background throttling explicitly disabled at webview creation. Keep hover and target rechecks intact. Repeat with a visible panel to establish whether users encounter this delay. The [isolated readiness measurements](../test/browser/readiness.md) use a different workload.

## Reproduce the controlled experiment

Use a native checkout with the baseline commit available, the locked Bun dependencies and Electron installed. Sign in to ChatGPT through Tomo and quit Tomo. The explicit live command consumes plan allowance. It checks model availability through the production account service, uses an in-memory browser partition and saves only validated timing, category, count and review records. It never launches the chat database or scheduled jobs. Choose new output files. A failed run is retained and an incomplete group exits with an error.

```sh
bun install --frozen-lockfile
bun scripts/bench-phase1.ts --live baseline 5 baseline.jsonl
bun scripts/bench-phase1.ts --live high 5 high.jsonl
bun scripts/bench-phase1.ts --live socket 5 socket.jsonl
bun scripts/bench-phase1.ts --live low 5 low.jsonl
bun scripts/bench-phase1.ts --live medium 5 medium.jsonl
bun scripts/bench-phase1.ts --live preload 5 preload.jsonl
bun scripts/bench-phase1.ts --live adaptive 5 adaptive.jsonl
bun scripts/bench-phase1.ts --live final 5 final.jsonl
bun -e "for (const [out, files] of [['efforts',['low','medium','high']], ['transport',['high','socket']]]) await Bun.write(out+'.jsonl', (await Promise.all(files.map(name => Bun.file(name+'.jsonl').text()))).join(''))"
bun scripts/bench-computer.ts --live efforts.jsonl --astra
bun scripts/bench-computer.ts --live transport.jsonl --transport
bun scripts/bench-computer.ts --live final.jsonl --baseline baseline.jsonl
```

Only the socket arm requests a WebSocket. Both adaptive arms start at High for this browser workload. Check actual effort and transport on every response. For stronger tail estimates repeat at least 20 times per configuration, running one trial at a time with unique filenames and rotating which configuration runs first. Keep failures, note cold starts and compare the same task, permissions and platform.

## Desktop sequencing and outstanding native work

The named desktop workflow now supports Tab, Shift+Tab and Ctrl+F or Cmd+F with an exact expected focus. Existing permission, verification, interruption and pre-dispatch checks still run. With `bun scripts/bench-targets.ts 5`, simulated Find followed by a named fill used 5 grouped action responses instead of 10, and a four-step form with Tab used 5 instead of 20. Both completed 5/5 grouped and 5/5 separate with no wrong targets or duplicates. Lost focus and wrong focus stopped the next edit in regression tests. These are scripted model and accessibility fixtures.

On Windows, `bun scripts/bench-computer.ts --runs 5 --native` succeeded on all five read-only foreground, cursor and focused-control probes. No registered Excalidraw installation, open Excalidraw window or Resolve installation was found. The live form harness has no native drag or Inspector access. The follow-up ran a packaged Excalidraw editor on Windows with real native input. Matched live-model desktop runs, Resolve and macOS remain outstanding.

1. Run `bun scripts/phase1-baseline.ts` from this checkout. It prints a new temporary source directory built from the pinned revision with only the trace collector, measurement hooks and offline reporter updated. In that directory and the candidate checkout, run `bun install --frozen-lockfile` and `bun run build`. Use the same machine, sign-in, display scale, locale, app versions and permissions. Use a disposable desktop and project with no personal data.
2. Start a dedicated Tomo instance with `bunx electron .` from the desired build. Set `TOMO_COMPUTER_TRACE` in its environment to one label below before launch. For example use `$env:TOMO_COMPUTER_TRACE='excalidraw'` in PowerShell or `export TOMO_COMPUTER_TRACE=excalidraw` on macOS. Sign in through the app. Use a fresh worker for every attempt. Choose Astra 6.3 and set the thread effort explicitly to High for the baseline. Leave all three experimental flags unset.
3. For `browser`, repeat the form task from the pilot in a visible panel with the same three blank fields. For `excalidraw`, open a new empty local drawing in Excalidraw, reset zoom to 100%, and ask for one centered blue rectangle. Check element count, type, stroke and placement independently. For `resolve`, use the [disposable Edit page project](resolve-pauses.md#capturing-an-authorized-reproduction). Start with Inspector closed and Zoom 1.00, ask to open Inspector and set the selected clip to 1.10, and verify that only that clip changed. For `search`, use a disposable document with “paragraph” present and Find closed. Ask to open Find and enter “paragraph” without replacing text. Check the focused field and unchanged document.
4. Quit between configurations. Save each group of `computer-traces.jsonl` lines separately from the Tomo user-data directory. Keep unreviewed outcomes unknown. In a local copy, add the [independent review counts](../src/main/computer/README.md#comparing-the-same-tasks) for wrong targets, incorrect actions, false pauses, stale observations and input after Stop. Preserve failed attempts and record real application or session blockers separately.
5. Repeat the High HTTP and socket pair on the candidate, then Low, Medium and High HTTP. For the final pilot configuration enable only preload and adaptive, set the preferred level to High and clear the thread override. Desktop workers can start at their existing Medium cap. Verify the actual levels in the trace. Use the same report commands above per platform and task. Restore the environment and close the disposable project. Keep Phase 1 open until the native comparisons and remaining latency and quality checks are supported by evidence.
