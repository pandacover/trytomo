# Hands-free pilot

Measure the time from speaking to the first **correct visible change**. The [decision](../../../docs/decisions/0008-hands-free-steering.md) keeps one sequential model loop. A tool proposal, a dispatch, a mouse-up notification and a successful reply each answer different questions. None verifies a visible edit.

## Offline checks

From the project root, run the following with Bun. Tests use isolated temporary directories, simulated input, scripted providers and loopback networking.

```sh
bun test test/hands-free.test.ts test/plan-actions.test.ts test/computer-validation.test.ts test/runtimeSteering.test.ts test/validation-pilot.test.ts
TOMO_TRANSPORT_BENCH=1 bun test test/websocket.test.ts -t 'compare discarded'
```

- In the [matched fixture](../../../test/hands-free.test.ts) a simulated Windows drawing console receives a compatible addition, a correction and a burst. Each task supersedes one pending request. Both scripts produce the same five intended edits across three tasks. Forcing separate plans takes 16 requests including three discarded replies. Forcing pairs takes 11 including three discarded replies. This checks the mechanics and scorer. The scripts choose their own responses, so these counts cannot establish a prompt effect, latency or cost savings.
- In the [transport experiment](../../../test/websocket.test.ts), an obsolete reply is delayed by 25 ms. Waiting and discarding it sends three WebSocket requests with 1, 2 and 1 input items. The correction sends full context and the last request uses a matching prefix. Cancelling just that request sends one WebSocket request then two full HTTP requests with 1, 2 and 4 items respectively. JSON bodies total 636 versus 761 bytes. The scripted responses report 360 versus 240 tokens **plus one unknown**. Elapsed times include the injected delay. Neither result estimates real provider performance. The cancellation alternative exists only in this test.

## Compare combined decisions

The [two switches](../../../README.md#try-combined-decisions) are independent and off by default. For a local regression with scripted Responses API calls, run the following in Windows PowerShell. On WSL, use `TOMO_PLAN_BENCH=1 bun test test/plan-pilot.test.ts`.

```powershell
$env:TOMO_PLAN_BENCH='1'
bun test test/plan-pilot.test.ts
Remove-Item Env:TOMO_PLAN_BENCH
```

The [scripted comparison](../../../test/plan-pilot.test.ts) uses the task host, query and serial executor with a simulated Windows desktop in WSL. After the first of two bars, a third is requested while a decision is pending. Every arm discards one obsolete proposal, sends exactly three strokes, matches the full 20 × 20 pixel grid, passes the final image payload to the scripted provider and returns one explicit reply. The last row forces a missing `paths` in a nested proposal and a wrong type in the next ordinary computer call. Both are rejected before dispatch. The corrected call can use the accepted plan.

| Scripted choices | Requests including discard | Rejected / evaluated | Approximate HTTP JSON kB |
| --- | ---: | ---: | ---: |
| Separate plan, action and reply | 9 | 0 / 3 | 201 |
| Existing pair of calls in one response | 6 | 0 / 3 | 135 |
| Nested action only | 6 | 0 / 3 | 183 |
| Separate actions, final plan with reply | 8 | 0 / 3 | 180 |
| Nested actions and final plan with reply | 5 | 0 / 3 | 152 |
| Both switches with two forced rejections | 7 | 2 / 5 | 219 |

The model choices are fixed by construction. Nesting ties the existing two-call pair on requests and repeats the action schema inside the plan tool. Compare payload bytes and reported tokens separately. These byte counts depend on small synthetic frames, tool definitions and history. Timing, token cost, provider behavior and live accuracy remain open.

**Matched Windows harness.** For each arm use a new task, a clean synthetic canvas and one private diagnostics file. To reproduce the original pilot, explicitly select Terra Medium (`model: 'gpt-6.1-terra'`) and preserve the three-bar fixture, addition after bar one and ten-request cap. Keep the example prompt and leave idle reconnect off. Vary only the two switches, alternating arm order across repeats. An existing host can select the arm directly when creating the task.

```ts
const task = createComputerTask(instruction, { planning: true, planAction, planReply })
```

Alternatively omit both booleans and set `$env:TOMO_PLAN_ACTION='1'` or `$env:TOMO_PLAN_REPLY='1'` or both **before** launching the host. Clear both with `Remove-Item Env:TOMO_PLAN_ACTION, Env:TOMO_PLAN_REPLY -ErrorAction SilentlyContinue` for the default arm. Check the flags in the report. If the harness wraps the transport, verify after any normalization that the instructions still contain a complete single-stroke example, and that both ordinary and enabled nested schemas require `kind`, `mode` and `paths` for `pointer_path`. Record booleans only. The host masks the combined tool result, so score the canvas directly. `TOMO_PLAN_BENCH` only prints the offline comparison. No microphone or `listen.commit` event is needed to score these runs.

```powershell
bun scripts/desktop-bench/hands-free/pilot.ts --plans "$pathToEvents"
bun scripts/desktop-bench/hands-free/pilot.ts --transport "$pathToEvents"
```

- `--plans` requires one planned task with consistent flags. Missing flags in older logs are null. Check `runsEnded` against `runs` and record cap hits separately. The original two-prompt score sheet below excludes both combined options and interruptible strokes.
- `standalone`, `paired` (two tool calls), `nested` (one call with a computer proposal) and `withReply` count retained proposals and their generation times. `repliesAccepted` and `repliesRejected` measure the host check. An accepted proposal may still be interrupted. Compare the actual reply and exact canvas separately, including capped trials. Record time to the first correct visible change and final exact result independently of `dispatches`.
- The [validation report](#measure-validation-recovery) includes nested actions under the plan call ID. For `invalid_type` on a pointer action’s `paths` field, it distinguishes `missingPaths`, `wrongTypePaths` and `unknownPathsReason` (including older records without a reason). The scorer never needs the submitted values.

## Compare interruptible strokes

Run `bun test test/stroke-batch.test.ts test/hands-free.test.ts test/plan-pilot.test.ts test/windows.test.ts test/macos.test.ts`. Set `TOMO_PLAN_BENCH=1` as above to print request counts and serialized sizes. The tests set the experiment flags themselves.

The [matched comparison](../../../test/plan-pilot.test.ts) uses the same addition and pixel oracle as above. Both sides put the final two bars in **one pending step**. This isolates the model request between strokes from any savings due to changing the plan. All six scripts in WSL matched every pixel, issued three separate drag commands, discarded one obsolete response and returned once. Approximate HTTP body sizes include synthetic images.

| Script | Requests off → on | JSON kB off → on |
| --- | ---: | ---: |
| Separate actions and final reply | 8 → 7 | 177 → 160 |
| Existing pair of calls | 6 → 5 | 135 → 115 |
| Both combined options | 5 → 4 | 152 → 125 |

For a matched Windows comparison keep the same isolated 640 × 400 synthetic bars, instructions, addition after bar one, explicit Terra Medium selection (`model: 'gpt-6.1-terra'`), request cap and pixel oracle. Create each arm with `{ planning: true, planAction, planReply, strokeBatch }`. Alternate off/on within each pair, first with both combined flags false, then with both true. The [pill switch](../../../README.md#try-interruptible-strokes) is `TOMO_STROKE_BATCH=1`. Clear it for control runs. Record the three flags, exact pixels, wrong or stale input, standalone plans, time to first correct stroke, exact result and return, requests, tokens and cap hits. The scripts force adoption. A live model can choose separate decisions.

A synthetic [Desktop](../../../src/main/computer/desktop.ts) must implement `preflightStrokes(strokes, signal)` as a read-only check. Validate every path against the observed canvas and reject on abort, changed identity or geometry. Resolve without returning a value only on success. On each `perform(action, signal, baseline, stroke)` recheck the target, accept only one drag path and consume the previous verified binding before a `next` or `last` stroke. The first and intermediate strokes require baseline `same`. Implement `verify` from the actual synthetic state, including same window, focus, enabled, password and any requested comparisons. Test a failed check as well. Never derive verification from a send receipt. Confirm final pixels independently. Use `--plans` above to compare `strokeBatch` and `strokeBatches.proposed` (explicit true reaching the permission gate) against `strokeBatches.accepted` (passed preflight). Neither count implies delivery. The report excludes coordinates and window contents.

## Compare transport and prompt caching

For an offline comparison run `TOMO_TRANSPORT_BENCH=1 bun test test/context-reuse.test.ts test/websocket.test.ts`. On Windows PowerShell use the following commands.

```powershell
$env:TOMO_TRANSPORT_BENCH='1'
bun test test/context-reuse.test.ts test/websocket.test.ts
Remove-Item Env:TOMO_TRANSPORT_BENCH
```

The [matched fixture](../../../test/context-reuse.test.ts) reconstructs every request from the actual loopback payload and the referenced response. It checks every resulting input against a full HTTP replay, including masking, the current plan, revised instructions, supersession and image eviction. The simulated desktop uses 12 KiB image payloads. The scripts choose the decisions. They cannot measure prompt effectiveness, cost or live latency.

In WSL at `8f10322`, each cell below gives incremental requests and total JSON bytes. The full HTTP arm provides the reference context.

| Synthetic script | Full HTTP | Default WebSocket with fallback | Idle reconnect enabled |
| --- | ---: | ---: | ---: |
| Ten decisions, five strokes, missing mode on four and seven | 0 / 569,741 | 0 / 569,851 | 0 / 569,851 |
| Fifteen decisions, guidance, idle close after seven, repeated observations | 0 / 918,436 | 1 / 900,403 | 7 / 534,278 |

The drawing script forces both errors and their corrections. It reproduces zero incremental sends with one initial request, two plan changes and seven argument changes. No safe prefix reuse was available. The second script deliberately favors reconnect. It saves 366,125 serialized bytes against default fallback in this fixture. The byte counts depend on prompt, tool definitions and image sizes.

For a new diagnostics-enabled run, keep the private file local and print only fixed codes and measurements.

```sh
bun scripts/desktop-bench/hands-free/pilot.ts --transport "/path/to/events.jsonl"
```

- Match `run`, `turn` and `request` across retries. `prepareMs` measures transport setup through authentication and connection opening before send. It excludes query assembly, backoff and earlier failed attempts. `durationMs` starts at the send attempt. `firstOutputMs` ends at the first text or tool argument delta. `payloadBytes` counts serialized UTF-8 JSON prepared for each send, excluding headers, framing and compression. It cannot prove delivery.
- `socketReused` describes the connection. Only `matched` sends incremental context. Compare `inputItems` sent with `fullInputItems` available. `prefixItems` counts prior input plus output. `matchedItems` counts identical leading items, or null when no comparison ran. `contextRefreshed` marks the decision after guidance.
- Only the first mismatch is reported. `plan-changed` includes a moved working plan, `arguments-changed` includes masked calls, and `observation-changed` includes screenshot removal. Other changes use `message-changed` or `history-changed`. `no-new-input` means the new list was no longer than the candidate prefix. `initial`, `superseded`, `incomplete` and `missing-response` lack a usable candidate. HTTP sends full context, including `http-fallback` and `previous-not-found`. The first HTTP send after detecting a closed idle socket uses `idle-fallback` under the default policy.
- Provider `inputTokens` already includes `cachedTokens`. Either can be high on a full replay. Missing usage makes that total unknown. Older files cannot establish the reason for a full send. With `--no-diagnostics` there is no report to generate.

Idle reconnect is **off by default**. For a separate matched hands-free trial, set `TOMO_WS_RECONNECT_IDLE=1` in the host environment before launch. On PowerShell use `$env:TOMO_WS_RECONNECT_IDLE='1'` and clear it with `Remove-Item Env:TOMO_WS_RECONNECT_IDLE` afterward. Hold the prompt and scenario fixed. Check `run.start.reconnectIdle` and the `idle-reconnect` reason. Only an already closed or closing socket between decisions qualifies. The new socket authenticates again and receives full current context. Later requests can use matching prefixes. Without an idle close this option has no expected benefit. Keep the option unset for the prompt comparison below.

## Measure validation recovery

Run one hands-free task per launch on a disposable desktop with [private diagnostics enabled](../../../README.md#read-a-hands-free-timeline). Include any explicit Resume. After closing Tomo, score the local file with the following command, substituting its path. This prints only aggregates. Keep logs and screenshots private.

```sh
bun scripts/desktop-bench/hands-free/pilot.ts --validation "/path/to/events.jsonl"
```

The matched pilot below reports the same numbers under `validation`. To evaluate feedback itself, hold the prompt, model, task and desktop conditions fixed across versions. The two prompt settings on this build both include the feedback. Masked arguments and the separate working plan can require sending full context over WebSocket. Compare `model.request.incremental` and `payloadBytes` across versions. Older logs without `computer.validation` cannot establish rejection rates, causes or corrections with this scorer.

| Question | How to read the numbers |
| --- | --- |
| How often was input invalid? | `rejectionRate` is `rejected / evaluated` computer calls, null without evaluations. `retained` counts calls in kept responses. `unevaluated` includes permission denials, skipped calls and missing or unmatched validation records. Invalid tool order can reject several calls in one decision. An accepted call can still fail during execution. |
| What did those proposals cost? | `knownGenerationMs` and `knownGenerationTokens` sum the completed request behind each rejected decision once, including any paired plan and cached input. This excludes earlier transport retries. Check `missingGenerationTimes` and `missingGenerationUsage` before treating sums as totals. |
| Did the next decision pass? | Divide `acceptedNextDecision` by `rejectedDecisions` for the fraction followed immediately by successful validation. For the next observable computer proposal, including after look or plan turns, use `acceptedNextProposal / (acceptedNextProposal + repeated)`. The remaining rejected decisions were `superseded`, `interrupted` or `unresolved` at a gap or end. Report these counts too. A zero denominator leaves the fraction unknown. |
| How long until validation passed? | A burst starts at the first rejection. Repeat rejections extend it. The next acceptance in the same run and instruction version closes it as `recovered`. This is also one next-proposal acceptance. `knownRecoveryMs` and `medianRecoveryMs` use only completed bursts with both timestamps. Check `missingRecoveryTimes` and compare `recovered` with all `bursts`. A correction, interruption, unevaluated call, missing turn or run boundary ends attribution. |

Recovery delay includes intervening work and generation of repeat failures. Adding generation time to recovery delay would double count part of that interval. Passing validation only establishes that a later proposal passed local checks. It may be a different action. Verify the actual result independently.

## Matched desktop trials

The person running Tomo performs these trials. Use disposable canvases and the default desktop model and effort (Terra Medium) with desktop input enabled. Keep the foreground window, app version, zoom, selected tool, color, viewport, language, microphone, network and timing as consistent as possible. Use a new launch and blank canvas per trial. Log one task per file, including any continuation. Leave diagnostics enabled. Follow the [voice consent and privacy instructions](../../../README.md#hands-free-steering). Local logs can include private screenshots and replies. Never upload logs, transcripts, credentials or images.

Generate a private UTF-8 score sheet outside the repository. The 36 slots cover three scenarios × three repeats × two prompts × two platforms. Within each platform the order alternates by pair, and the second platform starts in the opposite order. Run only the appropriate platform's slots on each machine. Score locally.

```sh
bun scripts/desktop-bench/hands-free/pilot.ts > ~/tomo-pilot.json
bun scripts/desktop-bench/hands-free/pilot.ts ~/tomo-pilot.json
```

The first command creates a fresh sheet and overwrites any existing file at that path. On Windows PowerShell use `bun scripts/desktop-bench/hands-free/pilot.ts | Set-Content -Encoding utf8 "$HOME/tomo-pilot.json"` for generation. The second command prints aggregates only.

Set `TOMO_PLAN_PROMPT` to the slot's `baseline` or `example` for the launch. Baseline omits the worked example while retaining the same safety checks, drawing rules and scheduler. Only diagnostics-enabled runs honor the baseline override. The improved example is the default. Check `run.start.planPrompt`.

- On macOS use `TOMO_PLAN_PROMPT=baseline bun run pill --allow`.
- In native Windows PowerShell use `$env:TOMO_PLAN_PROMPT='baseline'` then `bun run pill --allow`. Clear the override with `Remove-Item Env:TOMO_PLAN_PROMPT` after testing.
- From a [prepared WSL checkout](../../../README.md#try-the-optional-floating-pill) with Windows Electron use `TOMO_PLAN_PROMPT=baseline WSLENV="TOMO_PLAN_PROMPT${WSLENV:+:$WSLENV}" bun.exe "$(wslpath -w "$PWD/src/main/pill/cli.ts")" --allow`. This runs the WSL source using Windows Bun. A separate Windows checkout has its own source.

Start listening, wait for Mic on, then say “Draw a blue rectangle on the left.” Start the next turn three seconds after finishing the first. Use the same pauses in both arms. Keep recognition splits, merged turns and false stops in the results.

| Scenario | Further turns | First useful edit to time | Verify at the end |
| --- | --- | --- | --- |
| Addition | “Put a circle beside it.” | From beginning the addition to a circle beside the rectangle | One blue rectangle and one adjacent circle |
| Correction | “Actually make the rectangle red.” | From beginning the correction to a red rectangle | One red rectangle, no blue duplicate |
| Burst | “Put a circle beside it.” “Make the rectangle red.” “Replace the circle with a square.” “Connect them with an arrow.” Leave one second between turns. | From beginning the replacement to a square in place of the circle | Red rectangle and adjacent square joined by an arrow, no obsolete circle |

Use an independent stopwatch or observer for `editMs` and `longestStallMs` (longest gap without useful progress while work was pending). Do not interact with the test computer to time it. Leave missing or unobserved times null. Never substitute first recognition, first dispatch or first screenshot for physical onset or visible change. Compare the first nonempty partial to commit separately. A final without a partial has unknown detection latency.

Enter the local path to `events.jsonl` in `log` (forward slashes work on Windows). Mark `verified`, `stale` (obsolete dispatch after commit), `replay` (duplicate work), `overwrite` (lost manual edit) and `falsePause` as true or false where observable. Use null for unknown. Inspect the view available **at the decision** before judging whether a standalone plan could safely have included an action. An ambiguous target, loading screen or uncertain earlier edit can justify another observation or question.

If a trial fails before a complete log exists, leave `log` empty and set `verified` to false. It counts as a failure with unknown cost. The scorer excludes untouched slots, rejects duplicate tasks and mismatched settings, and computes edit medians only on pairs with both timings. Compare failures and missing measurements alongside medians. Tokens include cached input once, output and discarded requests across all attempts, divided by verified completions. Any missing request usage leaves the ratio unknown. Review unknown aborted requests separately. Paired and standalone counts refer to retained proposals, including ones that failed validation.

## Separate interruption checks and proposed criteria

On each platform try a correction during a long stroke, then separate runs with physical takeover, spoken “pause” and the terminal Stop control. Check that an ordinary correction can finish the current stroke and prevents any stale next stroke. For pause and takeover, confirm release, make a manual edit, wait, then explicitly Resume. Check the fresh observation, preserved manual edit and absence of replay. Stop must prevent resumption. Compare recognition delay, pause requests, native stop-to-release and shutdown separately. Review release failures and missing evidence. Also try a compatible addition while speaking and an ambiguous “make that one red” with two plausible targets.

Suggested pilot criteria are at least 20% lower matched median edit time, no loss in verified completion or interruption behavior, no stale dispatches, duplicate replay or lost manual edits, and at most 10% more tokens per verified completion. Missing usage or safety observations leave the corresponding criterion open. Review outliers and worst stalls. Repeat at larger scale before making performance claims. Score the [combined decision experiment](#compare-combined-decisions) separately from prompt and transport changes.
