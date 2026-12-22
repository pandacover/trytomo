# ADR 0002 · Execute ordered batches and distinguish verification outcomes

Accepted · Recorded 2026-12-18 · [Architecture](../architecture.md)

[ADR 0006](0006-independent-field-execution.md) supersedes the confirmed-only rule for a final, independently verified named edit. The rules for ordinary queued inputs remain in force.

## Context

Each model round trip costs time. In a small text simulation of three keyboard tasks on 2026-12-17, the model took 11 input responses with individual tools and four with ordered arrays. Both formats saved all three forms. This supports trying batches. It does not measure native app reliability.

## Decision

The model groups predictable inputs into one ordered array. The [executor](../../src/main/computer/tools.ts) dispatches them sequentially. For each input, distinguish three questions.

1. **Readiness.** Has the app had a chance to respond? A quiet screen can still be loading. The [desktop instructions](../../src/main/computer/tools.ts) ask the model to request another screenshot with `look_at_screen` if loading or a window animation makes the target or its position uncertain. Unrelated motion alone requires no refresh.
2. **Intermediate verification.** Is the expected state established well enough to send the next queued input? Use `same` for the original window, `transition` for an intentional switch and `observe` to end the batch for visual judgment.
3. **Outcome.** Did the intended work actually happen? Return a fresh screenshot after a batch or early stop when permitted. Stop and takeover cancel without further capture. A tool receipt alone cannot establish task completion.

The original [verification contract](../../src/main/computer/desktop.ts) allows only a confirmed check to continue a batch. Contradiction means evidence conflicts with the expectation. Unknown means evidence is missing. Both skip queued inputs. A fresh model decision can follow. The final action can omit the check. See the [exact rules and compatibility behavior](../../README.md#verify-a-batch).

## Evidence and limits

The old focus-only check treated an intentional switch to Spotlight as an unexpected window change. Commit `e52f770` added explicit transitions and control properties, and bound the next input to the verified target. This changed what Tomo could ask the OS to establish.

Across four MacBook attempts on 2026-12-17, all four recorded checks returned `unknown` with reason `unavailable`. Spotlight was visibly open twice. A Resolve search field showed a caret before a click. The records contained no successful window or transition comparison. They do not identify which native lookup failed. A screenshot alone cannot prove keyboard focus. The earlier Windows recipient-field mismatch is a separate observation with no established common cause.

### Diagnostic follow-up · 2026-12-18

The [original recipient sequence](../../test/computer.test.ts) expected an exact accessible name after clicking, then a matching field value after typing, before Enter. The original trace only establishes that the click check stopped the batch. A later subject check succeeded. The offline regression distinguishes a simulated name mismatch from inaccessible value evidence. It also exercises a successful retry using the field role and editability. The retry is scripted, and the verification policy is unchanged.

Both native adapters now report the failed lookup and detail using fixed codes. A failed pre-input observation can appear separately from a later failure. See the [diagnostic guide](../../README.md#diagnose-a-stalled-run). These records omit raw accessibility text. Stored screenshots can still contain sensitive information.

### Live Windows recovery · 2026-12-18

During an email reply task, Tomo opened Task View with Win+Tab on turn 2. It refreshed the screen, clicked the browser on turn 4 and continued through turn 31 without a takeover signal. This run did not exercise Alt+Tab.

Six of seven checks confirmed the expected state. All seven post-input checks took 117 ms combined. After a taskbar click, the returned screenshot still showed the browser mid-animation. The next click targeted the search box in that image, but the resulting screenshot showed a different app. The verifier reported `sameWindow: true` and keyboard focus, then `role / unsupported`. It skipped Select All, typing and Enter. Tomo restored the browser, broadened the search and verified the sent reply.

The [Windows readiness check](../../src/main/computer/windows.cs) returned after 64 ms on both minimize and restore. It checks for a quiet period after window or accessibility events and a responsive app. Painting can continue afterward. On restore, the first frame showed a partial window. A refresh about four seconds later showed the full browser with no intervening Tomo input. The interval between observations gives no precise animation duration.

On minimize, the next click began 4.6 seconds after the screenshot result. `sameWindow` compares the window immediately before and after input. It says nothing about the interval since capture. We lack a pre-click frame and the receiving window's identity, so the exact sequence remains uncertain. This incident does not explain the original recipient-field failure or the Mac checks.

**Offline investigation.** With simulated Windows events ending at 32 ms and a 180 ms animation, the current wait returned at 64 ms. Extending the quiet period to 100 ms still returned early at 132 ms. Reusing the pointer path window and bounds check caught a switch after capture, but missed a simulated switch where Windows already reported the new window while old pixels remained visible. A matching editable field in the wrong window even passed verification. Requiring foreground ownership of every click also blocked valid switches to visible background windows.

**Follow-up.** Try model-directed refresh first. A single image can look settled even when the target is about to move. Compare wrong-target clicks, unnecessary refreshes and completion time on window switches and on stable controls beside moving content. Keep automatic recapture and pre-click comparisons deferred. No live macOS comparison yet.

Nine scripted cases exercised recovery with a simulated native helper. When the helper rejected a click before movement and recapture succeeded, the [executor](../../src/main/computer/tools.ts) skipped queued inputs, returned a fresh screenshot and requested a new decision without replaying the click. A standalone stale flag was ignored. If movement has begun, report possible partial input. Keep post-input verification because the target can still change after the last check.

### Live MacBook captioning attempts · 2026-12-18

All five attempts reached Resolve. The first used Cmd+Tab. Two refreshes still showed the app switcher, then Tomo clicked Resolve. The screenshot showed Resolve with the switcher fading. The host reported takeover 84 ms after returning that screenshot. The user confirmed they did not intervene. The [macOS monitor](../../src/main/computer/macos.swift) sends the same signal for an event without Tomo's marker and for a disabled input monitor. The trace cannot distinguish those causes or show that Cmd+Tab triggered the stop.

The other four attempts used Spotlight. In the longest attempt the model also requested a fresh screenshot as an import dialog faded. These observations show the refresh path in use. There was no controlled comparison with the earlier instructions.

All six intermediate checks were for Spotlight. Five starts from T3 Code reported `focused_element / missing` before input and `baseline_window / missing` on fallback. The [Mac verifier](../../src/main/computer/macos.swift) obtained a focused target after the shortcut but could not establish a change, so it skipped queued typing before checking the destination's name and role. The model recovered from the screenshot in every case. The one switch from Resolve confirmed. This identifies the missing evidence, but cannot establish why the source app supplied no usable baseline.

One attempt imported a subtitle track and issued Save. The preview showed both the existing titles and overlapping, cropped subtitles. The three later attempts asked Tomo to continue the existing titles.

**Where inspection ended.** Attempt 3 scrolled, zoomed and selected a Text+ clip before replying on turn 7. Attempts 4 and 5 replied on turn 4 without sending input in Resolve. Their first editor screenshots matched attempt 3's last screenshot pixel for pixel below the macOS menu bar. The difference in turn counts reflects the view already open when Tomo arrived.

All three showed the selected clip's transform settings. Tomo never opened the adjacent Title tab to read the text or checked nearby clips against the transcript. The preview already showed words from a cue before its approximate start time. Establishing which words were missing required more evidence. Attempt 4 asked whether to continue across multiple tracks. Attempt 5 explicitly allowed that layout and Tomo recognized it, but still cited the risk of disturbing existing titles. Each [attempt starts fresh](../../src/main/computer/run.ts), so the clarification came from the new instruction.

**Why the runner exited.** The source remained available in all three request chains. Each final response was complete with no tool calls. The [runtime](../../src/main/agent/runtime/query.ts) ends the reply in that case and the runner records `returned` even for a question. No verification check blocked an editor action. In an offline replay of each action sequence with scripted responses, placeholder images and a simulated Mac desktop, substituting a single inspection click for the final reply dispatched the click and reached another model request in all three cases. This tests the executor only.

**Prompt follow-up.** With input enabled, the [desktop instructions](../../src/main/computer/tools.ts) now ask Tomo to investigate uncertainty without changing the work, compare existing examples with the source and verify a small reversible change before continuing. The [scripted tests](../../test/computer.test.ts) check that both platforms receive this guidance even after an interrupted batch.

The next Terra Medium attempt lasted 65.6 seconds and ended on turn 22 with a complete text-only reply. Tomo opened Title, inspected two clips and revisited the transcript. It cited uncertain timing and placement without attempting an edit or asking a question. The playhead was first before the titles and then just past the last visible group at 01:00:04:10. The viewer never showed the assembled example. The final request chain still showed the relevant transcript line above Spotlight. The user instruction and initial views also changed, so this run cannot isolate the prompt's effect.

On turn 16 Spotlight visibly contained the literal placeholder `[text hidden]`. Tomo corrected the search on turn 17. The [runtime](../../src/main/agent/runtime/query.ts) passes original arguments to dispatch but uses [masked arguments](../../src/main/agent/runtime/toolLog.ts) in subsequent requests. Reuse of a placeholder from history is plausible. The trace cannot prove how the model chose that text.

**Terra High follow-up.** All nine requests used High with the same user instruction as Medium. The transcript already showed the relevant cue and Resolve opened with a title selected near the end of the example. Medium had started in a different part of the timeline. High selected the last visible word and moved the playhead into the group at 01:00:03:24, revealing the staggered layout. A masked keypress produced no visible change. The [final request omitted the transcript images](0004-visual-working-memory.md#context). After 40.4 seconds Tomo reported uncertain word timing and placement without adding titles or asking a question. Neither run reached a limit. The different starting views and source availability prevent attributing the difference to effort.

**Estimated timing allowed.** The next High run explicitly allowed approximate timing and placement. It also started with the last title selected and the assembled example already visible. Tomo copied that title and pasted it on the same track immediately after the group. On turn 10 an Inspector click returned `focus_window / unsupported` before input and `baseline_window / missing` on fallback. The executor skipped Select All and typing. Tomo recovered in separate calls and the Inspector showed the first missing word in the copy on turn 12. The playhead stayed at the copy's end, so no screenshot showed the new word in the preview.

Tomo revisited the transcript, corrected a second occurrence of the literal Spotlight placeholder and returned to Resolve. On turn 19 the click selecting the copy lacked a check, so the executor skipped Backspace. Tomo issued Backspace separately on turn 20. The copy disappeared and the previous titles appeared in place. The run ended normally on turn 21 after 67.4 seconds. Tomo described removing a test to avoid leaving unfinished work. The evidence shows it could edit a duplicate. It does not establish why it abandoned the phrase or whether the changed instruction alone led to the first edit.

**Single-phrase follow-ups.** The user supplied three words directly in the instruction. The first High attempt repeated the Cmd+Tab sequence. The switcher remained open through two refreshes, then Tomo clicked Resolve. The monitor reported takeover 124 ms after the screenshot, before any editor input. Measured from the start of the click tool call, the two stops occurred after 281 and 283 ms. The repeated timing warrants testing switcher selection separately from modifier release. The signal still cannot identify the cause.

The second attempt specified Spotlight. Tomo inspected five titles and undid an initial paste that covered part of an existing clip on V2. It then copied titles onto V3–V5, changed their text and aligned their ends with starts staggered five frames apart. The original V2 clip was visible again. At 01:00:04:20 the last two words appeared to overlap. The copies came from much shorter words and Tomo had not adjusted their on-screen positions.

On turn 40 Tomo changed viewer zoom from 29% to 50%. The tool returned an image, but the [turn limit](../../src/main/agent/runtime/query.ts) prevented another model request. The run ended after 111.9 seconds without a final evaluation. Six tool results reported errors, including three missing intermediate checks, one rejected batch and two unavailable window baselines. Several still delivered the first input. The runner did not trigger a rollback. The screenshots establish visible progress, not persistence after reopening or a finished layout.

**Turn limit follow-up.** The [desktop runner](../../src/main/computer/run.ts) no longer sets a turn limit. The [terminal client](../../src/main/computer/cli.ts) still enforces the five-minute timeout, and Stop and takeover still end the attempt. A [scripted regression](../../test/computer.test.ts) reproduced the cutoff and now verifies that turn 41 receives the screenshot, issues another action and reaches a final reply on turn 42. Live layout correction remains unverified.

**Successful single phrase.** The next Terra High run finished in 129 seconds on turn 39. Resolve started at 50% viewer zoom and a different playhead position. The first T3 Code screenshot included a prior discussion of overlap. Tomo inspected the assembled reference and copied titles from V3, V6 and V7, including one from an earlier group. Their distinct positions kept the three new words separate in the final preview. The starts were three frames and then five frames apart. Tomo extended the last two clips to end with the first, one second after the group began. The visible earlier titles remained in place. After Cmd+S the Edited indicator disappeared.

The user reported perfect synchronization. The runner provided screenshots and no audio, so the trace verifies the stagger and layout but cannot independently establish speech alignment. This run used fewer than 40 turns. It shows a successful choice of source titles without demonstrating correction of an existing overlap or the effect of removing the limit.

### Offline optimistic continuation · 2026-12-18

The [paired experiment](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/optimistic/README.md) exercised the shared executor with 11 simulated macOS cases and 11 Windows cases per policy. Both policies kept the early-stop screenshot. The proposed alternative issued one local typing call for a preselected public query after a missing baseline or unsupported role, without waiting for a fresh model decision. It left the original check unknown. Contradiction, missing expectations, explicit observation, loss of input permission and takeover never triggered local continuation.

Confirmed-only batching with scripted recovery completed 8 of 22 attempts with 9 wrong-target actions. Optimism completed 10 with 11 wrong-target actions. Both made five wrong clicks. Wrong writes rose from four to six. Scripted model calls fell from 72 to 68 and extra turns from eight to four. Assumed costs gave 157.76 versus 150.96 simulated seconds. These figures describe deliberately selected cases, with no live model or desktop timing.

On each platform an unclear view hid a correct target, where optimism helped. The same verification evidence also occurred with a visibly wrong window, where fresh judgment avoided typing. A misleading view fooled both policies. Even a confirmed role in an unchanged window could describe the wrong field. **Keep confirmed-only batching for now.** The follow-up below tests whether the destination can be independently identified and bound to the next input when source evidence is missing.

### Offline destination verification · 2026-12-18

**Proposal only.** When the preceding transition is unknown, check whether the next input depends solely on reaching an independently specified recipient. A current match cannot prove that the shortcut changed focus or a previous edit succeeded. The [offline comparison](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/optimistic/destination.md) kept the original result unknown and the early-stop screenshot. For one eligible public query, it resolved a unique intended field, bound the live instance and rechecked identity and safety at simulated dispatch. It withheld typing if that evidence failed.

Each policy ran 25 macOS and 25 Windows simulations through the shared executor. Confirmed-only with scripted recovery, optimism and destination checks respectively completed 16, 18 and 12 attempts. Wrong-recipient writes were 14, 16 and four. Separate protected writes were four, four and zero. All three made 11 wrong clicks before recovery could help. Scripted calls were 180, 150 and 150, with assumed totals of 395.32, 336.52 and 332.08 seconds. Some savings came from stopping early.

The existing adapters can compare a focused instance and recheck a confirmed binding. The proposed resolver assumes independent window or overlay scope and a complete inventory of controls with usable field identities. Removing the inventory eliminated all local recoveries. Two wrong writes survived because focus changed after the final read. Two more came from weak confirmations outside recovery. **Retain confirmed-only batching.** Native availability, mistaken matches and time between recheck and delivery remain unmeasured.

### Independent inspection after a stopped batch · 2026-12-18

[ADR 0005](0005-desktop-fields.md) adds on-demand inspection and replacement in a named foreground window. These calls leave the earlier result and skipped queue intact. An independent check can establish where the next edit would go without establishing how the app got there. The [new comparison](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/fields/README.md) includes a missing baseline, a wrong same-app window, ambiguous siblings and a late edit. Its synthetic controls do not establish native coverage. Confirmed-only batching remains in force.

## When to revisit

Compare the [verification contract tests](../../test/verification.test.ts) and [native Windows](../../test/windows.test.ts) and [simulated macOS](../../test/macos.test.ts) cases with fresh live evidence. The earlier logs cannot establish which lookup failed retroactively.

**Open alternatives.** [ADR 0006](0006-independent-field-execution.md) covers a final named field edit. Other forms of local continuation remain open. Test independent field identification on disposable native workflows, including same-app windows, overlays and replacement controls. Compare recovery, wrong-target actions, partial input and latency before changing the rule.
