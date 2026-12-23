# ADR 0019 · Save submitted speech and decision screenshots

Accepted and implemented · 2026-12-23 · [Architecture](../architecture.md) · [Read a timeline](../../README.md#read-a-hands-free-timeline)

## Context

A user asked Tomo to change the color of a triangle while it was working. Timing events showed when Tomo replaced a request, but the saved run omitted both the words Tomo received and the canvas it saw. Input dispatch alone cannot establish that the intended color appeared.

## Decision

During dogfooding the pill enables content capture in its existing per-launch local diagnostics. This supersedes the exclusions for accepted voice submissions and decision images in [0008](0008-hands-free-steering.md), [0009](0009-minimal-desktop-steering.md), [0012](0012-spoken-choices.md) and [0013](0013-direct-launch.md). The [launch opt-out](0007-floating-pill.md) remains available through `--no-diagnostics`. The terminal runner and programmatic callers retain their prior behavior unless a host explicitly enables `captureContent`.

- Save instructions, guidance and answers at submission. Retain the text the user submitted after review. Include accepted local voice launches. Keep provisional speech, rejected drafts, microphone audio and account messages out of the log.
- Save the authorized views already used to prepare decisions and tool results. A native steer can send a view before the response is accepted. Record it once on send. Preserve the [shared decision view](0018-resuming-compatible-batches.md) while excluding polling samples and comparison-only reads. No extra screen captures are requested.
- Keep the ordered event file and numbered images together. Link each hands-free request to the task revision and most recent observation. Several decisions can use the same image, and earlier observations can remain in model context. A batch may produce only one result image. Retain masking of minimal model replies and raw tool arguments.

## Consequences

Submitted speech and screenshots can reveal sensitive information. The pill warns at startup and in the hands-free menu. Files remain local, unencrypted and on disk until deleted. Disk use increases with observations. The diagnostics writer queues writes independently of input and Stop. Tomo does not reload the files into task context.

[Voice tests](../../test/hands-free.test.ts), [observation tests](../../test/observation-log.test.ts) and a [mid-drag replay](../../test/hands-free-resume.test.ts) check submitted text, image contents, revision links, permission loss and exclusions using synthetic speech and desktops. Native capture and disk performance under sustained use remain unmeasured.
