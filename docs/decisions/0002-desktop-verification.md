# ADR 0002 · Execute ordered batches and distinguish verification outcomes

Accepted · Recorded 2026-12-18 · [Architecture](../architecture.md)

## Context

Each model round trip costs time. In a small text simulation of three keyboard tasks on 2026-12-17, the model took 11 input responses with individual tools and four with ordered arrays. Both formats saved all three forms. This supports trying batches. It does not measure native app reliability.

## Decision

The model groups predictable inputs into one ordered array. The [executor](../../src/main/computer/tools.ts) dispatches them sequentially. For each input, distinguish three questions.

1. **Readiness.** Has the app had a chance to respond? A quiet screen can still be loading. The [desktop instructions](../../src/main/computer/tools.ts) ask the model to request another screenshot with `look_at_screen` if loading or a window animation makes the target or its position uncertain. Unrelated motion alone requires no refresh.
2. **Intermediate verification.** Is the expected state established well enough to send the next queued input? Use `same` for the original window, `transition` for an intentional switch and `observe` to end the batch for visual judgment.
3. **Outcome.** Did the intended work actually happen? Return a fresh screenshot after a batch or early stop when permitted. Stop and takeover cancel without further capture. A tool receipt alone cannot establish task completion.

The current [verification contract](../../src/main/computer/desktop.ts) allows only a confirmed check to continue a batch. Contradiction means evidence conflicts with the expectation. Unknown means evidence is missing. Both skip queued inputs. A fresh model decision can follow. The final action can omit the check. See the [exact rules and compatibility behavior](../../README.md#verify-a-batch).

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

One attempt imported a subtitle track and issued Save. The preview showed both the existing titles and overlapping, cropped subtitles. In the three later attempts requesting continuation of the existing titles, the model ended after 7, 4 and 4 turns. The last two ended on the first Resolve screenshot without issuing any input there. The source image was still in context in all three. No verification check blocked an editor action in these attempts. Test how the model investigates a reference and attempts a reversible first step separately from changes to batch verification.

## When to revisit

Compare the [verification contract tests](../../test/verification.test.ts) and [native Windows](../../test/windows.test.ts) and [simulated macOS](../../test/macos.test.ts) cases with fresh live evidence. The earlier logs cannot establish which lookup failed retroactively.

**Open alternative.** Optimistic execution would allow some predictable inputs to continue on missing evidence. We have not decided which actions qualify or how to bound wrong-target risk. Explicit mismatch, lost permission and takeover are different cases. Evaluate recovery and wrong-target actions alongside latency before changing the rule.
