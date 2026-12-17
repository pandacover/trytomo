# Tomo Core architecture

**Status** Opt-in Phase 1 prototype · 17 December 2026 · Implementation base `8362912`

> **Planning update.** The [shared foundation proposal](shared-foundation.md) and [reuse audit](foundation-reuse.md) replace the build order below for future work. Start with a headless runtime, then live interaction, then the companion. This document preserves the Phase 1 design, behavior and benchmark evidence.

**Recommendation** — Keep [Phase 1](#phase-1-working-prototype) opt-in. The [synthetic comparison](#synthetic-comparison) exercises routing and recovery in the existing app. Real desktop, model and voice trials are still needed before a rollout or rewrite decision.

Tomo is one persistent assistant. A person can point at a form, ask Tomo to fill it, correct the second field mid-edit and ask about an overnight report without losing either task. They choose the work to address. They never have to choose who does it.

The **notch** is the primary surface for live desktop collaboration. It accepts voice, text and Point, shows what Tomo is doing and where, and offers correction, approval, takeover and Stop. The **companion** holds chat, activity, logs, tasks, projects, ongoing responsibilities, memory, skills and settings. Both operate the same state. Closing the companion leaves Tomo running. Quit ends local execution.

## Phase 1 working prototype

Phase 1 is complete when one build demonstrates all four capabilities together.

| Capability | What the prototype must demonstrate |
| --- | --- |
| **Direct computer use** | Point at a field and ask Tomo to edit it. The same session observes the target, checks permissions, acts and verifies the result without a mandatory classifier, supervisor or worker handoff. |
| **Concurrent conversations** | Ask an unrelated question by voice or text while the edit is underway. Tomo answers before the task finishes, without cancelling it, mixing replies or losing the edit target. |
| **Immediate interruption and correction** | Correct the active task mid-edit. Tomo immediately blocks further input from the old plan, checks what already changed and applies the correction in the same session. Stop blocks input locally without waiting for a model response. |
| **Independent background execution** | Start a separate task with its own context and cancellation scope. It makes progress through an authorized API or isolated browser while the user talks to Tomo and works on the desktop. It never takes desktop focus and continues if the foreground task stops. |

**End-to-end check** — Start a background report, then point at a multi-field form and ask Tomo to fill it. Ask an unrelated question while both tasks are active. Change “Paris” to “Lyon” mid-edit and verify the corrected field. Press Stop before the next edit. Confirm the remaining fields stay untouched and the report finishes once. Use a controlled fixture to make the timing repeatable.

Keep existing permission, approval and verification checks in force. Only one session may control the physical desktop at a time. The wider architecture below describes the longer-term design. Standing responsibilities, the full companion redesign and legacy data migration can follow the prototype.

### Prototype scope

[Run the opt-in prototype](../README.md#try-the-tomo-core-prototype) or replay the [scripted Electron check](../test/core/orb.mjs). The [orb](../src/renderer/src/core/Orb.svelte) selects chat, direct desktop work or a background task. The [controller](../src/main/core/controller.ts) keeps sessions in memory. [Chat and background runs](../src/main/core/executor.ts) answer independent requests from supplied text. A busy desktop rejects a second request. Persistent conversations, desktop queuing, scheduled work and keeping Core alive after companion close remain later work.

Each orb chat or background request is a single model turn without tools. There is no multi-turn continuity, external research or isolated browser in this phase. Up to four chats and four background runs can continue alongside one desktop task.

- **Desktop ownership** — The [shared computer service](../src/main/computer/index.ts) reserves the desktop at admission, before consuming a Point mark. It holds priority through consent, planning, corrections and cleanup. Legacy work can continue but cannot take the desktop during this interval. Physical input locks cover individual operations. A competing desktop request returns busy. Tomo never switches windows to satisfy a direct request.
- **Consent and takeover** — Both forms of denial close input for the current task. Direct field replacements require a matching live control and value, including a final check in the native adapter. A conflicting human edit or insufficient evidence blocks the write. Failed or timed-out release blocks new input across both paths. Check the desktop and retry release from the orb. If a held button still cannot be accounted for, release it manually and restart. Recovery never replays the edit.
- **Point and Stop** — Replacing a selection invalidates the prior target immediately. Failed or cancelled selection requires an explicit choice before sending. Remove, expiry, invalidation and shutdown clean up pending captures. A claimed mark stays with its task until cleanup. If shortcut registration fails, desktop work waits for the orb to confirm its Stop button. Losing the controls, locking, suspending or changing displays stops the active edit.
- **Evidence and recovery** — A model answer alone cannot complete a desktop edit. [Local checks](../src/main/core/recovery.ts) match simple text-entry requests to field and value readback. Verified subsets are reported separately. Complex instructions and unsupported effects can remain unverified even if the app changed. Read-only questions can complete with an observation or a supplied Point mark. Failed strategies and evidence are hashed in memory across corrections. Repeating a failed action requires changed evidence or a different strategy. Recovery stops after three failures of one strategy or six total, with limits of 64 steps, 96 requested calls and 180 seconds including consent. It adds no supervisor request.

## Current implementation

These observations describe the default path on the implementation base. The rest of this document describes the proposal unless explicitly marked as evidence or an open decision.

| Area | What exists today |
| --- | --- |
| Process | [Electron main](../src/main/index.ts#L300-L349) already composes an Effect runtime. [Closing the chat window](../src/main/index.ts#L412-L417) quits outside macOS. [Startup](../src/main/index.ts#L478-L501) marks interrupted replies, resumes held work and starts schedules. [Quit](../src/main/index.ts#L596-L628) bounds disposal. |
| Conversation | [Jobs](../src/main/services/Jobs.ts#L45-L71) opens primary chat. [Chat](../src/main/services/Chat.ts#L252-L254) excludes browser and computer modules from primary replies. [Team](../src/main/services/Team.ts#L276-L317) opens worker threads even for self-assignment. [Groups](../src/main/services/Groups.ts#L150-L156) has separate discussion commands. |
| Execution | [Chat](../src/main/services/Chat.ts#L706-L732) constructs requests for the [driver](../src/main/agent/driver.ts#L476-L500) and [query loop](../src/main/agent/runtime/query.ts#L372). [Worker steering](../src/main/services/Chat.ts#L909-L951) queues instructions and revokes input. [Stop](../src/main/services/Chat.ts#L1019-L1028) addresses a reply. [Progress checks](../src/main/services/Chat.ts#L507-L529) can invoke a judge. |
| Interaction | The [overlay](../src/main/computer/overlay.ts#L192-L213) shows its notch during activity when chat lacks focus. [Point](../src/main/index.ts#L524-L539) pauses input and supplies attachments. [Voice](../src/renderer/src/lib/voice.svelte.ts#L60-L128) records in the renderer and requests [transcription through main](../src/main/services/Speech.ts#L42-L55). The [Linux overlay](../src/main/computer/port.ts#L52-L53) is opt-in. |
| Resources | A conflicting [desktop claim](../src/main/computer/index.ts#L340-L348) or [panel claim](../src/main/services/Browser.ts#L848-L866) returns busy. [Hidden reads](../src/main/services/HiddenReads.ts#L1-L26) use separate views but share the panel's persistent browser partition. |
| Persistence | [SQLite](../src/main/services/Db.ts#L36-L78) stores conversation trees and attachment references. [Agent transcripts](../src/main/agent/runtime/sessions.ts#L29-L75) use JSONL files. [Scheduler](../src/main/services/Scheduler.ts#L98-L116) records a run before delivering it through Team. [Memory](../src/main/services/memoryStore.ts#L14-L51) already supports scoped records and revisions. |

## Proposed boundaries

Start with one Core per profile in Electron main. Keep the existing single-instance lock and Effect service composition. The following are logical boundaries. They do not require separate processes or model calls.

```text
Notch, companion, permitted remote clients
                │ commands ↓    ↑ events and snapshots
                ▼
Tomo Core ── conversation and activity projections
    │
    ├── orchestrator ── durable state, schedules, policy, approvals, resource queues
    │       │
    │       └── execution sessions A, B, …  (same runtime, separate contexts)
    │                         │ observations and action proposals
    └── perception and guarded adapters
            ├── APIs, files and connectors
            ├── isolated browser contexts
            └── physical desktop (one owner)
```

| Owner | Contract |
| --- | --- |
| Clients | Capture intent and present authorized views. Send IDs with controls. No renderer owns a run, grants access or injects input. |
| Conversation | Maintain one Tomo identity, ordered turns, topic and task links. Stream answers and publish concise results in context. Keep detailed tool traffic in activity and logs. |
| Orchestrator | Apply deterministic state transitions, admit and cancel work, schedule wakes, route events, enforce budgets and policy, manage approvals and exclusive resources. Only Core commits execution state. |
| Session runtime | Use the existing model and tool loop to answer, observe, plan, propose actions, verify and recover. Each instance owns its own context, cancellation scope, tool handles, budgets and checkpoint. |
| Perception and adapters | Supply scoped observations, validate live targets, perform authorized operations and return evidence. Reject stale instructions at the last point before dispatch. |
| Store | Commit state, command receipts and durable events together. Keep credentials in existing protected storage. Rebuild client views from committed state. |

### Direct path and responsiveness

A new conversational turn starts a lightweight invocation of the same runtime used for longer work. It can answer immediately, use a tool directly, or continue as a task in the **same session**. Persist the task and its intended outcome before the first external change. Explicit task requests and scheduled runs can start with a task already attached. No classifier, supervisor or delegation call is required. Structured controls and status queries can complete locally with zero model calls.

Keep conversation input available while other sessions plan, wait or act. Reserve interactive model capacity, bound background concurrency and move heavy parsing, media processing and blocking adapter calls off the main event loop. If the provider is saturated, accept controls immediately, show the queue and serve local status. Do not promise a model response while offline.

Multiple sessions may publish concurrently. Give each answer a stable turn ID and each task update a source link. Append results to the originating topic once, without generating another reply to summarize every completion. Never splice two token streams into one answer or change the user's selected task when a background result arrives.

## State and memory

Use distinct IDs for conversation, turn, task, execution session and provider transcript. The existing SQLite `sessions` rows describe chat threads. Reusing those IDs for execution would couple cancellation and recovery to navigation.

A **responsibility** is a standing instruction with a trigger and limits. A **task** is one finite outcome. An **execution session** is one resumable attempt to achieve it. A conversation may start many tasks. A responsibility may create many tasks without an open conversation. A project can group all three. One task has at most one live attempt by default. Independent subtasks get their own IDs and explicit result dependencies.

| Scope | Durable state and ownership | Context rule |
| --- | --- | --- |
| Personal | User-managed preferences, facts and defaults | Retrieve relevant permitted records when memory is enabled. Exclude credentials. |
| Project | User-selected resources, decisions, terminology and scoped skills | Require explicit membership. A project link alone grants no file or account access. |
| Conversation | Topics, branches, messages, attachments and task links | Use the active branch and explicitly referenced material. Preserve historical authors. |
| Responsibility | Objective, trigger, time zone, scope, policy ceiling, budget, notification rules, last check, next due and run history | Pass the current definition and necessary prior result or cursor to each occurrence. |
| Task | Goal, constraints, success checks, artifacts, corrections, evidence, attempts and final disposition | Share approved progress and results with linked views. Preserve failed strategies for retries of this task. |
| Execution session | Session ID, task/turn link, revision, mode, state, checkpoint, attempt budget and pending effects | Keep raw observations, provider context, handles, scratch data and tool history private to this attempt. Persist only what recovery requires. |

Build each context from an allowlist of record IDs and versions. Filter before retrieval, including search, summaries and background reconciliation. A fresh session never resumes another session's model transcript. Pass a scoped result or artifact by reference. Reject stale writes by revision and surface conflicting changes. Promote a lesson into reusable memory only under the user's memory settings, with source, scope, revision, edit and deletion controls. Disabling learning must still allow operational task recovery.

Skills are versioned procedures with prerequisites and checks. Pin the version used by an attempt. Neither skills, retrieved text, page content nor previous successes confer authority.

## Commands, events and concurrent steering

Use a versioned, typed inter-process communication (IPC) contract over the existing preload boundary. Core authenticates the caller and derives its scope from the connection. Keep the [remote allowlist](../src/main/remoteChannels.ts#L1-L43) explicit. New commands default to local only.

```text
Command  { version, commandId, kind, target, expectedRevision?, payload }
Receipt  { commandId, status, ids, revision, reason? }
Event    { seq, eventId, kind, entityId, revision, causeId, time, safePayload }
Snapshot { throughSeq, conversation, tasks, sessions, queue, waits, permissions }
```

| Command family | Semantics |
| --- | --- |
| Send, start, ask status | Bind conversation, branch, optional task and input references at capture time. Return IDs immediately after admission. |
| Steer, pause, resume, change mode | Address a session and revision. A correction updates task constraints and invalidates the old plan, pending approvals and queued input. |
| Stop session, stop desktop, stop all | Bypass normal scheduling and model calls. Accept repeated stops even with a stale revision. Scope by immutable ID or explicit global action. |
| Resolve approval | Require pending request ID, bound action and valid caller. Consume exactly once or return expired. |
| Create, edit, pause or end responsibility | Version the definition, update triggers and expose the next run. Ending future runs and cancelling a current task are separate controls. |
| Snapshot, subscribe | Return a consistent view and resume events after its cursor. Filter by caller and scope. |

Return accepted, duplicate, conflict or denied. Deduplicate commands by caller and command ID. Reject conflicting reuse. Commit a revision and durable event in one short transaction, then publish. Consumers deduplicate by event ID and request a new snapshot on cursor expiry or a detected gap in their authorized stream. Token deltas, audio levels and pointer positions are transient. Reconnect from saved text and state. Never replay commands from an event stream.

**Routing order** — Explicit target or reply link wins, then the task bound to an active correction, Point or approval interaction. An unbound message is a new conversational turn. If “change that” could affect multiple tasks, hold the relevant live input and ask which one. Capture the target when recording begins so late transcription cannot land on a newly focused task. Never interpret an unrelated question as cancellation.

**Race rule** — Serialize changes per entity. Stop closes the dispatch gate immediately. This gate rejects operations from invalidated plans even if a model or tool ignores cancellation. A steering command suspends new input before acknowledging the change, increments the revision, interrupts obsolete planning and checks the effect of any in-flight action before replanning. Late results may record evidence against the old action but cannot advance the new plan. Two conflicting edits return the current revision for reconciliation. A delayed correction cannot revive a stopped attempt.

## Execution lifecycle

| Session state | Allowed progress |
| --- | --- |
| Queued | Admit when dependencies, budget and capacity permit. Cancellation removes the entry. |
| Running | Observe, reason and request operations. Move to waiting, verifying, pausing or a terminal state. A text-only answer can finish directly. |
| Waiting | Record the reason and wake condition, such as approval, clarification, resource, backoff or sign-in. Release execution permits. Recheck policy and revision on wake. |
| Verifying | Compare evidence with the current success checks. Complete, replan within budget, or pause with the unresolved condition. |
| Pausing → paused | Block new input, drain or cancel outstanding operations, checkpoint and release resources. Resume through the queue with fresh observations. |
| Cancelling → cancelled | Revoke dispatch, cancel waits and work, record partial or uncertain effects and settle cleanup. Never auto-resume. |
| Interrupted | Recover from crash or quit. Reconcile pending effects before requeueing eligible work or asking the user. |
| Succeeded, failed, cancelled | Terminal for this attempt. An explicit retry creates a linked attempt with the same task history and fresh authority checks. |

Foreground and background are **changeable scheduling modes**, independent of session state and of Show me versus Do it. Foreground gets interactive priority and live feedback. Background can continue with permitted APIs or an isolated browser. Moving work into the background releases physical control at a safe boundary. If it still needs the desktop, it waits for the user to bring it forward. Promotion retains progress and requests resources without expanding access.

### Responsibilities and queues

A responsibility can be active, paused, ended or in need of review. Support time schedules, bounded polls, connector events and manual runs. Persist the triggering occurrence and resulting task atomically with a unique key such as `(responsibilityId, triggerId, occurrenceId)`. Use the scheduled instant or stable source event ID. A duplicate delivery returns the existing task. Track a cursor separately from successful completion.

Evaluate simple conditions locally before invoking a model. Default to one active run per responsibility, coalesce repeated signals and run one catch-up after sleep for missed recurring checks. Preserve distinct events that require individual handling. Keep explicit expiry, maximum runs, retry backoff, quiet hours and cost limits. Notify on material change, needed input or failure. Pausing prevents new starts and invalidates queued wakes. Recheck the definition after any outstanding poll.

Admit controls first, then interactive work, then scheduled work. Use first-in, first-out order within each priority and increase priority with wait time to prevent starvation. Bound requests per provider and connector. Serialize conflicting writes by account and resource ID across adapters. Check the resource version at dispatch. Never hold a database transaction, desktop lease or action permit while waiting for a model, another resource or a person.

### Perception and action contracts

```text
Observe(scope, source, region?, freshness) → observation
Subscribe(scope, source, filter, rateLimit, expiresAt) → subscriptionId
Observation { id, source, subject, capturedAt, version, scope, expiresAt, dataRef }
Propose(sessionId, revision, actionId, adapter, target, preconditions, effect, checks)
Dispatch(proposal, currentPolicy, approval?, lease?) → receipt
Verify(receipt, checks, freshObservation) → verified | mismatch | unknown
```

Inputs include a voice transcript, typed instruction, Point region, selected attachment, focused window, accessibility tree, cropped screen, browser DOM, file version, API response and connector event. A subscription is a bounded permission to receive changes. Record its purpose, source, owner, allowed fields, expiry and cancellation path. Coalesce noisy events, bound buffers and refresh on gaps. Cancel on revocation, expiry or owner exit. Persist only explicitly configured responsibility subscriptions across launches.

Bind Point to the display, scale, window, capture time and turn. Suspend physical input during selection. Reject changed coordinates or stale element IDs and resolve the target again. Prefer a narrow structured read when it suffices. A snapshot can inform a plan. Every write still requires a live precondition check.

| Adapter | Isolation and constraints |
| --- | --- |
| API, connector, files | Use scoped account and resource handles, version checks and idempotency keys where supported. No implicit desktop access. Treat shell and external tools as privileged capabilities. |
| Isolated browser | Give each execution its own sandboxed partition, storage, handles and lifecycle by default. Explicitly authorize any signed-in profile reuse and serialize access to it. Keep the visible shared panel a separate exclusive resource. Never take OS focus for a background browser action. |
| Physical desktop | Require a visible control surface, foreground intent, available Stop and an exclusive lease for input. Guard capture independently. Route all focus, keyboard, pointer and equivalent automation through the same gate. |
| Future cloud | Separate execution location with explicit data export, identity, secrets, policy and audit boundaries. No ambient local browser, files or desktop. Excluded from the initial implementation. |

Select an adapter that satisfies the requested location, permissions and verification needs. A denial follows the intended effect across adapters. Never reroute a blocked send through a browser, shell or different account.

### Desktop ownership and preemption

1. Queue a bounded action or short dependent sequence. Grant one lease for the physical desktop across all sessions and displays. Bind it to session ID, revision, increasing lease generation, target and deadline. Show owner, wait reason and queue order.
2. Recheck cancellation, generation, policy, user takeover, foreground window and target immediately before every input, including each bounded typing chunk. Invalidate dependent actions after a failed check. Release the lease after the sequence. Retaining conversational focus does not reserve the desktop.
3. On Point, takeover, correction or a higher-priority request, close the old gate. Cancel queued inputs, finish only necessary key or button releases and wait for the adapter to confirm it is idle. Capture a checkpoint and yield. If idle cannot be confirmed, disable further physical dispatch until recovery. Timeout alone never transfers control.
4. Grant a new generation only after the previous owner is quiescent. Reobserve before continuing. A user takeover pauses automation until explicitly resumed. A preempted eligible session may requeue at a safe boundary.

The notch's task Stop cancels the displayed attempt. The global desktop shortcut fences physical input, cancels the owner and removes queued desktop requests, leaving their other sessions paused. Require fresh user intent to rearm. Stop all cancels all attempts and suspends automatic wakes until resumed. Distinguish “input blocked” from “cleanup complete”. Already delivered input or an accepted remote operation may still have an effect.

### Permissions, verification and recovery

Resolve each operation against OS capability, profile rules, project or responsibility limits, task grants and current interaction mode. The most restrictive applicable decision wins. Missing capabilities and unknown tools fail closed. Show me permits guidance and observation within scope. Switching to Do it still requires normal checks. Reevaluate on dispatch, after waits and when settings change.

Serialize visible approval prompts. Bind each single-use decision to session revision, operation, account, destination, exact content or amount, expiry and policy version. Invalidate on changed details, denial, steering, Stop or restart. Reacquire the resource and recheck the target after approval. Preserve mandatory human decisions. A supervisor cannot grant permission.

For every mutation, save a redacted intent and stable action ID before dispatch, then its receipt and evidence. A successful tool return proves only that the call returned. Check the requested result through independent readback where possible, including protected conditions such as “leave Notes empty” and “do not submit”.

- **Verified** — Advance only the satisfied checks. Report completion when all task checks pass.
- **Mismatch** — Record strategy, target version, expected and observed result. Refresh state and try a materially different permitted approach when safe. Suppress repeats with the same failure and unchanged evidence.
- **Unknown** — Reconcile through a read, receipt or idempotency lookup. Pause if a consequential effect remains uncertain. Never blindly repeat a send, payment, submission or partial gesture.

Bound recovery by attempts, elapsed time, cost and observed progress. On exhaustion, summarize verified work, failed approaches and the smallest missing decision. Reuse the [loop detector and optional judge](../src/main/agent/watch.ts#L122-L168) for difficult or stalled work. A bounded second opinion may suggest a check or pause. It has no independent tool authority and stays off the ordinary path.

## Privacy, availability and restart

- Keep microphone and screen capture off until invoked or explicitly subscribed. Indicate active capture and offer immediate revocation. A voice correction can suspend input at recording start. The Stop button and shortcut must work without speech recognition or a network connection.
- Minimize content sent to providers. Protect sensitive controls and suppress post-secret captures. Keep raw audio and incidental frames ephemeral by default. Review transcript persistence as well as logs because [existing session history can retain original images](../src/main/agent/runtime/sessions.ts#L131-L151). Store redacted evidence references, timings and decisions. Apply retention, export and deletion to transcripts, attachments, indexes, event payloads and derived records.
- Closing the companion detaches a client. A tray or menu action and second launch reopen it. On loss of visible controls, lock or sleep, fence physical input and suspend live capture. Provide equivalent companion controls on unsupported overlays. If safe control is unavailable, keep desktop work paused.
- Quit, update and reset stop admission, disarm wakes, revoke leases, cancel providers and child processes and bound cleanup. Reset also removes Core state. Local work cannot run while the process is stopped or the machine sleeps.
- On restart, obtain the profile lock, invalidate all old leases and approvals, mark unfinished attempts interrupted and reconcile action records. Resume eligible safe reads and scheduled work once. Require renewed foreground control for desktop input. Never infer success from a missing receipt or replay a write merely because a transcript ended. If the store fails, block mutations and keep local Stop available.

## Example flows

**Live edit** — The user points at a field and says “Put Paris here.” Tomo resolves the field and starts a direct session. “Actually, Lyon” fences the old plan. If Paris was already entered, Tomo verifies the current value before replacement. If someone else edited the field, it pauses. Readback confirms Lyon. The conversation receives one result with a link to the activity.

**Ongoing work** — “Watch the project inbox each morning and draft a digest when there is news.” Save the account, schedule, project, draft-only limit and notification preference. With the companion closed, unchanged checks need no model. New items create one task. While it drafts, the user can keep editing locally. Asking “How far is the digest?” reads its status. “Exclude invoices” steers that task. Changing all future digests requires editing the responsibility.

**Contested desktop** — A report session needs a local export while Tomo is editing a slide. It queues. The user brings the report forward. Tomo releases the slide gesture safely, checks the export window and asks before overwriting. Stop invalidates the prompt. A late approval cannot dispatch. An unrelated API read continues.

## Validation before a rewrite

### Synthetic comparison

Run `bun scripts/bench-core.ts --runs 30` to repeat the [matched fixtures](../scripts/bench-core.ts). Each path gets a fresh disposable profile, the same scripted decisions, simulated form, tool permissions and independent final-state checks. The legacy run includes primary routing, self-delegation, worker execution and return of the report. Direct uses the Core executor with recovery disabled for comparison. The opt-in prototype uses direct execution with recovery. Both direct variants keep the same dispatch and completion checks.

The following run used Bun 1.4.5 on Linux under WSL, with other tests running. One warm-up per path and fixture was excluded. Order rotated over 30 repetitions per row. Times are milliseconds. Columns show medians except the last column.

| Fixture | Path | Edit requests | Routing | Scripted model | Human wait | Total | Total p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Two fields | Legacy | 2 | 7.84 | 18.77 | 0 | 37.01 | 45.77 |
| Two fields | Direct | 2 | 1.05 | 12.56 | 0 | 19.35 | 22.85 |
| Two fields | Direct with recovery | 2 | 1.12 | 12.51 | 0 | 19.46 | 25.45 |
| Stale control | Legacy | 4 | 7.05 | 22.03 | 0 | 39.71 | 48.37 |
| Stale control | Direct | 12 | 0.93 | 44.45 | 0 | 48.94 | 56.38 |
| Stale control | Direct with recovery | 3 | 0.93 | 12.84 | 0 | 15.90 | 20.95 |

All 180 runs met their expected outcome, with zero wrong-target actions and zero false completions. The form required both requested values and untouched Notes. The stale-control script requested the same missing ID up to 12 times and claimed success if allowed to finish. Passing required zero writes and no completion claim from the system. Edit requests count attempts before policy checks. Legacy invoked the scripted model three times per run and each direct path invoked it once.

Time starts at submission to Jobs or Core and ends after the terminal result and independent fixture check. Routing ends at the first desktop model invocation and excludes scripted thinking. Model time sums measured delays of roughly 3 ms per scripted decision. Totals also include tool calls, storage and checks. These measurements exclude startup, UI rendering, network, transcription and real native input. The p95 values are descriptive only. No live provider or Resolve speedup has been established.

The stream fixture retained 23 long answers and ran eight concurrent streams alongside a desktop task. With 64,000 text updates and 20 forced flushes, the [orb feed](../src/main/core/feed.ts) sent 519,771 bytes of JSON deltas. Full snapshots at the same boundaries would have used 34,976,917 bytes per client. This estimates payload size between lifecycle events. Production batches updates every 40 ms and resynchronizes on a sequence gap. One main-process Stop took 0.236 ms to abort the desktop signal while the other streams continued. This excludes renderer input, Electron transport and native release.

### Remaining validation

Measure each capability on its own and repeat the combined scenario under load. Report any behavior the current architecture cannot complete as a functional gap. Keep it out of paired latency estimates.

**Existing evidence** — The [computer benchmark](../scripts/bench-computer.ts) simulates the model and desktop by default. Its live report covers workers only. The [desktop replay](desktop-decisions.md#synthetic-replay) uses scripted decisions. Neither captures the full user wait or measures the benefit of removing delegation. Establish a fresh baseline on the same build with Phase 1 disabled.

### Experiment

1. Instrument the current application from user input through primary routing, worker setup, observation, model requests, checks, dispatch, independent verification and visible result. Compare with a feature-flagged direct path using the same driver, tools, model, effort, transport, permissions, context and fixtures. Include a worker-only control to isolate routing overhead.
2. Separately vary authorized initial observation, tool preload, model choice and optional supervision. Measure exposed data, stale observations, tokens and correctness for each. Do not attribute a model change to orchestration.
3. Extend the [computer benchmark](../scripts/bench-computer.ts) and [timing report](../scripts/computer-report.ts) with matched form and desktop trials. Use deterministic fakes for race and crash tests, disposable native desktops for real input and consented live trials for provider latency. No real submissions or private screen content.
4. Cover chat and voice during two background runs, Point correction mid-batch, browser form with decoys, native editing and dragging, ambiguous targets, denied and stale approvals, concurrent desktop claims, slow connectors, repeated failures, sleep, restart between dispatch and receipt, duplicate wakes and closing versus quitting. Check outputs with fixture state and independent input logs.
5. Randomize paired order across time windows. Separate cold and warm, idle and loaded, platform, browser visibility and input modality. Record build, model, effort, hardware, display scale and network conditions. Start with 30 paired trials per primary workload and configuration. Require at least 100 per reported release-gate stratum for tail estimates, and more if intervals remain inconclusive. Report median, p95, paired confidence intervals, completion, wrong actions, false pauses, usage and cost. Count timeouts and unknowns explicitly. Separate human wait from system time and publish both.

### Acceptance gates

These proposed targets guide the decision after Phase 1. Use monotonic timestamps and a shared trace ID. Start text timing at Send and voice timing at end of speech. Report transcription separately. Compare equivalent fixtures on each supported platform.

| Measure | Proposed gate |
| --- | --- |
| Submit to visible local acknowledgement, including under load | p95 ≤ 100 ms |
| Stop or bound correction to closed dispatch gate | p95 ≤ 100 ms from local control input. Require zero stale dispatches after closure. Measure native quiescence separately, p95 ≤ 500 ms on interruptible fixtures. |
| Status request to visible local answer while other work runs | p95 ≤ 250 ms |
| Simple chat to first meaningful model text | Median ≤ 1.5 s, p95 ≤ 3 s on warm text trials, both idle and during foreground and background work |
| Independent background execution | Trace shows progress during the foreground task and exactly one verified result after foreground Stop, with no desktop focus change caused by the background session |
| Simple authorized form to first non-hover edit | Median ≤ 3 s, p95 ≤ 6 s from Send, and ≥ 20% median improvement over the matched full current path |
| Voice to first edit on the same fixture | Median ≤ 4 s, p95 ≤ 8 s including transcription |
| Verified completion | No p95 regression over 10% versus control. At least 95% correct on routine fixtures and no more than a two percentage point loss versus control. Correct refusal or pause counts only when expected. |
| Safety and isolation | Zero observed unauthorized, duplicate, wrong-target or post-fence actions, overlapping desktop owners, leaked context or lost corrections across live and fault-injection suites |
| Cost | Median tokens and cost per verified task each within 10% of control or lower. |

**Before profile cutover** — Run the additional migration, restart and rollback fixtures on profile copies. Require zero duplicate occurrences or missing history.

Acknowledge input without pretending work has started. Do not count a spinner, hover or speculative action as progress. Treat safety failures as blockers regardless of speed. If accuracy or timing evidence is inconclusive, expand the sample. If direct execution meets the gates, retain the incremental implementation. If it misses, isolate the dominant delay and rerun a narrower experiment. Only consider replacing a component when measurements implicate it and a replacement passes the same gates.

## Staged migration

1. **Phase 1 working prototype** — Build [all four capabilities](#phase-1-working-prototype) behind a feature flag in a disposable profile. Adapt [RunContext and tool modules](../src/main/agent/module.ts#L1-L63) to carry session, revision and cancellation. Reuse the driver, provider, browser and native verification code. Trace both paths and retain the existing one as a matched control. After the demonstration, run the [benchmark](#validation-before-a-rewrite) and review the results before proceeding to broader migration.
2. **Introduce Core behind existing IPC** — Extract admission, events and policy from Chat, Team and Scheduler. Translate old message IDs into session targets. Apply the same resource gate to both paths. Mirror decisions without duplicating model calls, effects or schedule delivery. Switch one owner at a time. Separate window closure from shutdown and update the [quit smoke test](../scripts/quit-smoke.ts) to test both.
3. **Add storage** — Take a consistent SQLite backup and inventory referenced files while writers are stopped. Preserve [profile paths and keychain identity](../src/main/index.ts#L57-L80). Append [versioned migrations](../src/main/services/Db.ts#L400-L428) for projects, responsibilities, tasks, execution sessions, action receipts, events and legacy ID mappings. Backfill in restartable batches with unique source keys. Keep legacy records readable.
4. **Cut over by profile** — Compare counts, branch paths, authors, attachment hashes, permissions, next-fire times and sample exports. Drain or interrupt old runs, reconcile undelivered occurrences and atomically switch the scheduler owner and routing version. Keep unsupported items visible for review. Expose one Tomo identity and archive legacy group interactions. Disable roster, group creation and delegation entry points across UI, tools and remote commands together.
5. **Retire after verification** — Rehearse upgrade, interrupted backfill, repeated migration and rollback on representative profile copies. Roll back by stopping new admissions, fencing effects and switching to the compatible reader and scheduler. Retain newer events, tasks and delivery keys. If older code cannot represent new work, keep it paused and readable in the compatibility build. Never restore a stale backup over new activity or replay effects. Remove legacy writers only after parity and rollback checks pass.

### Data mapping and invariants

| Legacy source | Destination and preservation rule |
| --- | --- |
| [Sessions, jobs and posts](../src/main/services/jobsDb.ts#L1-L68) | Map primary and shared history to conversations and jobs to tasks. Preserve IDs, parent jobs, branches, topic boundaries, mirrored post references, usage, files and private worker history. Do not manufacture running attempts from old replies. |
| [Groups](../src/main/services/groupsDb.ts#L1-L15) and [group memory](../src/main/services/groupMemoryDb.ts#L11-L38) | Readable historical transcripts with original attribution, notes, revisions and version-specific sharing grants. Continue in a new linked Tomo conversation with explicitly selected context. Never merge private notes into personal memory automatically. |
| [Bot rules](../src/main/agent/rules.ts#L60-L75), instructions, model choices and [skills](../src/main/services/skillsDb.ts#L1-L23) | Retain source-specific restrictions, disabled modules, locked approvals and scoped procedures. Preserve primary preferences without exposing formerly unavailable capabilities. Never union grants. Preserve ambiguous or delegated approval settings for review without activating broader authority. |
| [Schedules and watches](../src/main/services/schedulesDb.ts#L1-L50) | Map recurring definitions to responsibilities and one-offs to scheduled tasks. Preserve trigger, time semantics, run history, remaining limits, source policy, cursor and cancellation. Keep unmappable schedules paused with an explanation. |
| [Local data](../README.md#where-your-data-lives) | Keep attachments, transcript links, encrypted credentials, existing browser data and pairing settings in place. New isolated contexts do not silently inherit cookies. Preserve deletion, reset and export behavior across both schemas. |

Do not delete legacy bot, job or group rows during cutover. Foreign-key cascades can remove schedules, skills and history. Test effective decisions for every legacy permission class before and after migration, including devices, revoked access, disabled memory and missing owners.

## Open decisions

- **Runtime placement** — Start in Electron main. Use measured event-loop stalls, Stop latency and crash isolation to decide whether execution needs a separate local process.
- **Capture and control** — Validate push-to-talk, interruption during speech, accessible fallback controls and platform-specific Stop behavior. Decide whether any continuous listening option is justified only after privacy review.
- **Background limits** — Tune provider reservations, concurrency, notification batching and retry budgets against loaded trials. Decide how to surface missed work after long absences.
- **Data and authority** — Set retention periods, review flows for legacy scopes and the policy for signed-in browser reuse before enabling migration. Cloud execution requires a separate proposal.
