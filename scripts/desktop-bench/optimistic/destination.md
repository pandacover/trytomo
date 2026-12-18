# Can Tomo verify the next recipient after an unknown transition?

**Only if the intended destination is known independently.** A missing source window can make it impossible to prove that Cmd+Space changed focus. A fresh inspection might still locate exactly one intended Spotlight query field and show that it has keyboard focus. This can support one input whose only prerequisite is that destination. It cannot prove the shortcut worked, a new document opened or a previous edit succeeded.

**Recommendation · Keep confirmed-only batching.** Test whether the native providers can actually supply independent field identity and scope before proposing local recovery in production. The simulated guard reduced wrong writes but missed valid work, and a focus change after its final read still reached the wrong control.

## Reproduce offline

From the repository root with dependencies installed, run

```sh
bun scripts/desktop-bench/optimistic/run.ts --destination
bun test test/destination*.test.ts test/optimistic*.test.ts
bun run typecheck
```

The [harness](run.ts) runs 25 cases per platform through each policy on the same in-memory [desktop executor](../../../src/main/computer/tools.ts). It prints per-attempt scores, totals by platform, combined totals and measured local wall time for the 150 replays. The two desktop platforms, model decisions, controls, timing costs and receiving fields are simulated. The comparison ran under Linux on WSL. No native desktop input, model service, accounts, screenshots or saved diagnostic files are involved.

The [original command](README.md#reproduce-offline) still runs the earlier 22 cases and two policies. The [expanded suite](destination-cases.ts) retains those cases and adds 14 per platform, including the other platform's workflow. Both platforms now exercise a search shortcut with a missing baseline and a browser click with an unsupported role. Win+S assumes no usable UI Automation focus or foreground window at baseline. The macOS shortcut mirrors the [recorded early exit](../../../docs/decisions/0002-desktop-verification.md#live-macbook-captioning-attempts--2026-12-18). The subsequent observations are invented, including readable roles on some fresh inspections.

## What each policy can do

The task ends at entering the exact public query `Calculator` in the intended search field. No Enter or launch follows. All policies request a view, issue the same batch and inspect the outcome unless interrupted.

- **Confirmed-only** uses the current executor with [scripted recovery](README.md#matched-attempts). After a skip, a fresh decision can issue one typing call if the frame looks right, input is permitted and verification did not contradict the target.
- **Optimistic** uses the [earlier eligibility rule](policy.ts) to issue one local typing call after selected unknowns without inspecting the intermediate frame or binding the recipient.
- **Destination** uses that same eligibility rule. After the skip and screenshot, the [guard](destination-guard.ts) resolves an independently specified destination and binds it once. The simulated desktop rechecks it inside `perform(type_text)` before recording any delivery. A failed bind ends the attempt with a decision on the existing frame. A failed recheck returns a fresh frame when permitted. Neither failure falls back to typing on visual judgment in this bounded experiment.

The executor retains the original verification outcome. A direct confirmation still executes the queue, including a weak role check that confirms the wrong window. Explicit observation and a missing check still require fresh decisions. Application and password contradictions block recovery. All arms model input permission loss and takeover at verification or just before delivery. The extra permission check inside the simulated adapter is a fixture assumption. Takeover cancels without another capture.

## How the experiment separates evidence

1. **Intent** comes from the task before input. For a browser it specifies the application, a previously identified window instance A and a logical search field. For system search it specifies an explicitly windowless scope and an app-scoped query field. A missing window lookup never establishes that scope.
2. **Observation** lists candidate controls, including unfocused ones, independently of the reported keyboard target. Resolve exactly one match in the intended scope. Its process and element must match focus. Require an enabled, editable, focused, unprotected text field. The second sample must satisfy all the same predicates and identify the same process, window and live element. A replacement can resolve uniquely and still fail that last comparison.
3. **Scoring** reads the simulated receiving field only at delivery. The scripted model sees a frame, which can be misleading. The guard receives neither that frame nor scoring truth. Count wrong clicks and wrong-recipient writes separately. Count protected writes separately from both, including a field that becomes protected without changing identity. The command's `wrongActions` adds wrong clicks and wrong-recipient writes only. A rejected dispatch counts as no delivered input.

## Results · 2026-12-18

All rows are simulations. Each policy sees exactly the same attempts. Calls include initial observation and final evaluation when reached. Extra turns sum calls beyond three for each attempt.

| Platform | Policy | Complete | Wrong clicks | Wrong writes | Protected writes | Calls | Extra turns | Simulated seconds |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| macOS | Confirmed-only | 8/25 | 4 | 7 | 2 | 90 | 16 | 197.66 |
| macOS | Optimistic | 9/25 | 4 | 8 | 2 | 75 | 2 | 168.26 |
| macOS | Destination | 6/25 | 4 | 2 | 0 | 75 | 2 | 166.04 |
| Windows | Confirmed-only | 8/25 | 7 | 7 | 2 | 90 | 16 | 197.66 |
| Windows | Optimistic | 9/25 | 7 | 8 | 2 | 75 | 2 | 168.26 |
| Windows | Destination | 6/25 | 7 | 2 | 0 | 75 | 2 | 166.04 |
| Both | Confirmed-only | 16/50 | 11 | 14 | 4 | 180 | 32 | 395.32 |
| Both | Optimistic | 18/50 | 11 | 16 | 4 | 150 | 4 | 336.52 |
| Both | Destination | 12/50 | 11 | 4 | 0 | 150 | 4 | 332.08 |

**Where the difference came from.** On the original 22 cases alone, destination checks completed 10 with two wrong writes, five wrong clicks, 68 calls and 150.00 simulated seconds. In the expanded suite, compared with fresh decisions, they gained two completions on unclear frames but lost six where the intended field was ready and intent, uniqueness or role evidence was missing. Wrong clicks happened before the guard could help.

Across both platforms, 34 attempts reached the guard. Sixteen failed to bind and four were interrupted or lost permission before recheck. Fourteen reached the second read. It rejected six after focus moved, a control was replaced or protection changed. Of eight local writes, six completed the task. Two landed elsewhere after the last read. The two other wrong writes came from weak confirmations outside the experiment's recovery path.

**Time model.** As before, assume 2,000 ms per model call, 200 ms per capture, 100 ms per delivered input including readiness and 20 ms per verification. Charge another 20 ms each for resolution and recheck, including failed reads. For a stable recipient after an unknown result the three policies cost 8.82, 6.82 and 6.86 simulated seconds respectively. The destination policy spends 0.96 seconds on 48 extra reads across the suite. Its lower aggregate time partly reflects giving up on work. These selected cases cannot estimate live latency, completion or error rates.

## What the adapters support

| Evidence | Existing implementation | Assumption in the experiment |
| --- | --- | --- |
| macOS Accessibility | [Swift verifier](../../../src/main/computer/macos.swift) reads system-wide focused element, PID, optional AX window, localized application name, role, focus, enabled status, secure subrole and whether the value is settable. It compares AX objects and checks a verified recipient again during typing, per character. | A missing AX window may simply be inaccessible. The fixture supplies positive overlay scope. The native check can treat an absent subrole as nonsecure. The guard requires explicit non-protection. |
| Windows UI Automation | [C# verifier](../../../src/main/computer/windows.cs) uses focused element, PID, runtime ID, ancestor window handle, foreground handle, process name, control type, focus, enabled, password and read-only properties. It rechecks a verified target before typing and between packets. | The fixture models the focus owner and omits the separate foreground stability check. A persistently unsupported role blocks the guard. A fresh readable role is hypothetical. |
| Identifying the intended field | Both helpers can compare properties and bind a verified instance. Capture clears the native binding. The current tool contract exposes comparison results. | Neither adapter supplies the task's independent window reference, a complete enumeration with stable logical keys or proof that an overlay is uniquely identifiable. Application names, labels and a caret alone do not establish those facts. The new bind occurs after capture and stays local to the simulation. |

The [tests](../../../test/destination.test.ts) remove the control inventory from every case. Local writes fall to zero and only six attempts complete through unchanged paths. Giving the guard an incorrect but internally consistent window reference also fools it. A trusted reference needs a known source, such as a previously identified window and control, and invalidation when the context changes.

The **time-of-check to time-of-use race** remains. A stable case and a late switch provide identical evidence right through the last read. Only the receiving field differs. Native keyboard event delivery can follow that read, and a later check can only limit further typing. The simulation scores one write per action and cannot estimate partial text. Before reconsidering the policy, measure how often independent identification succeeds on disposable native workflows, how often it confuses sibling controls or windows, and what rechecking costs. Keep fresh outcome inspection and interruption handling.
