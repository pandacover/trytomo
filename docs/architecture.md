# Tomo architecture

**One assistant, one ongoing conversation.** You can ask a question, watch Tomo work, correct it and come back later. Changing the model, switching apps or asking about something else should leave unfinished work intact.

**Today** the terminal runner handles one instruction on a visible Windows or macOS desktop. An [optional pill](../README.md#try-the-optional-floating-pill) accepts typing, push-to-talk and [hands-free steering](../README.md#hands-free-steering) on both platforms. A [programmatic host](../README.md#steer-a-desktop-task-from-a-host) can also steer a task across attempts in memory. The [18 December desktop handoff](handoffs/2026-12-18-desktop.md) records the Resolve attempts, clicking benchmarks and open questions.

## Decision register

An Architecture Decision Record (ADR) explains a choice and its consequences. Accepted decisions set direction. Proposals stay open until agreed. Delivery is tracked separately.

| Record | Status | Delivery |
| --- | --- | --- |
| [0001 · Visible, on-demand desktop use](decisions/0001-desktop-first.md) | Accepted | Terminal runner on both platforms |
| [0002 · Ordered batches and verification](decisions/0002-desktop-verification.md) | Accepted | A MacBook attempt completed one staggered phrase in 39 turns. Continuation past turn 40 has been tested offline. Ordinary queued input requires confirmation. See 0006 for the independent field exception |
| [0003 · Shared steering for guidance and clarification](decisions/0003-steering.md) | Accepted scope | In-memory task, live correction, pause, resume and clarification through the desktop host. Tested offline. Optional client in 0007 |
| [0004 · Visual working memory across apps](decisions/0004-visual-working-memory.md) | Proposed | Recent images only. A duplicate screenshot counted toward the cutoff that removed the transcript in a MacBook run |
| [0005 · Inspect a field before replacing its value](decisions/0005-desktop-fields.md) | Accepted scope | Standalone tools implemented on both platforms. Dispatch rules amended by 0006 |
| [0006 · Verify a named destination independently](decisions/0006-independent-field-execution.md) | Accepted scope | Local field execution, fallback, readback recovery and concurrent edit checks implemented. Synthetic tests on both adapters. Live coverage remains open. |
| [0007 · Floating pill and push-to-talk](decisions/0007-floating-pill.md) | Accepted interaction scope, proposed stack | Electron client with four visual states in a fixed window, Accounts, streaming voice, optional vocabulary hints and transcript review implemented. Rapid phase changes, one-click Resume after takeover and menu controls tested in isolated Linux Electron. Local diagnostics default on during dogfooding. Account setup and voice opt-in tested offline in virtual Linux Electron. Windows Electron tested on an isolated desktop through Accounts recovery, typing and synthetic capture. Native Windows Bun and PowerShell tested offline through release and simulated observation. Live recognition quality and macOS startup pending |
| [0008 · Hands-free steering](decisions/0008-hands-free-steering.md) | Accepted scope | One opt-in Scribe session, sequential Terra decisions and versioned plans. Worked example, obsolete retry suppression, single-stroke drawing, local validation feedback and recovery scoring tested offline in WSL and Windows Bun. Windows Terra pilot on synthetic pixels found no pairs. [Combined action and reply experiments](decisions/0008-hands-free-steering.md#combined-decisions-experiment--2026-12-19), paths feedback and optional idle reconnect tested offline in WSL. Live results for both combined options pending. |

## How the pieces fit

| Part | Intended responsibility | What exists today |
| --- | --- | --- |
| Conversation | Let people move between subjects and interfaces without managing threads or projects. | A [terminal client](../src/main/computer/cli.ts) starts a fresh attempt per instruction. The [pill controller](../src/main/pill/controller.ts) routes text and speech to one active task. The [account service](../src/main/pill/accounts.ts) loads the shared ChatGPT profile and a separate ElevenLabs key, and manages the per-launch voice grant. |
| Work | Track the outcome, instructions, progress and evidence for each task. A standing responsibility can produce many tasks. | The [task](../src/main/agent/task.ts) keeps instructions, questions, an optional [versioned plan](../src/main/agent/plan.ts) and execution evidence across attempts. The [runner](../src/main/computer/run.ts) opens a new desktop and model session on continuation. |
| Context | Bring together permitted history, memories, observations and artifacts. Preserve sources and uncertainty. | Each [model request](../src/main/agent/runtime/query.ts) draws on conversation items and [recent screenshots](../src/main/agent/runtime/sessions.ts). |
| Model and tools | A replaceable model decides how to help. The host determines what it may do. | The [driver](../src/main/agent/driver.ts) accepts [tool modules](../src/main/agent/module.ts). Task runs also expose a clarification tool. |
| Desktop | Deliver input, observe results and yield to the user. | A [shared executor](../src/main/computer/tools.ts) calls native [Windows](../src/main/computer/windows.cs) and [macOS](../src/main/computer/macos.swift) adapters. |
| Intervention | Route corrections, pauses, questions and approvals to the right task. | The host invalidates pending replies and queued inputs locally. Committed hands-free guidance wakes a retry wait. An active response can finish and be discarded. One fresh decision reconciles the additions. Planned drawing returns control between strokes. Pause and takeover end listening and require explicit Resume. A [clarification tool](../src/main/agent/clarification.ts) can yield for a versioned answer. [Windows Task View](decisions/0002-desktop-verification.md#live-windows-recovery--2026-12-18) worked in one run. A [MacBook run](decisions/0002-desktop-verification.md#live-macbook-captioning-attempts--2026-12-18) reported takeover without user input. The CLI still supports only Stop and takeover. |

### One task across these boundaries

Suppose you ask Tomo to finish captions using a timed transcript and the style of your first few clips.

1. **Gather context.** The transcript is a reference. The timeline is the artifact. A remembered image can show the style. A fresh observation establishes what is selected now.
2. **Act and verify.** An attempt can span many model calls and batches. Closing an import dialog leaves the result uncertain. Check the actual clips for timing, coverage and style.
3. **Handle intervention.** “Make the captions smaller” revises the work. “Let me try” yields the desktop. A later “carry on” should start from the actual timeline, including your edits. Reconcile uncertain changes before retrying.

The task API preserves work after takeover for explicit resume. The terminal client exits. Both clients save [local diagnostics](../README.md#diagnose-a-stalled-run) by default during dogfooding. Ordinary submissions link to tasks and attempts. Hands-free omits direct transcript entries and masks plan payloads. Interruptions, model replies and fresh screenshots on continuation can still expose private context. These private files serve troubleshooting. Tomo never reads them back into a task or its working memory.

## Where to pick up

**Hands-free responsiveness.** The [Windows pilot](decisions/0008-hands-free-steering.md#combined-decisions-experiment--2026-12-19) saw zero pairs and eight standalone plans across two Terra Medium trials on `8f10322`. Seven of 12 computer proposals failed on `paths`. The serialized client requests include the example and required fields. Local feedback now distinguishes missing paths from a wrong type. The cause remains open.

Two [opt-in experiments](../README.md#try-combined-decisions) let the query accept a full revision with an optional computer batch or an explicit final reply. They use the same version checks and serial executor. A reply requires fresh result evidence and a current final revision. In the [scripted three-bar comparison](../scripts/desktop-bench/hands-free/README.md#compare-combined-decisions), nesting matched the existing pair at six requests and increased payload size. Combining the final reply saved one scripted request. Measure live adoption and correct visible outcomes before changing defaults.

In one Windows attempt, two proposals omitted the path mode. All ten requests sent full context despite 67,604 cached input tokens. The [drawing and transport follow-up](decisions/0008-hands-free-steering.md#drawing-mode-and-context-reuse--2026-12-19) keeps validated modes in masked history and distinguishes prompt caching, connection reuse and incremental sends. A matched synthetic drawing still required ten full requests. With an injected idle disconnect and repeated observations, opt-in reconnect raised incremental sends from one to seven in 15 requests while preserving identical context. It stays off by default. No live speedup or reduction in omissions has been established.

In an earlier Windows test five schema rejections took 16.38 seconds of proposal generation. The fields were masked. [Local validation feedback](decisions/0008-hands-free-steering.md#local-validation-feedback--2026-12-19) now identifies a safe path and correction when available. Terra receives the accepted working plan separately from masked tool calls. [Recovery scoring](../scripts/desktop-bench/hands-free/README.md#measure-validation-recovery) distinguishes request cost, the next decision and elapsed time to successful validation. Check delivery and visible outcomes independently. Live effects remain unknown.

A prior Windows attempt took 111.83 seconds with an unverified outcome. The first substantial drawing action began at 34.37 seconds. The [offline comparison](../scripts/desktop-bench/hands-free/README.md) exercised the same five simulated edits in 16 scripted requests with separate plans and 11 with paired calls. Prompt effects, native interruption latency, completion and model cost remain open. Compare time to a correct visible edit, including corrections and missed or false stops. Cancelling an in-flight WebSocket request forced full HTTP replay in the separate loopback test. Keep request cancellation experimental. Plan patches and a new path representation remain deferred.

[Optimistic execution](decisions/0006-independent-field-execution.md) now covers one final named field edit. An unknown transition stays unknown. Tomo can independently identify the field, check its expected value, edit it and reconcile delivery within one model call. Ordinary queued inputs still require confirmation. [Earlier attempts at unbound typing](../scripts/desktop-bench/optimistic/README.md) saved decisions but increased wrong-window writes. The [pause and resume evaluation](decisions/0003-steering.md#offline-evidence) preserved manual work after zero, partial and full delivery in a simulated editor. Real model judgment and native interruption timing remain unmeasured.

In the [matched offline comparison](../scripts/desktop-bench/fields/recovery.md), each simulated platform completed eight of the original 25 cases, up from six with separate inspection and direct replacement. Scripted decisions fell from 90 to 75. The same late edit was still overwritten. In 32 additional cases, correct completions rose from four to ten. Keyboard fallback introduced a wrong-recipient race. These selected simulations establish neither live error rates nor a speedup.

The following investigations remain useful on equivalent disposable workflows on Windows and macOS.

1. **Test persistence with a reference.** In the [successful single-phrase MacBook attempt](decisions/0002-desktop-verification.md#live-macbook-captioning-attempts--2026-12-18), Terra High reused three distinct title positions and the user confirmed the timing. Repeat with a second phrase to check whether the spacing and timing generalize. The full transcript remains untested with the new settings.
2. **Test native destination evidence.** Measure real provider coverage, mistaken matches, replacement and concurrent changes through delivery. Include same-app windows and compare point discovery with exact identifiers. Direct writes currently require a window. Investigate whether a windowless overlay can be identified independently of a failed lookup.
3. **Test reference retention.** Repeat a cross-app edit after the source leaves recent images. Measure accuracy and cost.
4. **Evaluate model-directed refresh.** After the [Windows transition investigation](decisions/0002-desktop-verification.md#live-windows-recovery--2026-12-18), measure wrong-target clicks, extra refreshes and completion time. Separately, compare [verification stages](../README.md#diagnose-a-stalled-run) from a fresh recipient-field attempt with the offline regression and investigate macOS modifier release.

**Deferred** work includes a distinct visual cursor, a model picker, background web tools and durable recovery. Production packaging and storage design remain open. Continuous screen observation remains outside V1. A second reasoning loop for background work is deferred.

## Keeping this current

- Use [domain language](domain-language.md) for definitions and the [README](../README.md) for setup, defaults and diagnostics. The [shared foundation proposal](shared-foundation.md) explores storage, scheduling and recovery. Its milestone order is historical.
- For a significant choice, add the next numbered Markdown file under `decisions/` with a title, date, status, context, choice, consequences and a way to check it. Link it above. Record unresolved alternatives as proposals.
- Update the register and affected sections when a decision changes or ships. When replacing a decision, mark the old one **Superseded** and link both ways. Preserve the original rationale.
