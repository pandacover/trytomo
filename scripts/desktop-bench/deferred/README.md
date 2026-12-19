# Timing new guidance during a decision

[Results](results.md) · [Minimal steering](../../../docs/decisions/0009-minimal-desktop-steering.md)

**Finding.** Keep immediate invalidation for free-form guidance. Current C reached the corrected B first in all 12 live pairs. Both policies ultimately produced the requested text in every attempt. In the clean repeat, deferral showed the now-wrong A at a median 1.27 s and reached B at 6.17 s. Current C went straight to B at 2.67 s. The six deferred times to B were 8.28, 4.31, 8.04, 8.83, 3.09 and 3.81 seconds. The small sample splits evenly between three repairs in a single decision and three that used extra calls. A single median hides that spread.

Deferral did improve early visible progress for compatible additions. In the clean repeat it showed a useful A at 0.93 s, while C showed AB together at 2.70 s. Each policy reached AB first in two of four pairs. In the scripted burst deferral showed useful text 5.94 s earlier by group medians and finished the four letters 0.30 s later. The burst has no live model observations.

## Question

When a new turn arrives during a decision, does allowing one old input improve visible progress and time to the requested text?

[The fixture](trial.ts) runs Tomo's minimal task host and serial executor with a focused, empty, in-memory Windows text field. A bitmap font and PNG encoder provide observations. No native desktop, microphone, user files, real keyboard or clipboard participate. The model can type A–D, press Backspace or select all. Unsupported input ends the trial. The field represents an editor with keyboard focus throughout.

Every attempt starts with a request for A. At 500 ms from the start of the first model request, the fixture commits either a correction to B or an addition to make AB. A scripted burst also adds C and D at 2,500 and 4,500 ms. All clocks use actual arrival time, including time spent waiting in a queue. These timings exclude speech recognition, initial startup and any time before the new instruction.

- **Current C** records committed guidance immediately, discards obsolete decisions and refreshes the view.
- **Defer** buffers the same guidance outside the task. It releases it synchronously after one sent or confirmed input, before the next capture. This deliberately allows a stale edit in the simulator. A response without a single computer call releases the queue immediately. A tool result also drains the buffer if no input landed. Every new request uses the current instructions available to that policy. No classifier or additional model runs in either arm.

The fixture pins Terra to reproduce the recorded comparison when the application default changes. Each live pass alternates which policy goes first within each scenario. Six pairs test correction, four pairs test addition. All use Windows Bun with WSL source, live Terra Medium and synthetic pixels. Each trial starts fresh, runs serially and has a six-request and 30-second limit. Provider failures stop the series. The same fixed delays from the [earlier simulations](../optimistic/README.md) apply to both arms. A frame costs 200 ms, input readiness 100 ms and an intermediate check 20 ms. The instrument records text changes at field mutation, before the readiness wait. Selection without a text change does not advance the metric. These are proxies for what a user would see. They exclude native paint time and subjective perception.

## Why there are two live passes

The [initial live pass](live.jsonl) used the unmodified application. Releasing a buffered update after an input invalidated that action’s automatic screenshot. Tomo issued the required fresh observation but also reported a screenshot error in the old receipt. This potentially biased the model against deferral.

Use the [clean repeat](clean.jsonl) as the primary comparison. A [benchmark-only copy](overlay.ts) skips the redundant capture if the instruction revision already changed. It retains the sent receipt and the mandatory fresh observation before the next decision. Both policies use the same temporary code. The original pass is kept separately. The two passes ran at different times, so a change between passes cannot be attributed solely to removing the error.

The [WSL replay](replay.jsonl) uses scripted decisions and real elapsed waits. It reuses the same sequence of three [recorded Terra response times](../../latency-bench/results.jsonl) for both policies within each of four pairs per task, wrapping for longer sequences. The source calls were other visual tasks. The script appends all missing letters at once or repairs A with a checked Backspace and B in one decision. It ignores receipt wording. This isolates the extra local work when inference costs match. Live Terra is free to choose other repairs or use additional requests.

## Scoring and reproduction

The scorer requires all updates to arrive and be delivered, the first one before the first model response ends, an exact final field, a fresh observation of the goal, a normal return and DONE. First means the first field mutation. Useful means the first nonempty prefix of the final target. Exact means the last mutation leaving the stable target. Return includes the model’s reply. For a burst, the first addition is time zero. A remains wrong after the correction even if the user would welcome earlier movement.

Run these offline commands from the repository root.

```sh
node_modules/.bin/tsc -p scripts/desktop-bench/deferred/tsconfig.json
bun --no-env-file --no-install scripts/desktop-bench/deferred/run.ts check
bun --no-env-file --no-install scripts/desktop-bench/deferred/report.ts
```

For new measurements, pass an existing empty output directory after the mode. The runner refuses to replace an existing results file. Use replay in WSL for offline reproduction. The explicit live and clean modes require Windows Bun and use the existing Tomo account and model quota. Neither mode initiates sign-in. Use report.ts with the directory as its first argument once all three sets exist.

Files include timings, counts, synthetic field values and outcome codes. No raw responses, credentials, screen images or user speech are saved. The failures counter records non-OK tool receipts, including obsolete screenshot attempts. The replay token counts are dummy test values. The comparison covers a short typing task. It cannot establish a native drawing speedup or the frequency of additions versus corrections in everyday use.
