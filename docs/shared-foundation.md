# Tomo’s shared foundation

**Proposed architecture · Based on `25d8598` · Design only**

See the [architecture overview and decision records](architecture.md) for the current direction. The build order below describes the proposed durable Core. The team chose to try visible desktop work first, independently of that build order.

This proposal predates the [current domain language](domain-language.md). Read “the task owns continuity” as applying to commitments Tomo has accepted. The project and thread structures below remain design proposals.

Build one local runtime that can answer a question, keep a promise and show what actually happened after the original window, model call or process is gone. **The task owns continuity.** A model invocation is replaceable. The user can return to the same work through any authorized interface.

This branch contains the [reusable components](../README.md) selected from the original application. The proposed domain types and SQLite store below are new work. Keep the model runtime behind an adapter. The appearance and number of future clients are open decisions.

## The experience that decides the architecture

> “From these notes, draft a brief for Friday’s video. Save it to this project.”

Tomo begins the draft. You ask an unrelated question, then say “Make the brief about the launch, and leave the budget out.” You close the window. Tomorrow, you ask “Where did we leave that brief?”

The answer should identify the **same task**, its latest instructions, the actual saved draft and any unfinished work. If the process died just after the save, Tomo checks the destination before trying again. If you edited the draft yourself, Tomo preserves your version. The unrelated answer stays in its own turn. No model needs to remember yesterday’s conversation for this to work.

Later, “Do this every Friday” creates a standing responsibility. Each Friday gets its own task, linked to that responsibility and project. Editing this week’s brief and changing all future briefs are separate operations.

## One runtime, two paths

Use a **modular monolith**. Start with one local process per profile, one writer to the Core database and independent, cancellable attempts. Use a headless test host first. Any later interface connects as a client. Closing a client detaches it. Quit stops the local runtime. A sleeping or powered-off computer cannot run local work.

```mermaid
flowchart TB
    clients["Headless client first · Other clients later"]
    clients -->|Commands and queries| api["Core API"]
    api -->|Stop or steer immediately| guard["Local action gate"]
    api --> work["Task and conversation state"]
    wake["Due work"] --> work
    work <-->|Short transactions| db[("SQLite")]
    work -->|Scoped context and budget| attempt["Replaceable attempt"]
    attempt <-->|Stream| model["Model adapter"]
    attempt -->|Propose operation| guard
    guard -->|Authorize and record intent| work
    guard -->|Recheck and dispatch| capability["Capability adapter"]
    capability -->|Receipt and readback| work
    work -->|Committed updates| api
    attempt -.->|Provisional text| api
    api -->|Scoped subscription| clients
```

The fast path handles interruption and transient input locally. The durable path records decisions, progress and outcomes. All client output goes through Core’s scoped subscription, including provisional text. A slow client, provider or storage retry must never sit ahead of Stop. Keep synchronous database work short, avoid multi-second lock waits on the control thread and move blocking work off that thread if measurements require it.

### Module boundaries

Proposed home is `src/main/foundation/`, separate from the model driver. These are modules within one program. Introduce each when the first working scenario needs it.

| Module | Owns | Boundary |
| --- | --- | --- |
| `api` | Validated commands, queries, receipts, filtered snapshots and subscriptions | Derive caller and profile from the host connection. No renderer, HTTP or model types in public contracts. |
| `work` | Conversation links, task transitions, revision checks, due work and restart decisions | Sole authority to advance a task. Serialize transitions per task. Never hold a transaction across a tool, model or human wait. |
| `context` | Allowed profile and project facts, linked turns, corrections, progress and artifact versions | Build a bounded input for each attempt. Check access before retrieval. Return references and provenance with selected content. |
| `execution` | Attempt lifetime, deadlines, concurrency, capacity for interactive work, cancellation and retry limits | Invoke a model through a small port. No mandatory classifier, supervisor or worker handoff. |
| `actions` | Registered capabilities, current policy, approvals, resource claims, dispatch gate and evidence checks | Every external operation goes through this boundary. Only trusted adapter code may report observations and receipts. |
| `storage` | New schema, transactions, durable command receipts and change sequence | One database under the profile. Store current state directly. Rebuilding it by replaying a chat or event log is unnecessary. |
| `adapters` | OpenAI driver, host settings and the first fake document destination | Translate contracts at the edge. Only the host chooses implementations, secret sources and network destinations. |

Keep TypeScript, Effect for resource lifetimes and dependency injection, Zod for boundary validation and SQLite for persistence. Domain decisions should be testable as plain functions. Dependencies point inward. The domain must compile without importing Electron, the model SDK or a client. Start with the ports below and add others only when required.

```ts
interface Core {
  command(caller: Caller, input: Command): Promise<Receipt>
  snapshot(caller: Caller): Promise<Snapshot>
  subscribe(caller: Caller, after: Cursor, receive: (update: Update) => void): Unsubscribe
  shutdown(): Promise<void>
}

interface Model {
  run(input: AttemptInput, tools: AuthorizedTools, emit: Emit, signal: AbortSignal): Promise<ModelResult>
}

interface Capability {
  inspect(target: Target, signal: AbortSignal): Promise<Observation>
  apply(action: AuthorizedAction, signal: AbortSignal): Promise<Delivery>
  reconcile(action: RecordedAction, signal: AbortSignal): Promise<Evidence>
}
```

These are proposed signatures. A model gets narrow tool callbacks, never a capability object, writable store or approval method. Read-only tools need only the inspection operation. A write requires a defined result check or an explicit path to human review.

## What survives

Each profile owns its own database at `<profile>/core/core.db`. Keep the first artifacts as small, versioned text records. Add binary storage when needed. No foreign keys into `chat.db` or dependencies on provider transcript files.

| Record | Minimum durable facts | Lifetime |
| --- | --- | --- |
| Profile and project | Local identity, preferences, project membership and permitted references | Survive provider changes. A provider login identifies the account used for an operation. |
| Context fact | Scope, source, version, editable value and deletion state | Begin with explicit user facts only. Personalization can be disabled without losing task recovery. |
| Conversation and turn | Ordered messages, reply target and optional links to work | A question can finish as a turn. A task can outlive a conversation and be referenced from another. |
| Task | Stable ID, project, goal, constraints, success checks, revision, status, verified progress, remaining budget and result references | One finite outcome. Corrections create new revisions of the same task. |
| Attempt | Unique ID, task or turn, revision, status, bounded progress, failure summaries and timing | One execution effort. At most one live attempt per task. A restart creates a fresh attempt. |
| Action and approval | Stable operation ID, attempt and revision, target version, intended change reference, policy version, decision, expiry, delivery and evidence | Retain sufficient information to reconcile an uncertain operation. An approval is single use and expires on restart. |
| Artifact | Stable ID, project, creator task, version, content or authorized reference | The output can be edited or reused independently of the response that announced it. |
| Responsibility and occurrence | Standing goal, scope, enabled flag, definition version, trigger, due time and linked task | One task per occurrence. Start with a controlled due-time test. Recurrence UI, watches and automation policies come later. |
| Command receipt and change | Caller, command ID, validated input fingerprint, result IDs, ordered change cursor | Retries return the committed result. Clients reconnect from a cursor or request a fresh snapshot. |

Use separate IDs for turns, tasks, attempts, logical actions and provider invocations. A retry of an unresolved action keeps the same logical action ID. A different instruction gets a new revision. A model-generated tool call ID is useful for correlation only.

**Keep three decisions independent.** The user’s attention can move to another task. The execution environment can change if an authorized adapter can continue the work. The goal changes only through an explicit correction. Answering a question cannot redirect an editing session. Sending work to the background never grants use of the user’s desktop.

For example, a draft can move from an interactive attempt to an unattended attempt with the same task ID and revision. Checkpoint the draft, release the first resource, confirm the new environment can access the intended project and start a fresh attempt. If the only copy is open in a desktop app that the user has taken over, wait. Keep the user’s selected task and unsent input local to each client.

Keep audio, screenshots, pointer samples, bearer tokens, abort handles and provisional text out of durable events. Persist the final turn, selected user-supplied content and minimum recovery evidence under their scope. Filter linked results again on read. Revocation or deletion prevents future retrieval, including through summaries. If a required input is gone, pause for a replacement. Skills can later contribute versioned instructions within the same context rules. They convey no authority.

### What the live interface will need

Leave room for observations to arrive independently of model calls. An observation identifies its source, scope, target, capture time and version. An attempt can inspect the latest authorized value and reject stale input. Start with document versions. Later, Point, a selected app and speech can use the same targeting rules without storing a video stream in the task log.

Bind user input to the intended task and revision when capture starts. If the task changes before transcription finishes, require review. Losing the local controls closes access to physical input. Unrelated work can continue. A completion updates the originating task quietly. Only an explicit request for attention, such as a pending decision, needs to interrupt the user.

## How work proceeds

### Admission and delivery

1. A trusted host binds a caller. Validate the command version, ID, target, size and expected revision. Authenticate and authorize before looking up receipts. A replay with different input under the same caller and ID is a conflict.
2. A plain question opens a turn. An explicit task or scheduled occurrence creates durable work. A turn may become a task in the current invocation before the first consequential action or any promise to continue later. Bind an ambiguous correction before acting.
3. Commit the receipt, state and ordered change together. Enforce unique keys on caller plus command ID, responsibility plus occurrence, and the active attempt per task. A due occurrence and advancement of its trigger commit together. Scan durable queued work on startup so a crash after commit cannot lose a wake-up.
4. Publish only after commit. Return a snapshot and its cursor from the same read. Replay authorized changes after that cursor, tolerate duplicate delivery, and resnapshot on an expired cursor. Batch transient deltas by attempt and revision. Emit at most one final result per originating task revision.

Start with the following commands. Each carries a schema version and client-generated command ID. Read status directly from the store. Use a fake clock for due work. No UI switch between Chat, Do it and Background is required.

| Command | Required target and behavior |
| --- | --- |
| `send` | Conversation and content, with an optional explicit reply or task reference. Return a turn ID immediately after admission. |
| `startTask` | Goal, constraints, scope and optional originating turn. Return a task ID and revision. |
| `correct` | Task ID, expected revision and new instruction. Return the new revision or a conflict. |
| `stop` | Task ID. Repeating Stop is safe. A receipt acknowledges the request, while a later status confirms release. |
| `resume` | Paused task ID and expected revision. Recheck prerequisites and create a fresh attempt. A stopped task remains terminal. |
| `decideApproval` | Exact pending approval ID and decision from an authorized caller. Reject stale, expired or already consumed decisions. |

### Execution and intervention

A task moves from **queued → running → verifying → completed**. It can wait for input or a resource, pause for review, fail with a reason or stop. Record partial progress independently of status. On interruption, mark the attempt interrupted and reconcile outstanding actions before choosing the next task state.

- Give each attempt an abort signal, deadline, call budget and isolated context. Reserve capacity for interactive requests. Release compute slots during human waits. Persist enough failure history and remaining budget to prevent correction or restart from resetting a retry loop.
- For an authorized Stop, close the local gate immediately, abort the attempt and persist the stop before acknowledging durable success. Stop targets a stable task ID even if the displayed revision is stale. A correction also closes the gate, requires the expected revision, invalidates pending approvals and records the new instructions. Wait for release and inspect outstanding effects before starting the replacement. Stop wins during cleanup.
- A late callback may attach evidence to its original action. It cannot advance a superseded revision. Recheck earlier successes against the new goal. If a stop cannot be persisted, keep dispatch disabled, report the failure and require review on recovery.
- For the first exclusive resource, use a single owner and a short dispatch lock. A competing request gets busy. Preserve ownership through cleanup. If release is uncertain, block further use of that resource while unrelated work continues. Generalize to more resources only when needed.

### An external change is the hard boundary

SQLite and another application cannot commit together. Design for the process dying between any two steps.

| Point of interruption | Recovery rule |
| --- | --- |
| Before authorization | No operation is allowed. Recheck current permissions, target and account. |
| Approved, before dispatch | Bind consent to the exact operation, revision, destination, content version and expiry. Consume consent and commit a pending action before sending. Recheck the live gate and target at dispatch. |
| Pending, no receipt | The change may have happened. Inspect the destination or look up the operation ID. If the result is unknowable, pause. Never replay a write on the strength of a timeout. |
| Receipt, no verified outcome | Check the requested result and protected conditions. A provider response or successful tool return alone cannot complete an edit. |
| Verified, before notification | Commit results and the completion change together. Redeliver the change without performing the action again. |

Use conditional writes when supported, for example “replace draft version 4 only if it is still version 4.” If another person saved version 5, preserve it and ask how to proceed. A denial closes the current authorization path. A new instruction is required to try again. A changed strategy may recover a recoverable failure within budget. It cannot bypass a denial or unresolved delivery.

For creative work, distinguish **draft saved** from **draft accepted by the user**. Verify only what the adapter can establish. When a constraint needs judgment, surface it for review.

## Build order and exit test

| Increment | Deliverable | Required proof |
| --- | --- | --- |
| 1. Persistence | Headless Core, isolated profile, SQLite store, command receipts, linked turns and tasks, one explicit project fact | Reconnect and reopen the same test profile. Duplicate commands produce one task. A second project cannot read the first project’s facts. |
| 2. Execution | Concurrent cancellable attempts, scripted model, OpenAI driver with fake network, one fake versioned document tool | Ask a question during a draft. Correct the draft. Block the old write. Deny approval and reject a false completion claim. |
| 3. Recovery | Action records, evidence, bounded retries, interrupted attempts and due-time admission | Kill the test host after the destination writes but before receipt. Relaunch against the same persistent fixture. Recover one document and one result. Repeat with an unverifiable destination and require a pause. |
| 4. Client independence | Detach and reattach a test client, scoped change replay, shutdown and reset | Eligible work finishes without a client. Two deliveries of one due occurrence create one task. Stop survives restart. Reset clears Core data and leaves unrelated files alone. |

Use a fake destination stored separately from the Core database so killing Core cannot roll back the simulated external effect. Also inject a human edit, locked database, lost receipt, expired approval and late model response. Run these tests without a real account, desktop, microphone or renderer.

**The first milestone ends here.** Validate live interaction next through the same API. Choose the interface when testing that experience. Profile migration, real desktop control, external integrations and continuous capture remain outside the shared foundation.
