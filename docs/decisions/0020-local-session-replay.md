# ADR 0020 · Local session replay

Accepted and implemented · 2026-12-24 · [Architecture](../architecture.md) · [Replay instructions](../../README.md#replay-a-pill-session)

## Context

A spoken correction can replace a proposal, interrupt a stroke or resume compatible actions. [Submitted speech and decision screenshots](0019-pill-diagnostics.md) establish what Tomo received and saw. To investigate a color change we also need to distinguish proposals, pointer dispatch, delivery, verification and any subsequent visible effect.

## Decision

Extend the pill’s existing local diagnostics. The launch opt-out remains `--no-diagnostics`. The host uses the existing monotonic launch clock. No extra model requests, screen reads or microphone sessions are needed.

- Estimate speech onset from the first three consecutive 20 ms windows of microphone energy at or above 256 RMS in PCM16 units. Backdate from host receipt by the buffered sample duration. A partial freezes the estimate for that turn. An absent estimate stays null. Recognition and interruption still use their existing signals. Keep audio and provisional text out of the log.
- With content capture enabled, describe model proposals using fixed tool and action labels and stroke counts before minimal mode drops arguments. Carry the request’s observation and revision context forward to the proposal. Use the recorded [compatibility verdict](0018-resuming-compatible-batches.md) and executor events to explain subsequent handling. Omit private reasoning and keep existing masking.
- Record pointer coordinates at dispatch, including sampled paths in screenshot pixels. The native helper may stop early. Check delivery evidence and later observations before inferring a result.
- Since 25 Dec, include [native command failures](../../README.md#diagnose-a-native-failure) even when execution stops before verification. Project the same fixed codes and counts on rebuild. Keep raw helper messages out of the event and leave missing evidence unknown.
- Compare consecutive saved observations on the ordered diagnostics queue. Reuse the visual detector’s 160 × 96 thumbnail format. A difference of at least 24 in any RGB channel counts as changed. Report the affected percentage and bounds, resetting on each run. This measures the saved views independently of the live detector’s stability checks.
- Generate a local HTML timeline at session end. A manual rebuild can recover readable events after interruption. Embed selected fields from the redacted log as escaped data. Reference only adjacent numbered images. The viewer cannot send desktop input and Tomo never uses it as task history.

## Consequences

The page, screenshots and event log are private, unencrypted files retained until deleted. The report duplicates submitted instructions. Storage and shutdown work grow with the launch. The timeline interpolates no missing screen evidence. Noise and buffering can skew onset estimates, and thumbnail sampling can miss fine changes.

[Mid-drag tests](../../test/hands-free-resume.test.ts), [observation tests](../../test/observation-log.test.ts), [voice tests](../../test/pill-voice.test.ts) and [replay tests](../../test/replay.test.ts) exercise synthetic input, repeated revisions, redaction, image links and interrupted logs. Native desktop delivery and microphone accuracy remain unmeasured.
