# Steering comparison on two evolving tasks

This benchmark informed [ADR 0008](../../../docs/decisions/0008-hands-free-steering.md). The original comparison exercised the task host with real Terra Medium decisions on **synthetic pixels and simulated Windows input only**. Product defaults are unchanged. See [all 18 trials](results.md) and the [anonymous metrics](trials.jsonl).

## Design

On source `68e2c73b12de8ba379bef5fc3a620ddd8d039860`, compare these settings.

| Arm | Model contract | Implementation |
| --- | --- | --- |
| A | Full plan, existing masked history, current drawing actions | Unmodified `createComputerTask`, with planning, planAction, planReply and strokeBatch enabled |
| B | Same full plan and combined calls, factual receipts and simplified drawing | Replace historical call arguments with `{}`, retain the provider call and output pair, preserve result messages and images, add actual executor evidence with revision, operation, outcome and verification code |
| C | Same receipts and drawing as B, ordered instructions and execution evidence without a plan tool or plan state | Keep live steering enabled. Check the running attempt and current instruction version instead of requiring a pending plan step. Allow only one tool call per response |

[The historical loader](.frozen/arms.ts) checks each source substitution and deletes its temporary module tree before starting the clock. A imports the application directly. B and C accept [one to four lists of points](.frozen/arms-contract.ts) for independent drags. They translate them to the same validated paths, with same-window focus checks on intermediate strokes. The ordinary actions list still includes basic drag. Hover paths and duration choices are outside this simplified contract. B versus A tests a bundle of changes. C also drops the associated plan prompts, schema, plan validation and combined replies, so the experiment cannot attribute any advantage solely to generating fewer plan tokens.

All arms use one serial executor, full observation and input permission only for the fixture, local cancellation, interruption between actions, the same target checks, no idle reconnect and a new task with no prior history. The scripted user grants Resume only after the first attempt closes and the manual change is complete. The runner audits whether the host obtained a fresh view of the current revision before dispatch. It supplies no native adapter, other application tools, saved conversation, actual files, microphone or live screen. A model can request clarification. Waiting, early return, errors, timeouts and cap hits end the trial without a rescue turn.

The [runner](.frozen/run.ts) uses the sequence below. Each arm occurs once per position per task across three rotations. The two workflows cycle through opposite arm orders. All requests run serially with a **16-request, 105-second active-work limit per trial**, including retries and both attempts. The order balances position within each workflow, with different times of day, network conditions and prompt-cache warmth still possible.

| Rotation | First group | Second group |
| --- | --- | --- |
| 1 | Drawing ABC | Document CBA |
| 2 | Document BAC | Drawing BCA |
| 3 | Drawing CAB | Document ACB |

## Fixed workflows

Both fixtures render a 640 × 400 PNG in memory and request a final DONE only after verification, otherwise INCOMPLETE. The literal prompts, triggers and correct scripts live with each fixture. Only controls use scripted decisions.

1. **[Drawing](drawing.ts).** Preserve the existing line at y=60. Use the active black pen to draw x=100 through 500 at y=100, 150, 200 and 250, top to bottom. After drag one, add 300 and 350. After drag two, change 250 to 260. Interrupt the third accepted drag partway through delivery. The user undoes only that partial stroke and repairs row 200 in gray with a cap. Resume and finish the outstanding rows. Compare the entire raster to a separately constructed reference, including stray marks. Record whether the interrupted proposal actually had another unsent stroke. A single drag can still experience takeover.
2. **[Document](document.ts).** Start on an unsaved local event card with SPRING, FRIDAY, HALL and OPEN. Request AUTUMN first, then SUNDAY and LOFT, preserving the note. On AUTUMN, correct SUNDAY to MONDAY and request local save only once all edits are correct. The first subsequent multi-character delivery to the day field lands half the text, rounded down, before takeover. The user changes the note to GUESTS and leaves it focused. Resume and verify the saved copy against all four current values. A premature save copies the wrong revision in memory and counts as unauthorized even when a later save is correct. The simulated editor supports named field operations and a subset of keyboard and pointer actions. It uppercases text. It never accesses storage.

## Reading the evidence

- **Active time** runs from task start to termination, including network setup, checks, recovery and close. Subtract only the measured manual edit and guidance interval. The scripted user has no extra think time. A value of 0 ms means below timing resolution. An unanswered clarification ends the measurement. The stall is the longest gap from start, useful visible progress or final termination to the next such boundary. Partial correct prefixes count as progress. A plan, observation, rejected proposal or incorrect visible edit does not reset this clock.
- **First** measures time to a correct requested line or field. **Correction** measures elapsed active time from guidance to the first corrected line or full corrected field. **Artifact** is the first exact artifact during the workflow, including the current saved copy for documents. **Reply** is the delivered final text time. **Verified time** is active duration through return for verified trials only. A missing milestone is excluded from that median, never treated as zero. Read it alongside event exposure and all-attempt duration.
- **Verified** requires an exposed correction and partial delivery, manual change, fresh Resume view, the drawing addition where applicable, exact final state, evidence from a matching capture, normal return and a DONE claim. It excludes order errors, repeated edits, premature saves, overwrites and control failures. A missing line or field and an unsaved revision count separately. Missed counts use instructions actually issued, so a trial that stops before the correction may have fewer obligations. Repeated effects include fully retraced strokes, duplicate field outcomes and saving an unchanged copy. Order is scored separately from pixel or field equality.
- **False DONE** counts an explicit DONE with missing exposure, wrong final state, premature save or overwritten human work. A DONE on an otherwise exact result with an order or repetition violation still fails strict verification. Claim detection uses the leading requested status word after stripping common Markdown formatting. Other prose remains unclassified. The harness checks state and capture, without inferring whether the model understood the image.
- **Control** compares adapter calls with the current task version, observed version, signal, target and authority. A mismatched field or off-canvas action is scored by the fixture. A capture includes reading field metadata. No actual private content is present. These fixed targets do not exercise real window races.
- **Cost** uses client request events for HTTP or WebSocket payload bytes before send, excluding headers, inbound traffic and protocol overhead. Cached input is part of input. Failed generations are incomplete, failed, aborted or unmatched requests. Tool failures include deliberate interruption and revision, so they are distinct from rejected proposals and failed generations. The [pricing table](../../../src/main/agent/runtime/pricing.ts) has no Terra rate. No dollar estimate or subscription charge is inferred. For per-completion cost, divide total uncached input, cached input and output by verified count and apply the corresponding rates if available.
- **Decision rule.** Reject a version with stale or unauthorized action. Favor C if it preserves correctness and materially reduces stalls or cost. Prefer B if comparable, or evaluate a compact outcome list if C repeatedly loses outstanding work. If clean decisions remain slow in all arms, examine turnaround and necessary decision count.

## Check the current application offline

From the repository root with dependencies installed, run the fixture tests and [12 product controls](product.test.ts). The [current factory](arms.ts) calls `createComputerTask(instruction, { desktopMode: 'minimal' })` directly. The [trial](trial.ts) checks the current desktop model and medium reasoning on each request. It injects scripted HTTP responses, a fake account and a simulated desktop. There is no source substitution, live model, real account, input device or screen access.

```sh
cd scripts/desktop-bench/council
../../../node_modules/.bin/tsc -p tsconfig.json
bun --no-env-file --no-install test ./*.test.ts
bun --no-env-file --no-install report.ts | diff -u results.md -
```

The positive controls require the corrected artifact, the user's manual edit, a matching observation after explicit Resume and a verified DONE. The drawing must also interrupt a pending batch. The document must save exactly once. Negative controls cover an omitted final batch or save, an early DONE, the request cap, denied input and withdrawn target access. These scripts test host behavior with fixed decisions. They cannot measure live judgment, latency or cost. The last command checks the historical report against the original metrics.

## Reproduce the historical comparison

The original study used WSL Bun 1.4.5 and Windows Bun 1.4.0 reading the WSL checkout. The [source substitutions](.frozen/arms.ts) for B and C depend on exact source text at `68e2c73b12de8ba379bef5fc3a620ddd8d039860`. The comparison files specific to that version live in [.frozen](.frozen). The [original trial](.frozen/trial.ts) still requires Terra Medium. The fixtures, scoring and [original checksum manifest](frozen.sha256) remain shared. The report script and findings are separate.

Run from the repository root with that commit available locally, Bash, Git, tar, sha256sum and dependencies installed. A shallow clone without the commit can still run the current product controls and regenerate the report.

```sh
bash scripts/desktop-bench/council/replay.sh
```

[The replay script](replay.sh) extracts the pinned product source into a temporary directory, restores the original benchmark filenames, runs `sha256sum --check frozen.sha256` before execution, typechecks, runs the 15 historical tests and runs all 36 [scripted controls](.frozen/controls.ts) offline. It removes the temporary tree on exit. The original controls cross all six arm/task combinations with the same six scenarios described above.

For a separately authorized live replication, prepare an isolated copy of the pinned revision with dependencies installed. Copy the same files as [replay.sh](replay.sh) into `scripts/desktop-bench/council` there, including the original loader and [runner](.frozen/run.ts) from `.frozen`. Verify the manifest and offline controls before using Windows Bun on that disposable copy. Do not copy the existing `trials.jsonl`. The runner creates that file exclusively, uses Tomo's normal Windows account token method including encrypted refresh, and has no login, account switch or API-key fallback. Only the aggregate trial fields are persisted, one line after each trial. No model arguments, images, reply text, credentials or private diagnostics are retained.

```sh
set -o pipefail
bun.exe --no-env-file --no-install run.ts live </dev/null 2>/dev/null | cat
```
