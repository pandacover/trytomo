# Tomo project memory

For people and coding agents working on Tomo. This is a handoff for the repository. Tomo itself keeps desktop tasks in memory and does not load these notes.

Read [prior experiments](EXPERIMENTS.md) before recommending another test and [known issues](KNOWN_ISSUES.md) before diagnosing a recurrence. Check [current architecture](docs/architecture.md) for decisions and [the README](README.md) for how to run the product.

## What matters

- The [product direction](docs/domain-language.md) is one ongoing personal conversation. Users can ask, learn, hand over work, correct it and take over without managing projects or threads. Preserve their edits when resuming. Durable recovery across restarts remains open.
- The immediate goal is a working desktop assistant that responds to speech and screen changes while work is underway. Speech in, text replies out. Skydive is a reference for responsiveness. Measure time to the **correct visible effect**, including pauses and corrections. A fast acknowledgement or a successful tool return alone cannot establish that.
- Improve the existing product across apps on Windows and macOS. Prefer simple changes tied to reproduced failures. Test both blocked valid actions and unintended actions. Keep CPU use low enough for the user to keep working.
- The usual development workflow is to edit, test headlessly and push from WSL. The user normally pulls on Windows. Distinguish simulated desktop tests, signed-in model runs on synthetic screens and real native use in reports.

## Where to resume

Updated 2026-12-25 after the [integrated correction checks](EXPERIMENTS.md#integrated-corrections). Start with the question closest to the user's task.

| Topic | Starting point |
| --- | --- |
| Consecutive decisions | The [desktop runner](src/main/computer/run.ts) defaults to Terra Medium. [Hands-free defaults](docs/decisions/0017-hands-free-defaults.md) include minimal steering, concurrent replacement, observation during inference and idle reconnect. A reused socket can still require a [full send after argument masking](EXPERIMENTS.md#minimal-history-and-request-size). Authentication can overlap desktop setup. Prior JPEGs can shrink on replay, although references add bytes. Check [context reuse, latency and unknown usage](KNOWN_ISSUES.md#performance-and-context) on aborted and completed requests separately. |
| Live steering | A correction revokes obsolete decisions immediately. A [Luna compatibility check](docs/decisions/0018-resuming-compatible-batches.md) can race Terra for eligible suspended actions. The executor stays serial. Check whether a race actually ran before attributing a pause to it. |
| Voice | ElevenLabs is the default. Moonshine Tiny is the local option. [Larger recognizers, streaming, vocabulary and decoding changes](EXPERIMENTS.md#speech-recognition-and-app-launch) have already been compared. Separate recognition errors from [split speech and questions arriving mid-utterance](EXPERIMENTS.md#speech-timing-and-clarification). Hands-free Moonshine now checks speech onset against the displayed question. With Moonshine, app indexing defaults on and [launch during speech](docs/decisions/0013-direct-launch.md) requires opting in. |
| Drawing and verification | The [Windows failures](KNOWN_ISSUES.md#latest-windows-evidence) occurred **before** intermediate [verification](docs/decisions/0002-desktop-verification.md). Missing accessibility data and a window change during focus lookup each [reproduced the batch failure](EXPERIMENTS.md#first-stroke-of-a-windows-batch) in simulation. The [cross-app benchmark](EXPERIMENTS.md#cross-app-verification-ablation) found that removing identity checks let more wrong edits through. In [native validation](EXPERIMENTS.md#native-and-browser-verification-validation), action-specific checks reduced wrong drags but sometimes interrupted valid ones. The 24 Dec cause remains open. Earlier 25 Dec batches started, but [a correction left old strokes in place](KNOWN_ISSUES.md#corrections-can-leave-old-marks-behind). A later session [logged conflicting focus roots](EXPERIMENTS.md#live-windows-focus-conflicts) on 9/9 batches with the expected foreground and zero moves. The other window is unidentified. [Retry, batch size, effort and proportion tests](EXPERIMENTS.md#drawing-progress-and-recovery) favor investigating target ownership before widening batches. Check [native failure events](README.md#diagnose-a-native-failure) and the resulting artwork separately. |
| Visual feedback | [Continuous observation](docs/decisions/0016-concurrent-steering.md) caught important scene changes and also reacted to tooltips. The [updated runner](docs/decisions/0021-corrections-and-edit-evidence.md) checks pending changes against proposed actions, can carry a pre-edit view across attempts and compares visual effects separately from delivery. Check [Resume after a reply](EXPERIMENTS.md#resume-after-a-reply) before assuming the last edit survived. The second 25 Dec run removed a completed trace after the canvas changed during pause. |

## Evidence across checkouts

The foundation reset (`1dc2af5`) removed earlier product features. Treat results from that earlier code as historical evidence. Benchmark suites became local in `435377d`. A fresh checkout can still read the [tracked evidence](docs/architecture.md#where-to-pick-up) and recover older reports with `git show 97bbadb:scripts/asr-benchmark/report.md` when that history is present.

For a new run, use the [local replay](README.md#replay-a-pill-session) and event log. Preserve only the reusable finding here or in the relevant index. Follow [the update instructions](AGENTS.md#project-memory) when the evidence changes.
