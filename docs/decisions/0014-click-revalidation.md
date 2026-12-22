# ADR 0014 · Recheck a proposed click against its observation

Implemented for opt-in evaluation · 2026-12-22 · [Architecture](../architecture.md)

## Context

A window can finish moving while a model response is pending. The [Windows transition investigation](0002-desktop-verification.md#live-windows-recovery--2026-12-18) found a click based on an image taken mid-animation. Committed speech invalidates an old decision, but a visual change alone can leave its coordinates stale.

## Decision under evaluation

Keep [on-demand observation](0001-desktop-first.md) and [one sequential loop](0008-hands-free-steering.md). With [click checks enabled](../../README.md#recheck-a-click-before-sending-it) and input authorized, the helper keeps one pre-JPEG screenshot until replacement, input or shutdown. Before the first click in a steered batch, compare display geometry, foreground window and bounds, then the clipped 8 × 8 patch around the proposed point. The helper takes a full local capture for consistent scaling and returns only a boolean. No timer samples the screen.

A failed or unavailable comparison withholds the batch before dispatch. Return a fresh, normally authorized observation for the next model decision. A correction during the check takes priority and supplies its own fresh observation. If another click fails before input or revised guidance, ask the user how to proceed. Never replay the old click automatically. Stop, takeover, access checks, plan requirements and ordinary batch verification still apply.

## Evidence and limits

The [pill tests](../../test/hands-free.test.ts) move a simulated target during inference. Both modes selected the moved target without speech and switched targets on a spoken correction during the check. Repeated changes yielded a question. Stop, takeover and lost scope prevented delivery. The [Windows tests](../../test/windows.test.ts) compile the helper and exercise changed and unchanged pixels, edges, bounds, display changes and unavailable reads with simulated providers. The [macOS protocol](../../test/macos.test.ts) ran with a fake helper. Swift compilation and native captures remain unverified.

An exact patch can change during harmless animation or stay identical over a different control. Changes after comparison can still race delivery. This covers clicks only. A mismatch can cost both the local check and another full screenshot plus inference. Measure check time, false alarms, misses and time to the correct visible action on disposable desktops before considering a default change.
