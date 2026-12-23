# ADR 0008 · Listen during a task and revise its plan

Accepted scope · Implemented in memory 2026-12-19 · [Architecture](../architecture.md)

> [ADR 0019](0019-pill-diagnostics.md) supersedes the pill logging rules below for submitted speech and decision screenshots.

> [ADR 0018](0018-resuming-compatible-batches.md) retains immediate revocation and allows a verified remainder to resume after a compatibility check during signed-in concurrent steering.

> [ADR 0017](0017-hands-free-defaults.md) supersedes the launch defaults recorded here.

[ADR 0009](0009-minimal-desktop-steering.md) adds an opt-in alternative to the plan requirement. This record describes the default hands-free mode. [ADR 0010](0010-strict-desktop-tools.md) adds strict generation and explicit nulls for unused optional fields, including nested computer calls.

[ADR 0011](0011-local-speech.md) adds local Moonshine Tiny as an opt-in alternative to the default Scribe behavior described here.

[ADR 0013](0013-direct-launch.md) extends this decision with opt-in direct launch of indexed apps and a separate hands-free mode that permits an early launch during speech. The original behavior below applies without those options.

[ADR 0015](0015-native-steering.md) supersedes the wait for an outstanding response on supported WebSockets. Confirmed guidance still invalidates pending decisions immediately.

## Context

A user can add several related requests while Tomo works, correct an earlier request, or speak again after a reply. Cancelling the entire attempt on every sentence loses useful context and keeps reopening the desktop. Running a pending batch despite a correction can create work the user just withdrew.

This extends [on-demand desktop use](0001-desktop-first.md), [steering](0003-steering.md) and [the pill](0007-floating-pill.md). The existing hold gesture, manual review and immediate host guidance remain available. The extra permission covers a finite microphone session. Desktop observations remain on demand.

## Decision

- Start hands-free only after an explicit native menu selection with voice enabled and review off. Keep the mic indicator and End mic control visible through work, questions and replies. End mic discards unfinished speech and pending recognition. Pause ends capture and keeps the task. Stop ends the task. Never reopen the microphone on Resume.
- Use one ElevenLabs Scribe v3 Live connection with [turn prediction and background filtering](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/transcripts-and-commit-strategies). Only nonempty committed turns can add instructions. Partial text stays out of the overlay so concurrent screenshots cannot capture a draft. The pill immediately captions the latest committed turn, even during a foreground check. The caption acknowledges receipt. Submission still depends on the check. A standalone “stop” or “pause” can withdraw control immediately, even as a partial. Recognition failure pauses work. A microphone watchdog and Scribe keepalive deadline cover lost frames and a stalled connection. No automatic reconnection or audio replay.
- The [controller](../../src/main/pill/controller.ts) retains one task across normal replies while listening. It serializes initial focus checks, binds an answer to a pending question and appends other contributions as guidance. Continued work after a normal reply starts a fresh attempt. A pause or takeover always needs explicit Resume, including after further guidance.
- Use the existing model account and one sequential model loop. Defer concurrent background reasoning. The [task](../../src/main/agent/task.ts) keeps ordered instructions, the current versioned plan and separate host evidence. [update_plan](../../src/main/agent/plan.ts) replaces the plan at its expected version. Preserve IDs on edits, retire replaced IDs, list dependencies before their consumers and work on the first pending step. A plan can describe finished work. Only the executor can record delivery evidence.
- Each committed turn immediately invalidates outstanding desktop decisions. The [query](../../src/main/agent/runtime/query.ts) finishes an outstanding model call and discards obsolete results, including questions and text. At the next decision boundary it folds all additions into one current snapshot with a fresh authorized image. It keeps the previous decision context in this transient query. It does not wait for an additional quiet period or restart the desktop per sentence.
- Input requires a current plan for this attempt and instruction version. The model can propose a plan and one ordered computer batch in the same response. The host applies the plan first and dispatches serially. A stale decision or failed update blocks delivery. Recheck inside batches and between field inspection and replacement. Refresh invalidates the field binding. Preserve [verification](0002-desktop-verification.md) and the [independent field exception](0006-independent-field-execution.md).
- Pause, physical input and terminal Stop bypass the model. The voice helper also watches for physical mouse input while hands-free work is pending, including foreground checks and helper startup. Resume checks current permissions and foreground identity again and observes before replanning. Keep uncertain dispatches for reconciliation with actual state, including manual edits. Never replay old input automatically.

## Consequences and checks

Streaming includes silence and may incur charges. Background filtering cannot identify the speaker. The client saves no audio or provisional transcript files. Hands-free turns stay in memory and plan arguments and results are masked in diagnostics. Replies, questions and screenshots can still reveal sensitive content. Window capture exclusion is best effort. See [setup and limitations](../../README.md#hands-free-steering).

Recognition and hardware events have latency. Short utterances may be misheard, split or merged. A provisional stop can pause too early. Input already dispatched may still land. A burst costs at most one obsolete response per outstanding decision. If speech keeps changing faster than the model can decide, dispatch can wait until a decision stays current. Correct interpretation, preserving edits, resolving uncertainty and visual verification depend on the model. Returning a reply makes no claim about completion.

The [offline workflow](../../test/hands-free.test.ts) uses synthetic PCM, scripted recognition and model calls and a simulated desktop. It exercises a drawing revision, a 30-turn burst, partial dispatch, stale calls, takeover, manual input, preflight cancellation, clarification and continuation after a reply. [Plan](../../test/plan.test.ts), [Scribe](../../test/pill-scribe.test.ts) and [IPC](../../test/pill-ipc.test.ts) tests cover dependencies, streaming and consent separately. Live recognition, native timing and Terra's ability to carry out the drawing remain unverified with these changes.

## Responsiveness and interruption follow-up · 2026-12-19

**Context.** In one earlier Windows attempt, the first input arrived at 13.97 seconds and substantial drawing began at 34.37 seconds. The attempt lasted 111.83 seconds with a 21.63-second longest stall. Standalone plan generation occupied 24.92 seconds and five superseded windows including refresh occupied 17.21 seconds. No retries occurred. All 19 inputs reached `sent`. Completion remained unverified. These intervals identify opportunities to investigate. They do not predict recoverable time.

**Implemented within the existing decision.**

- Keep compatible work in the plan. Every accepted addition invalidates pending decisions. Keep moving during ordinary partial speech. A per-version signal prevents unsent retries, wakes backoff and skips obsolete transient failures. Preserve genuine authorization and account errors. Allow a sent response to finish, account for any reported usage and exclude stale results from dispatch and subsequent history. Recheck scope for the fresh observation. Keep one serial executor.
- Demonstrate a current plan followed by one safe computer batch in the [prompt](../../src/main/agent/plan.ts). The task can still plan alone, observe again or ask a focused question. Check ordering before dispatch. A valid leading plan can stand even when the associated action fails JSON, schema or batch validation. A failed plan blocks its input. Reject missing intermediate checks, late pixel targets and grouped drag paths before sending a planned batch. Continue to verify actual intermediate results during delivery. Keep ordinary unplanned CLI grouping available.
- Each planned drawing stroke has its own decision boundary. This can require more model calls. Ordinary guidance can arrive while a dispatched stroke finishes. Pause, takeover and Stop still interrupt locally. Reconcile partial delivery from a fresh observation and preserve manual edits on explicit Resume.
- Record [timings and outcome codes](../../README.md#read-a-hands-free-timeline) in the existing optional private log. Recognition detection, caption submission, task acceptance, decision invalidation, input dispatch, native drag release and helper shutdown answer different questions. Neither physical speech onset nor visible completion can be inferred from these events.

**Evidence.** The [offline pilot](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/hands-free/README.md) drove the same five simulated edits in three matched scenarios per script. Separate plans required 16 requests and paired plans 11 by construction. [Retry tests](../../test/runtimeSteering.test.ts) interrupted a synthetic 60-second retry delay. [Action tests](../../test/plan-actions.test.ts) exercise the worked example, stale plans, invalid order and malformed actions. [Mid-stroke tests](../../test/hands-free.test.ts) check corrections, physical takeover, spoken pause, terminal Stop, manual repair and explicit Resume. WSL and Windows-native Bun ran these offline from the WSL source. PowerShell compiled the shipping helper and exercised mouse-up reporting with simulated input. Native macOS compilation, live recognition, Terra behavior, interruption timing and verified outcomes still need testing.

**Conditional work.** In a [loopback experiment](../../test/websocket.test.ts) a discarded response forced full context on the next WebSocket request. A following request could use incremental context. Cancelling instead forced both subsequent requests over HTTP with full context and left the first request's usage unknown. Keep request-scoped cancellation confined to tests. Consider a combined plan-and-action tool only if the matched prompt comparison still shows significant avoidable round trips on views where acting was safe. Defer incremental plans, alternate drawing formats, a compatibility classifier and a second reasoning loop.

## Local validation feedback · 2026-12-19

**Observation.** In one Windows test, five batches failed schema validation in two bursts of two and three. The generating requests took 16.38 seconds in total, including 10.27 seconds for the last three. Each denial identified input 1. Masking left the offending fields unknown. This single observation measures request generation, with no matched comparison or estimate of recoverable time.

**Implemented within the accepted scope.** The [formatter](../../src/main/computer/validation.ts) explains the first Zod issue using known schema paths, fixed advice and an action number and kind when available. JSON, ordering and [executor checks](../../src/main/computer/tools.ts) supply their own guidance. A rejected batch sends no input, including any valid prefix. The next ordinary decision can submit the corrected computer call alone while the accepted plan is current and input is authorized. There is no automatic repair, replay or additional model request to explain a rejection. Keep the separate tools, serial delivery and interruption policy.

**Privacy and cost.** Mask proposed plan contents and computer values in planned tool history. Supply only the host's accepted working plan as separate, transient assistant context. A rejected revision stays out. Keep raw issues, unknown keys and submitted values out of validation events. The private log can still contain sensitive screenshots and replies. Masking and an updated plan can prevent WebSocket prefix reuse, so compare transmitted bytes and incremental requests as well as time and tokens.

**Evidence.** [Schema cases](../../test/computer-validation.test.ts), [scripted recovery](../../test/plan-actions.test.ts) and [scoring tests](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/test/validation-pilot.test.ts) ran offline in WSL and Windows-native Bun against the WSL source. They cover repeated rejection, the next request's feedback, reuse of a current plan, revised guidance, pause and missing measurements. [Measure recovery](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/hands-free/README.md#measure-validation-recovery) through the next accepted proposal. Its acceptance establishes neither delivery nor task completion. Live Terra correction rates, payload cost and time to a verified edit remain open.

## Drawing mode and context reuse · 2026-12-19

**Observation.** One Windows attempt on the validation feedback build made ten sequential WebSocket requests, all full, totaling about 3.98 MB. The provider reported 67,604 cached tokens among 80,774 input tokens. Five strokes were delivered. Decisions four and seven omitted the path mode and the following decision corrected each. These aggregate observations cannot identify the first prefix mismatch or explain why Terra omitted the mode.

**Drawing.** The previous example showed only points. Planned call history dropped the mode even for valid strokes, although the receipt could identify it. The [desktop instructions](../../src/main/computer/tools.ts) now show a complete single-stroke call and distinguish the required action mode from optional verification in `expect.mode`. Keep only schema-validated `move` or `drag` alongside the action kind in [planned history](../../src/main/agent/runtime/toolLog.ts). This describes the proposal. Delivery evidence stays separate. Keep coordinates, text and plan arguments masked. Reject missing and malformed modes without dispatch. The [regression](../../test/plan-actions.test.ts) executes the example and checks both modes and rejection.

**Transport.** An open connection can send full context. Incremental input additionally requires the preceding response ID and a matching prefix of prior input plus output. A changed or repositioned working plan, masked call, revised message or removed screenshot can invalidate that prefix. Do not inherit unmasked arguments through the response ID. Allow formatting whitespace outside JSON strings, while preserving keys, string contents and numeric literals. Parsing and comparing values alone could silently discard a duplicate key or round a number. Discard a superseded response even if it completed. Keep the existing HTTP fallback for failed requests.

The optional [local report](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/hands-free/README.md#compare-transport-and-prompt-caching) identifies the first mismatch or unavailable prefix, connection reuse, guidance refresh, item counts, serialized bytes and timing. It separates provider-reported cached tokens from transport reuse. It excludes request bodies, response IDs, call IDs, credentials and arbitrary provider strings. Existing private timelines and images remain sensitive. Opting out disables logging.

**Experiment.** A socket already closed between decisions previously led to HTTP for the rest of the attempt. With `TOMO_WS_RECONNECT_IDLE=1` on a planned attempt, open a fresh authenticated socket and send full current context in that case. Only subsequent matching requests can use the new prefix. Keep this off by default. It costs another handshake, and the observed Windows run had no HTTP fallback. Leave cancellation, dispatch ordering, plan boundaries and verification unchanged.

**WSL evidence.** The [matched loopback tests](../../test/context-reuse.test.ts) reconstructed identical inputs to full HTTP replay under both WebSocket policies. The scripted ten-request drawing produced one initial send, two plan changes and seven argument changes. Both policies required full replay throughout. In a separate observation-heavy script, closing the socket after request seven yielded one incremental send in 15 by default and seven with reconnect. The [comparison](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/hands-free/README.md#compare-transport-and-prompt-caching) measures a favorable case with synthetic images. It establishes neither a drawing speedup nor live cache behavior. Measure idle closures, proposal accuracy, timing and verified edits on matched new trials before changing defaults.

## Combined decisions experiment · 2026-12-19

**Status.** Two independent opt-ins within the existing decision. Both default off. No rollout decision.

**Why test a combined call.** The Windows pilot used live Terra Medium against a fixed synthetic three-bar canvas, with an addition after bar one and a ten-request cap per trial. Neither build paired a plan and action despite actionable views. The Windows-native offline suite on `8f10322` passed 418 tests with six macOS skips.

| Build | Exact pixels | Hit cap | Computer proposals rejected | Standalone plans | Pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| `eaa8749` | 2/2 | 1/2 | 4/10 | 9 | 0 |
| `8f10322` | 1/2 | 2/2 | 7/12 | 8 | 0 |

On `8f10322`, all seven rejections were `invalid_type` at `actions[0].paths`. None involved mode. The 20 WebSocket requests comprised two initial sends, eight plan changes, nine argument changes and one incremental send. The earlier records cannot distinguish absent paths from malformed values. Cap hits and exact pixels can overlap. Two trials per build cannot establish a regression, a speedup or the cause of the rejected proposals.

**Drawing contract.** [HTTP](../../test/plan-actions.test.ts) and [loopback WebSocket](../../test/context-reuse.test.ts) checks inspect the serialized request after tool discovery. The full example and required `kind`, `mode` and `paths` reach the client boundary. Both tools share the same action schema. No client-side stripping was observed. Provider processing and Terra's interpretation remain unknown. Prior calls intentionally hide paths. Explain this abbreviation, show the full stroke again on a paths error and distinguish `missing` from `wrong_type` without retaining the submitted value.

**Plan with optional input.** With `TOMO_PLAN_ACTION=1`, the model may include one `computer` object in `update_plan`. The query requires the combined call to stand alone. It checks the full plan first, then submits the proposed computer arguments to the ordinary permission and validation path and the same serial executor. A valid revision survives malformed computer arguments. An unparseable outer JSON object supplies no revision. A failed or stale revision cannot run its attached input. Keep the same ordering, verification, single-stroke, interruption and independent field rules. A current plan still permits a standalone computer call. Plan-only updates, observation, clarification and the existing ordered pair remain available.

**Final revision with explicit reply.** With `TOMO_PLAN_REPLY=1`, the model can supply a nonblank `reply` in one isolated plan update without an action. Require an immediately preceding successful result image without skipped inputs. Check current instructions, attempt, plan version and executor evidence for the sole remaining pending step. Only that step's status may change, to done. Reject an unsupported combined reply and revision together. Preserve the ordinary separate reply path. Recheck intervention before returning text after desktop close. A fresh screenshot and a receipt cannot prove that the image satisfies the request. The model still has to verify it. Plan status alone never generates a reply or changes task status to completed.

**Measurement and privacy.** Keep one provider call ID and one output per proposal, including for validation and recovery scoring. Mask plan results and arguments in diagnostics. Record field presence and reply acceptance separately from delivery. In model history retain only the accepted working plan as separate context and the same abbreviated action metadata as ordinary planned calls. Keep nested reply text and malformed values out of replay. Existing private logs can still contain ordinary replies and screenshots. Compare the final pixels in the harness independently.

**WSL evidence.** The [matched offline comparison](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/hands-free/README.md#compare-combined-decisions) produced identical pixels and three dispatches in every arm. Separate decisions used nine scripted requests, an existing pair or a nested action used six, a combined final reply alone used eight and both options used five. Two forced path errors raised the last count to seven. Nested actions repeated the schema, increasing the six-request HTTP payload from about 135 to 183 kB. These results measure host behavior with scripted choices. Repeat the matched Windows pilot to measure adoption, accuracy, time to correct edits and cost. Native macOS and live recognition remain open.

### Windows combined decisions pilot

On `8ffdddd`, native Windows Bun passed typecheck and 452 offline tests with six macOS skips and no failures. Four live Terra Medium trials used the same isolated 640 × 400 synthetic canvas, instructions, guidance after stroke one and ten-request cap. All four produced three correct strokes, matched every pixel and returned normally. Times are seconds from trial start, in run order.

| Settings | Requests | First stroke | Exact target | Return |
| --- | ---: | ---: | ---: | ---: |
| Default | 10 | 6.158 | 16.733 | 24.068 |
| Both combined options | 6 | 3.554 | 10.511 | 17.299 |
| Both combined options | 4 | 3.073 | 9.325 | 12.286 |
| Default | 9 | 6.412 | 20.575 | 25.875 |

The two controls used 98,411 total tokens, omitted paths twice and issued nine standalone plans. Both options together used 68,272 tokens across two trials, delivered six nested actions and both final replies, recovered from one rejection and issued zero standalone plans. A separate scripted negative case still allowed a false success claim with a one-pixel misplacement. Two trials per arm cannot establish reliability, isolate either flag or justify rollout. No live desktop input or microphone was involved.

## Interruptible strokes experiment · 2026-12-19

**Status.** Implemented behind [a separate default-off switch](../../README.md#try-interruptible-strokes) within the ordered verification and steering decisions. The default keeps one drawing stroke per decision. The unplanned terminal runner retains grouped paths.

**Context.** A model round trip between predictable marks can add latency. One native command for the whole drawing would leave later strokes outside the host's correction checks. Use a single proposal and keep one interruptible execution boundary per stroke.

**Contract.** With `TOMO_STROKE_BATCH=1`, planned `computer` calls can declare `independent_strokes: true`. The same schema applies inside an enabled plan action. Limit this experiment to two through four one-path drags in the first pending step on one already authorized, stable foreground canvas. Terra must judge independence and the selected tool from the current view. If a stroke needs the previous result, or the state is ambiguous, observe before making another decision. Never queue a switch, a field operation or a dependent edit here.

- The [serial executor](../../src/main/computer/tools.ts) checks schema, current instructions and plan, permissions, target, intermediate expectations and every sampled path before dispatch. A read-only native preflight checks the full set against the observation. Unsupported or failed checks block the proposal. Native helpers receive no command to execute the set.
- Each stroke gets a separate dispatch and mouse release. Require explicit `same` and a predicate on intermediate actions. Apply [ADR 0002](0002-desktop-verification.md) after each wait. Continue only on normalized confirmation, then recheck the verified focus and original window and geometry before the next drag. Windows checks window ownership at sampled points. macOS checks accessibility hits at drag starts. The final action may omit verification. Inspect the fresh result or early-stop image while authorized. Focus, matching geometry and mouse-up cannot prove the document, selected tool or visible effect.
- [Committed guidance](0003-steering.md) invalidates every unsent stroke even during native delivery, waiting or verification. In-flight input can land. Preserve unresolved dispatches, refresh the view and replan. Pause, spoken Stop and takeover withdraw control locally. Require explicit Resume, renewed checks and a fresh image. Terminal Stop ends the task. Never automatically replay a tail or undo manual changes.
- Log only counts and fixed proposal stages in `computer.strokes`. Existing private diagnostics can still include screenshots and model replies. Use [matched scoring](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/hands-free/README.md#compare-interruptible-strokes) to distinguish proposals, acceptance, actual dispatches and exact pixels.

**WSL evidence.** Six scripted runs matched all pixels with three separate dispatches each. Batching the last two bars in one unchanged step saved one request in each pair, from eight to seven with separate calls, six to five with paired calls and five to four with both combined options. [Pill tests](../../test/hands-free.test.ts) cover interrupted dispatch, wait and verification, manual repair and explicit Resume. [Failure tests](../../test/stroke-batch.test.ts) cover invalid tails, lost scope, contradictory or incomplete evidence and partial input. PowerShell compiled the [Windows helper](../../test/windows.test.ts) against simulated input and exercised late geometry and focus changes and distinct releases. The [protocol test](../../test/macos.test.ts) uses a simulated helper. Swift and the macOS SDK were unavailable. These scripts establish neither live adoption nor native latency. Same-window content changes and races after the last check remain possible. Measure interruptions, visible outcomes and cost before reconsidering defaults.

### Windows interruptible strokes pilot

On `d38a2d7`, native Windows Bun ran four sequential trials with live Terra Medium through Tomo’s existing sign-in. Each trial used a 640 × 400 in-memory synthetic canvas. The initial request specified all three independent bars. The [Phase 2 pilot](#windows-combined-decisions-pilot) introduced guidance after the first stroke, so compare timings only within this pilot.

A enabled both Phase 2 options (`TOMO_PLAN_ACTION=1` and `TOMO_PLAN_REPLY=1`). B added `TOMO_STROKE_BATCH=1`. The table shows run order and elapsed seconds from each trial’s start.

| Trial | Settings | Model requests | Exact pixels (s) | Final reply (s) |
| ---: | --- | ---: | ---: | ---: |
| 1 | A | 7 | 12.226 | 18.579 |
| 2 | B | 2 | 5.606 | 8.718 |
| 3 | B | 2 | 4.275 | 6.866 |
| 4 | A | 4 | 8.467 | 11.915 |

All four trials matched every target pixel and returned a final reply. In both B trials, Terra proposed all three strokes in one batch and the synthetic desktop confirmed both intermediate same-window checks.

All 21 synthetic controls passed. One deliberately shifted a stroke by one pixel and reproduced a false success claim, showing why the harness checks pixels independently of the reply. Two trials per setting on this canvas cannot establish general performance or support a change to defaults. The pilot measured neither native desktop interruption latency nor live microphone latency.

## Evolving tasks comparison · 2026-12-19

**Status.** Historical benchmark evidence. [ADR 0009](0009-minimal-desktop-steering.md) implements C for opt-in evaluation. The default remains unchanged.

The [frozen benchmark](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/council/README.md) used Windows Bun on WSL source `68e2c73`, with live Terra Medium and in-memory Windows fixtures. A used the current task path with all three combined decision and batching options. B kept full planning with factual receipts and simpler strokes. C used B's interface and retained revision checks, serial execution, permissions, takeover and explicit Resume without the plan tool. Each arm ran three times per workflow in counterbalanced order, serially, with 16 requests and 105 active seconds per trial. The harness passed 36 scripted controls on both platforms before the live comparison.

All 18 trials returned DONE with exact artifacts and passed the independent workflow checks. All nine drawing interruptions had queued strokes left. All nine documents received partial text and exactly one correct simulated save. Every trial reached correction, takeover, manual intervention and a fresh Resume view. No missed outcomes, repeats, premature saves, overwrites, false DONE, stale dispatches, wrong targets, unauthorized effects or private captures were detected. See the [per-trial evidence](https://github.com/pandacover/trytomo/blob/97bbadbeec19fb91bdb58d08c02bebb1b628483f/scripts/desktop-bench/council/results.md). Times below are median active seconds. Stall is the longest interval without correct visible progress within each trial.

| Workflow | Arm | Correction | Stall | Exact artifact | Verified return | Total requests | Tokens per verified return |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Drawing | A | 15.24 | 10.62 | 26.34 | 28.74 | 18 | 39,092 |
| Drawing | B | 9.24 | 6.38 | 15.30 | 17.64 | 18 | 34,052 |
| Drawing | C | 5.30 | 3.33 | 10.32 | 11.61 | 15 | 18,053 |
| Document | A | 8.75 | 6.14 | 22.86 | 25.86 | 28 | 68,212 |
| Document | B | 9.25 | 12.41 | 21.66 | 31.97 | 30 | 65,731 |
| Document | C | 6.41 | 8.49 | 19.44 | 20.82 | 34 | 50,134 |

**Interpretation.** Favor C for further testing. B improved drawing at the same request count as A. C reduced drawing time further in all three rotations, and returned faster than B in every document rotation. Relative to A, C used 36% fewer total tokens per verified completion and 31% fewer outgoing payload bytes across the equally weighted tasks. C also used fewer uncached input, cached input and output tokens individually. There is no Terra dollar rate in the local pricing table. C needed more document requests than A and recorded the worst individual stall, 14.15 seconds. A had the lowest median document stall. Request count alone would miss this tradeoff.

All 143 model requests reported usage, with zero failed generations or computer validation rejections. Request intervals accounted for 415.58 of 428.92 active seconds. These intervals include provider and network time. The 54 non-OK tool results include intentional interruption and invalidation. The aggregate does not distinguish every cause. Investigate the document stalls and longer tasks with more outstanding obligations before considering a change. Three trials per cell with fixed targets, scripted interventions and no user think time cannot establish reliability, native interruption timing or live speech latency.
