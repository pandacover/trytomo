# ADR 0003 · Share steering across guidance, interruption and clarification

Accepted scope · In-memory host implemented 2026-12-18 · [Architecture](../architecture.md)

[ADR 0008](0008-hands-free-steering.md) adds a separately authorized listening session and incremental planning during desktop work.

## Context

A person can redirect a task while Tomo works. Tomo may also need the person's judgment, for example when importing captions could duplicate existing styled clips. Both interactions need to identify the task, preserve progress and handle actions already sent. Separate pause systems for each interface could disagree about which work is still authorized.

## Decision

Use one [task](../../src/main/agent/task.ts) for the original instruction, ordered revisions, questions and answers, and execution evidence. The [host API](../../README.md#steer-a-desktop-task-from-a-host) starts one attempt at a time. Each change to instructions or task status advances the version. Action receipts belong to their attempt and version.

| Interaction | Effect |
| --- | --- |
| “Make captions smaller.” | Revise the instruction. While running, cancel the old reply and replan in the same attempt. This discards all queued input, including actions that might still apply. |
| “Wait, let me try.” | Cancel locally and end the attempt. Keep the task paused. Further guidance can revise it without running it. |
| “Carry on.” | Start a fresh attempt with the same task ID, latest instructions, new access checks and current observation. |
| “Do you want to replace the existing captions?” | The model calls [ask_user](../../src/main/agent/clarification.ts). End the attempt and wait. Accept one answer for the current task ID and question version. Invalidate it on correction, pause or Stop. Answering records the exchange and leaves the task paused. |

**Current host defaults.** Stop and external cancellation during work are terminal for this handle. Physical takeover yields locally and leaves a distinct, explicitly resumable state. Both retain the snapshot for inspection. Neither authorizes automatic continuation. These defaults keep the API unambiguous while the product policy for preservation and fresh approvals remains open. An ordinary text reply, even a question, yields `returned`. No status claims verified completion.

## Execution and limits

The [driver](../../src/main/agent/driver.ts) can deliver guidance with a tool result. That point is too late for a queued action or an outstanding model response. The runner aborts the current reply and closes the query to wake the driver even if the transport ignores cancellation. The [executor](../../src/main/computer/tools.ts) checks cancellation, permissions and host scope within batches, including between inspection and replacement. Old replies cannot supply actions to a new plan. The [native helper](../../src/main/computer/native.ts) can shut down on cancellation, so release it before opening the next one. A shutdown failure prevents automatic continuation. Opening and closing the helper can still take time.

Before dispatch, record the operation kind as `dispatched`. A missing result means none, some or all of the input could have landed. Preserve fixed verification or readback evidence when available. A confirmed check establishes only its predicates. A matching field readback cannot establish persistence. Keep the [ordered batch rules](0002-desktop-verification.md) and the [independent field exception](0006-independent-field-execution.md).

On resume or live revision, check observation permission and the host's target predicate around a fresh screenshot. Supply it with the history to a fresh model session before any new input. No pending plan, old image, raw input arguments or field token is replayed. User instructions and clarification exchanges may themselves be sensitive. Task state stays in memory, independent of optional private diagnostics. A new model request receives the task context and current image. The history grows with the task.

The host can enforce a fresh observation, a new decision, current access and the existing native checks. Interpreting the image, finding human edits, reconciling uncertain effects and deciding when to ask remain model judgments. A new decision can still repeat an edit. A delayed input, target change after a check or reused native object can defeat the available evidence. A host predicate only establishes what its caller can verify.

## Offline evidence

- In the [draft workflow](../../test/steering.test.ts), the second input delivered nothing, a prefix or the entire entry before interruption. The user changed the first entry and shortened the remaining request. A scripted model used the new image payload to append only missing text in all three cases. It preserved the manual edit and earlier work. A correction during a batch skipped the remaining inputs even though the simulated verifier would have allowed them. A changed target, lost access and outdated answers also exercised the real runner.
- [Cancellation tests](../../test/computer.test.ts) held a model response past interruption, released obsolete input after newer work and tested helper shutdown failure. [Executor tests](../../test/executor-steering.test.ts) changed access during observation, verification and field input.
- [Field replays](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/test/recovery-eval.test.ts) exercised resumed tasks on simulated Windows and macOS providers, including identity checks, fallback, independent local execution, readback recovery and concurrent edits. The [existing offline comparison](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/fields/recovery.md) retained its scores and known races.

No live model, native timing or private desktop was evaluated for this decision. The [optional pill](0007-floating-pill.md) now supplies interactive controls and speech. Persistent storage and recovery across restarts remain deferred. The [earlier recovery proposal](../shared-foundation.md#execution-and-intervention) explores longer-lived work.
