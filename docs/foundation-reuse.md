# What to carry into the shared foundation

**Audit of `feat/tomo-core-phase-1` at `25d8598` · Companion to the [proposed architecture](shared-foundation.md)**

Start fresh on the ownership and lifetime of work. Keep the existing OpenAI execution code intact. That is the largest piece of implementation we can carry over without also adopting bots, chat threads or the prototype’s three run modes.

**Selection rule.** Select a unit only if it serves a concrete [foundation test](shared-foundation.md#build-order-and-exit-test) and its current implementation can stay unchanged. A thin adapter may translate identifiers and data, supply dependencies or forward cancellation. If the adapter must invent a bot, mirror a chat database, reproduce business rules, change how a module owns state or patch its internal control flow, leave that unit out. Keep existing files in place. Exclusion here has no effect on the current app.

## Select now

The table lists the public entry points to use. Their private dependencies stay inside their existing implementations. None of these selections requires editing the selected source.

| Existing code | Where it fits | Work at the boundary |
| --- | --- | --- |
| [`within`, `orAfter`, `notifyAll`](../src/main/bounded.ts) | Execution and subscribers | Bound waits, give optional reads a fallback and isolate listener exceptions. Explicitly cancel underlying work. A timeout is never proof of release. |
| [`Sql`](../src/main/services/sql.ts) | New SQLite store, type only | Use the existing synchronous `all/one/run/transaction` shape inside the adapter. Implement the connection, migrations and transactions afresh. Validate recovery rows strictly. The permissive `parseJson` fallback can hide corruption. |
| [`requestReset` and `completeReset`](../src/main/reset.ts) plus [`writeAtomic`](../src/main/atomic.ts) | Profile lifecycle | Keep the retry marker and atomic write it already uses. After acquiring the profile lock and before opening stores, extend the host’s clear callback to delete only the new owned Core directory in addition to existing cleanup. Test this on a disposable profile. |
| [`makeAgent().reply`](../src/main/agent/driver.ts) and [`query`](../src/main/agent/runtime/query.ts) | OpenAI model adapter | Supply inputs, authentication, cancellation and a bounded query function. Reuse streaming, retries, tool transport, model capabilities and usage reporting as a unit. See the integration contract below. |
| [`ToolModuleFactory`](../src/main/agent/module.ts), [`tool` and `createSdkMcpServer`](../src/main/agent/runtime/mcp.ts) | Local tool bridge for the simulated document | Generate a fresh in-process module for a single attempt from the Core allowlist. Route the permission callback and the actual handler through Core. Keep MCP types inside the adapter. |
| [`fakeApi`, `call`, `text`, `hanging`](../test/fakeResponses.ts) | Integration tests | Inject scripted HTTP responses into the real query loop. Test delays, cancellation, denials, streamed tool calls and exaggerated model claims. Use a separate fake destination for readback. |

The existing [TypeScript and dependency stack](../package.json) fits. Use `node:sqlite`, already in [Db](../src/main/services/Db.ts), for local persistence. Keep Effect, Zod and Bun tests. No new application framework, message broker or database server is needed.

### Host integration only

When connecting Core to the existing desktop host, use the following pieces through narrow host interfaces. Do not load credentials or the production profile in the first headless tests.

- [`AppPaths.layer(root)`](../src/main/services/AppPaths.ts) and [`SettingsStore.layer(cipher)`](../src/main/services/SettingsStore.ts) already supply the profile root, model selection and account settings. Read only the required fields. Resolve `apiKey('openai')` at invocation time inside the adapter. The getter can create a missing config and the key lookup can fall back to environment variables. Inject a fake identity in tests. Never use `AppPaths.dbFile` for new work.
- [`makeChatGpt`](../src/main/services/ChatGpt.ts) and [`ChatGptSession`](../src/main/agent/runtime/chatgpt.ts) implement login, token refresh and invalidation. Share the host’s account instance. Keep the profile and keychain identity. Invalidate cached capabilities and outstanding grants on account change. The host’s [base64 fallback](../src/main/index.ts) offers no encryption. Require protected storage for new persistent secrets.
- Retain the existing [single-instance lock](../src/main/index.ts) in the host. The host must explicitly support detaching the last client, reopening the window and quitting. The current non-macOS close handler quits. The Phase 1 default profile is deleted on exit. Use an explicit, isolated root that survives both launches in restart tests. Do not import the Electron entry point into Core.

### Model adapter contract

1. Construct `makeAgent` per account configuration. Inject a trusted endpoint, model selection, isolated working directory and query function. Supply `maxTurns` through the injected query options. Bound wall time and actual operations separately because a turn may involve retries or several calls.
2. Map the attempt ID to the driver’s `sessionId`, a unique invocation ID to `messageId` and omit `jobId`. Pass `session: { id: randomUUID(), persist: false, resume: null, baseCost: 0 }`. Assemble authorized context from Core records each time. [The query loop](../src/main/agent/runtime/query.ts) can still read a supplied resume file with persistence disabled. Its JSONL action journal is also disabled in this configuration.
3. For a pure answer supply no modules. For the fixture register only the generated module, with no built-ins or external servers. The existing runtime includes [shell and filesystem implementations](../src/main/agent/runtime/builtins.ts). Loading the runtime does not authorize them. Require a permission callback for every exposed capability and reject unregistered names.
4. The tool handler calls Core to authorize, record and perform the operation. Recheck policy, target version and cancellation at the last possible moment. Keep per-operation evidence outside provider hooks. The driver can consume a streamed call description after permission has already begun. Avoid deriving order or authorization from text events.
5. Convert driver events to bounded provisional output and usage. A checkpoint UUID is a provider detail. Core decides completion from its own success checks. Join adapter release independently because [driver cleanup](../src/main/agent/driver.ts) tolerates rejected or slow module cleanup.

## Build new or leave out

| Existing area | Reason to exclude it | Decision for the foundation |
| --- | --- | --- |
| [Prototype controller](../src/main/core/controller.ts), [contracts](../src/main/core/contracts.ts), [shared commands](../src/shared/core.ts) and [admission](../src/main/core/admission.ts) | In-memory runs and receipts, fixed chat/desktop/background kinds, session-targeted correction, Point attachments and bot ownership. | New task and attempt IDs, durable command handling, turn links and independent execution environment. Preserve the duplicate-command, steering and Stop test cases. |
| [Prototype executor](../src/main/core/executor.ts) and [recovery](../src/main/core/recovery.ts) | Resolves a primary bot through the legacy DB and uses Chat authentication, computer permissions and English field-matching rules. | New attempt coordinator and capability-specific evidence. Keep recovery budgets and changed-strategy checks as requirements. |
| [Db](../src/main/services/Db.ts), [jobsDb](../src/main/services/jobsDb.ts), [Attachments](../src/main/services/Attachments.ts) and [history](../src/main/agent/history.ts) | Opening the DB installs the chat schema and legacy stores. Attachment and branch lifetimes follow messages. The connection helper is nested inside `makeDb`. | Independent schema and migrations. Preserve the short transaction and rollback pattern. Keep artifact ownership independent of conversation deletion. |
| [Chat](../src/main/services/Chat.ts), [Jobs](../src/main/services/Jobs.ts), [Team](../src/main/services/Team.ts) and [Groups](../src/main/services/Groups.ts) | Work starts from a primary session, bot identity or delegated thread. Reports arrive as additional turns. Even the small `authWith` helper lives in Chat. | Invoke the driver directly. Link results to turns by ID. Resolve account settings at the provider boundary. |
| [Memory store](../src/main/services/memoryStore.ts), [Reconciler](../src/main/services/Reconciler.ts) and [skills schema](../src/main/services/skillsDb.ts) | Recall includes archives, bot playbooks and job notes. Learning reads completed jobs. Skills refer to bots and sessions. A “project” fact does not provide project access control. | Create explicit project membership, scoped facts, provenance and a bounded context builder. Defer automated learning and skill management. |
| [Scheduler](../src/main/services/Scheduler.ts), [schedule tables](../src/main/services/schedulesDb.ts) and [watches](../src/main/watching.ts) | The scheduler wakes bots via jobs, depends on Chat and Team, and links schedule lifetimes to legacy owners. Network watches add credentials and external reads. | Use a minimal due-time check and atomic occurrence claim against a fake clock. Defer production watches and calendar scheduling. |
| [Agent rules](../src/main/agent/rules.ts), [secret vault](../src/main/agent/secrets.ts) and [MCP service](../src/main/services/McpTools.ts) | Bot modules and rules determine access. A process-global vault and chat-mediated approvals lack task and project boundaries. | New capability allowlist, scoped approvals and action journal. Preserve locked restrictions before enabling any legacy tool. Start with no external capabilities. |
| [Browser](../src/main/services/Browser.ts) and [HiddenReads](../src/main/services/HiddenReads.ts) | Panel ownership follows replies. Unattached views still share the panel’s persistent partition, cookies and permissions. | No browser in the first cut. Require account and storage isolation before background browsing. |
| [Local Core IPC](../src/main/core/local.ts), [orb](../src/main/core/orb.ts), [feed](../src/main/core/feed.ts), [sync log](../src/main/syncLog.ts) and [remote channels](../src/main/remoteChannels.ts) | Window lifecycle, run snapshots, volatile epochs and remote chat commands encode existing clients. | Fresh headless API and durable cursor. No change to existing network exposure. UI, remote pairing, tunnels and media pipelines stay outside the foundation. |
| [`makeTestApp`](../test/kit.ts) | Constructs the old service graph and database. A passing test could conceal a dependency on the old app. | Small new test host with a disposable root, fake clock, scripted provider and separately persisted fake document. |

## Preserve for later, without taking a dependency now

- **Live desktop.** Re-evaluate [`ComputerUse.layer` and `DesktopPriority`](../src/main/computer/index.ts) as a single shared adapter when the orb returns. Preserve [revision guards](../src/main/computer/direct.ts), [native control](../src/main/computer/control.ts), [dispatch checks](../src/main/computer/dispatch.ts) and takeover together. No second desktop owner. The current uncertainty state is in memory, so restart reconciliation still belongs in Core. Reuse the scenarios in [priority](../test/computer/priority.test.ts) and [direct revision](../test/computer/directRevision.test.ts) as safety tests.
- **Voice and perception.** [Transcription](../src/main/stt.ts) accepts recordings. [Point](../src/main/computer/point.ts) owns screen capture. Reassess them with the live interface. Neither is a continuous perception service.
- **Scheduling and learning.** [`parseCron` and `cronNext`](../src/main/scheduler.ts) operate in machine-local time. Evaluate them if that matches the eventual time-zone policy. [`isSensitive` and `grounded`](../src/main/memory.ts) are heuristics for learned facts. They cannot establish consent or scope.
- **Loop detection.** [`makeDetector`](../src/main/agent/stuck.ts) can recognize repeated model behavior inside one invocation. It keeps transient call details and can quote errors. Add it only if measured loops justify it. Preserve redacted cross-attempt failure summaries and hard budgets independently.

## Evidence and limits

I traced literal imports, re-exports, dynamic imports and `require` calls through 195 non-declaration TypeScript files in `src/main`, `src/shared` and `src/preload`, excluding type-only imports. At this revision, the driver and query loop each reach 15 local files including themselves, with overlapping dependencies. Neither requires a legacy service. The prototype executor reaches 117, including Chat, Db and the legacy stores. Reachability includes conditional paths such as the [guarded Electron image decoder](../src/main/computer/visual.ts). These counts show coupling, not bundle size or mandatory runtime loads.

A temporary headless probe invoked the unmodified driver, real query loop, scripted Responses transport and one in-process tool that incremented a counter. No desktop, real credentials, SQLite store or provider transcript was needed.

| Injected condition | Tool invocations | Observed result |
| --- | ---: | --- |
| Explicit allow | 1 | Model answered “Done!” |
| Explicit deny without interrupt | 0 | Model still answered “Done!” |
| Missing module permission callback | 1 | The driver allowed the module’s own tool by default. |
| One-turn cap | 1 | The driver reported a turn-limit error after the tool ran. |

These cases are the reason to separate permission, actual delivery and verified success. The experiment tested existing components only. It did not implement restart recovery.

**318 existing tests passed across 17 files** with a disposable home and credentials and display variables unset. Reproduce the suite from the repository root in Bash.

```bash
(
  set -eu
  scratch=$(mktemp -d)
  trap 'rm -rf "$scratch"' EXIT
  unset OPENAI_API_KEY OPENAI_BASE_URL ELEVENLABS_API_KEY DISPLAY WAYLAND_DISPLAY TOMO_COMPUTER_TRACE
  HOME="$scratch" bun test \
    ./test/{chatgpt,settings,reset,memory,memoryRecords,skills,runtime,runtimeComputer,runtimeFixes,scheduler,coreController,coreExecutor,corePhase1,sync}.test.ts \
    ./test/computer/{priority,directRevision,dispatch}.test.ts
)
```

No real profile import is proposed. Keep legacy history readable in the existing app. Any future migration needs its own mapping, permission parity checks, backups and rollback rehearsal. Never let both runtimes execute the same responsibility or independently control one desktop.
