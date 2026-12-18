# ADR 0003 · Share steering across guidance, interruption and clarification

Planned direction · Recorded 2026-12-18 · [Architecture](../architecture.md)

## Context

A person can redirect a task while Tomo works. Tomo may also need the person's judgment, for example when importing captions could duplicate existing styled clips. Both interactions need to identify the task, preserve progress and handle actions already sent. Separate pause systems for each interface could disagree about which work is still authorized.

## Direction

Build clarification on the same steering infrastructure as live guidance. Defer the interactive feature until that infrastructure and an interface exist. Keep the following meanings distinct.

| Interaction | Intended effect |
| --- | --- |
| “Use a smaller font.” | Revise the active instruction, discard conflicting queued actions and replan from observed progress. |
| “Wait, let me try.” | Yield local input and end the attempt. Keep the task paused. |
| “Carry on.” | Check the latest instructions, permission, target and human edits. Start a fresh attempt on the same task. |
| “Do you want to replace the existing captions?” | Wait for the user's choice when it materially changes the outcome. A clarification does not automatically grant additional permissions. |
| Physical takeover or Stop | Interrupt local dispatch immediately. Whether the task should stay resumable after different interruptions remains a product decision. |

## Consequences and checks

The [driver](../../src/main/agent/driver.ts) can deliver steering with a tool result and interrupt a reply. The [computer runner](../../src/main/computer/run.ts) currently ends on takeover. A hook after a tool result arrives too late to interrupt inputs inside a batch. Keep local interruption independent of model turns.

Before shipping, exercise a correction during a batch, manual edits during a pause and an answer arriving after the task changed. Confirm that stale work cannot overwrite the user's edits or repeat a completed action. See the [candidate recovery protocol](../shared-foundation.md#execution-and-intervention). The storage and interface details remain open.
