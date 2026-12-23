# ADR 0009 · Offer hands-free steering without a required plan

Accepted for opt-in evaluation · Implemented in memory 2026-12-19 · [Architecture](../architecture.md)

> [ADR 0019](0019-pill-diagnostics.md) supersedes the pill logging rules below for submitted speech and decision screenshots.

> [ADR 0018](0018-resuming-compatible-batches.md) retains immediate revocation and allows a verified remainder to resume after a compatibility check during signed-in concurrent steering.

> [ADR 0017](0017-hands-free-defaults.md) supersedes the launch defaults recorded here.

[ADR 0010](0010-strict-desktop-tools.md) supersedes the empty argument objects below with explicit redaction and requires a single `batch` wrapper for minimal computer calls.

[ADR 0015](0015-native-steering.md) supersedes the wait for an outstanding response on supported WebSockets. Confirmed guidance still invalidates pending decisions immediately.

## Context

The [three-arm comparison](0008-hands-free-steering.md#evolving-tasks-comparison--2026-12-19) favored C on median verified return and token use. It also required more document requests than A and had the longest individual stall. All 18 trials used synthetic fixtures. Their results apply to the frozen benchmark. A change to the default remains open.

## Decision

Keep [ADR 0008](0008-hands-free-steering.md) as the default. Offer [minimal mode](../../README.md#try-minimal-hands-free-steering) for new hands-free tasks and explicit host requests. The mode belongs to the task through listening changes, questions, corrections, takeover and Resume. It grants no permissions.

- Keep one sequential model loop and one executor. The [task](../../src/main/agent/task.ts) holds ordered instructions and answers, versioned questions and execution evidence. The model can clarify, inspect, act or reply. It receives no plan state, plan tool, pending step requirement or revision to echo. The host rejects multiple tool calls in one decision.
- Bind each decision to a running attempt and the task version at observation. If guidance arrives during capture, observe again. Check scope before sharing an image, including on retry. A committed change wakes backoff, invalidates pending calls and drops stale answers, including during desktop shutdown. Already dispatched input can land. Preserve uncertain outcomes for reconciliation. Ordinary partial speech leaves work running. Pause and takeover require explicit Resume with renewed checks and a fresh view. Stop ends the task.
- Retain provider call and result pairs. Supply empty argument objects, local result status, executor facts, validation guidance and recent images. A field token is available for the next decision only. A new attempt starts from task history and a fresh image. Keep raw proposals, tool payloads, speech, replies and images out of minimal task diagnostics. The model still receives the user’s confirmed instructions, answered questions and permitted observations.
- Accept ordinary ordered actions or one to four independent strokes. Convert validated point lists to existing single-path drags. Preflight the full set before batching, then check authorization, window and focus between separate dispatches. Keep [ordinary verification](0002-desktop-verification.md) and [independent field execution](0006-independent-field-execution.md). A confirmed focus check cannot verify a mark.

## Consequences and checks

In the [mid-decision comparison](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/deferred/README.md), the host received a correction or an addition 500 ms into its first request. The [repeat without a redundant capture error](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/deferred/results.md) measured 2.67 s median to the corrected B with immediate invalidation and 6.17 s with one deferred input. Three of six deferred corrections needed additional model calls. For additions, the first useful text appeared at 0.93 s with deferral and 2.70 s with current C. Each policy reached AB first in two pairs. All 40 live-model typing attempts across both passes verified. These are simulated field changes on a fixed target. Speech, native paint latency, drawing and subjective preferences remain unmeasured.

On 60 synthetic updates, none of the local classifiers tested in WSL preserved at least 24 of 30 compatible edits while blocking all 30 unwanted edits. We retained immediate invalidation and removed the experimental classifiers.

**Proposed only.** Selective deferral would require an explicit user choice to finish one identified, reversible edit before considering an addition. The host would still have to verify the exact operation, target and permissions. A new correction, uncertain match, pause, takeover or stop would revoke the allowance. The current host cannot establish that match from arbitrary speech and a pending model request. Immediate invalidation remains in force.

The model must reconcile outstanding requests and dependencies from context. A reply can still claim success incorrectly. Masking arguments can require sending full context again. Reduced diagnostics limit visual debugging. Compare missed work, false claims, visible corrections, stalls and cost on longer tasks before reconsidering the default.

WSL [host](../../test/steering.test.ts), [synthetic speech](../../test/hands-free.test.ts), [protocol](../../test/minimal-runtime.test.ts) and [executor](../../test/minimal-computer.test.ts) tests exercise the product path. Both [scripted workflows](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/council/README.md#check-the-current-application-offline) matched the corrected artifacts after partial delivery, manual repair and Resume. The document saved once. The negative controls detected early or false completion and withheld unauthorized input. These checks use scripted decisions. These two product workflows still need live model measurements. The separate typing trial covers a single field.
