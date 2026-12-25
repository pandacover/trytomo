# ADR 0004 · Retain selected visual references across app switches

Partially implemented · Recorded 2026-12-18 · [Architecture](../architecture.md)

[ADR 0021](0021-corrections-and-edit-evidence.md) implements bounded, automatic pre-edit recall within a task as of 2026-12-25. Explicit model-selected references and working notes remain proposed.

## Context

During the 2026-12-17 captioning attempt, the first screenshot showed a timed transcript. By turn 9 the model request omitted that image. By turn 13 it also omitted the file selection. The [recent image policy](../../src/main/agent/runtime/sessions.ts) drops older screenshots in groups to limit request cost. The trace demonstrates loss of access to those images. It cannot establish why the model stopped.

On 2026-12-18, the [Terra High follow-up](0002-desktop-verification.md#live-macbook-captioning-attempts--2026-12-18) had images 1–7 available on turn 8. Images 2–4 showed the relevant transcript line. Image 8 was byte-identical to image 7 and counted toward the cutoff. The full request on turn 9 included only images 5–8, all showing the editor. An offline replay through the image policy matched all nine requests. Omitting the duplicate in that replay retained images 1–7. This establishes which images were available. Medium had stopped with the relevant line still visible, so losing the image cannot explain both outcomes.

In the next High run, the initial transcript images dropped out on turn 10 after a paste. Tomo entered the next word and revisited the transcript. By the decision to remove the copy on turn 19, images 13–17 included the source and the edited copy in the Inspector. The earlier view of the assembled example had dropped out. Offline reconstruction matched the image IDs for all 21 requests.

## Proposal

Keep recent images for immediate interaction. Let the model mark an existing observation as a reference during a normal action and extract concise working notes, such as caption text and timings. Keep the source and capture time with each note. Retrieve a pinned image only when the model needs visual details such as placement or typography.

Aim for no extra model call just to pin a reference. Sending every historical image repeatedly would increase cost and include unrelated screen contents. Revisiting the source app for every detail would interrupt the work. Selective recall trades those costs for explicit choices about what to keep.

## Boundaries and open questions

- Scope references to the task. A past image can guide styling but cannot authorize input or supply current coordinates.
- Keep this independent of optional diagnostic logging. Test with logging disabled. Avoid copying raw screenshots into durable task events or long-term memory.
- Decide how to bound storage, expire references, handle a pause or restart and remove derived notes when access is revoked. An image can contain much more than the intended reference.

## Evidence needed

Compare the [current runner](../../src/main/computer/run.ts) with notes alone and with notes plus selective recall. Put enough actions between source and destination to evict the source image. Check exact text, timing and style, then change the destination selection to test stale context. Measure model requests, image tokens, app switches and completion time. Test that a different task cannot retrieve the reference.
