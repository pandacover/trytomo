# ADR 0018 · Resume compatible work after confirmed guidance

Accepted and implemented · 2026-12-22 · [Architecture](../architecture.md) · [Usage and opt-out](../../README.md#hands-free-steering)

## Context

“Also add a dot” can leave every remaining stroke valid. “Leave the bottom edge open” can invalidate just one. [Minimal](0009-minimal-desktop-steering.md) and [planned](0008-hands-free-steering.md) tasks previously discarded both queues. [Concurrent replacement](0016-concurrent-steering.md) starts a fresh decision but can take longer than checking the queued work.

In a signed-in benchmark with synthetic instructions, no warm classifier finished within 300 ms in 90 trials. When started together, GPT-6 Luna finished before a Terra selection in 8 of 10 cases, including all four compatible cases. The selection used an independent board and the classifier received action descriptions. That experiment measured request overlap. It could not establish how quickly Tomo could resume an actual drawing.

## Decision

Keep immediate revocation. This amends the handling of undispatched actions in ADRs 0008, 0009 and 0016. Only the [serial executor](../../src/main/computer/tools.ts) holds the validated actions. Confirmed guidance stops further dispatch. Already dispatched input can land. Finish its update wait and verification under the original dispatch version while access remains valid. Only a confirmed intermediate check with remaining input can produce a single-use continuation. An uncertain outcome, a failed check, a missing queue or multiple intervening revisions goes to the ordinary decision path.

With ChatGPT sign-in, input enabled and [concurrent replacement](0017-hands-free-defaults.md) on, warm a separate connection when a batch can qualify. Send no classifier request until an interruption leaves eligible work. The [runner](../../src/main/computer/run.ts) captures one authorized view after settlement. The [coordinator](../../src/main/computer/guidance.ts) starts the configured executor model (default GPT-6.1 Terra Medium) and [GPT-6 Luna](../../src/main/computer/compatibility.ts) with reasoning effort `none` together. Luna receives the same view, original goal, prior instructions, current plan if present, execution evidence, attempted prefix, exact proposed remainder and latest guidance. This is a separate request with storage disabled, no tools and no continuation ID.

Only a completed, unambiguous continue or append result can release the whole remainder. The replacement keeps running through revalidation. Revision, replacement, uncertainty, malformed output, classifier failure or its four-second timeout leaves the normal decision in control. If the replacement is ready before dispatch it wins, including during the final screen check. Stop, Pause, takeover, a new instruction and sustained visual change retain their local authority. A blocked classifier cannot delay a ready replacement.

### Native binding and ownership

The authorized decision capture uses the adapters’ passive read mode to preserve state. Periodic observation samples remain local. Drain any outstanding observation before another desktop operation. Compare a new local capture byte for byte with the decision view, including geometry and format. Check scope, input permission and version again. Preserve the original preflight. A normal capture consumes the previous verified target on both platforms and another preflight can clear the macOS stroke frame.

- [macOS](../../src/main/computer/macos.swift) retains `strokeFrame` and the verified focus across passive captures. The next drag uses the original frame and rechecks the bound target.
- [Windows](../../src/main/computer/windows.cs) keeps the frame window, geometry and verified target across passive reads. Native dispatch rechecks the target and original window. A single remaining stroke still uses `last`.
- When the replacement wins, take a normal capture to restore the current geometry and click reference. A mismatch invalidates that result. The continuation has already been consumed, so this comparison can force only one extra refresh. Clocks, carets, compression or animation can cause unnecessary fallback. A matching frame alone cannot prove focus or successful input.

When resuming, retire the competing request before the next input. Use the same checks between every pair of actions. Keep the original planned step on execution evidence without approving the old plan for new proposals. Record actual attempts, including uncertain delivery. The [query](../../src/main/agent/runtime/query.ts) discards obsolete output and refreshes the task with the receipt, ordered guidance and a new screenshot. The executor model still owes the user any additions and must verify the outcome. A resumed batch can itself be interrupted.

## Evidence and limits

Headless tests exercise [classification](../../test/compatibility.test.ts), [executor boundaries](../../test/executor-steering.test.ts), [HTTP and WebSocket races](../../test/guidance-race.test.ts) and [simulated pill speech and drawing](../../test/hands-free-resume.test.ts). The native binding assumptions above come from adapter code and synthetic controls. Real desktop timing, capture stability and physical interruption remain unmeasured.

A signed-in classifier smoke test used a rendered square with two completed sides and two remaining coordinate paths. All six classifications matched the expected route. The first took 2,887 ms and the rest took 1,329–1,434 ms. In two separate signed-in minimal runs, guidance arrived during drag two of four on an in-memory canvas with a simulated macOS adapter. An addition resumed strokes three and four and added stroke five exactly once. A revision to three strokes used the replacement and omitted stroke four. From guidance to the third simulated mark took 1,058 ms and 2,172 ms respectively, including 24 ms of simulated dispatch delay. These were different instructions with one sample each. They do not establish a speedup or an error rate.

The classifier can misjudge compatibility. Both calls can count toward usage even if one is cancelled locally. Disable both concurrent replacement and this extra request with `TOMO_CONCURRENT=0` or `concurrent: false`. API-key runs and ordinary tasks retain their existing behavior.
