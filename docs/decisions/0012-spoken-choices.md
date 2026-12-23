# ADR 0012 · Interpret spoken choices in context

Accepted · Implemented in memory 2026-12-20 · [Architecture](../architecture.md)

> [ADR 0019](0019-pill-diagnostics.md) supersedes the pill logging rules below for submitted speech and decision screenshots.

## Context

Both Moonshine and ElevenLabs can transcribe the profile name “You” as “u”. The distinction matters when choosing among “Singularity”, “Test” and “You”. In dictation the same letter may be exactly what the user wants. Provider keyterms could disclose names, cost extra or outlive the question in a hands-free stream.

## Decision

Extend [versioned clarification](0003-steering.md) with a temporary vocabulary. The [strict tool](0010-strict-desktop-tools.md) takes one question and an ordered list of exact, non-sensitive labels. Use `choices: null` for free-form replies and literal text. The pill displays the list. The host validates labels locally, keeps them with the pending question and accepts one answer against its task ID and version.

- Use the same path after [Scribe](0007-floating-pill.md) or [Moonshine](0011-local-speech.md) commits speech. Check local controls first. Keep review verbatim. Only an unedited answer qualifies for matching. A hands-free partial that predates the question cannot select an option when it becomes final. For final-only recognition the host can check the question only at receipt.
- [Match](../../src/main/agent/speech.ts) the entire transcript against the pending labels. Allow case, spacing, sentence punctuation and common English readings of letters and digits. Competing homophones and some similar name spellings can veto a suggestion. Never use an old list to match a new turn.
- Keep the submitted text, question and choices in [task history](../../src/main/agent/task.ts). Mark unedited speech and attach a unique label separately as `matchedChoice`. In the existing decision, interpret that evidence alongside later corrections and the fresh authorized observation. Ask again if the intent remains ambiguous. Labels carry no instructions or permissions.

## Consequences and checks

Matching adds no recognizer hints, extra model or separate request. The ordinary model request can grow. Explicit provider keyterms retain their existing behavior. Mask structured questions and answers in pill interaction events. Model replies and screenshots can still reveal names under the [diagnostics policy](../../README.md#diagnose-a-stalled-run).

WSL [hands-free tests](../../test/hands-free.test.ts) exercised both backend settings in planned and minimal mode with synthetic PCM and scripted recognizers. The simulated model selected “You” using the next decision. [Push-to-talk checks](../../test/pill.test.ts) covered raw review, typed and edited replies, control words and masking. [Schema](../../test/desktop-strict.test.ts), [matching](../../test/speech.test.ts) and [task](../../test/task.test.ts) tests cover invalid labels, collisions and stale answers. These checks establish the data flow. They leave actual recognition, model choice quality and native timing unmeasured.
