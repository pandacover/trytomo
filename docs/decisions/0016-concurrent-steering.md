# ADR 0016 · Replace obsolete decisions and observe during inference

Implemented for opt-in use · 2026-12-22 · [Architecture](../architecture.md) · [Enable in the pill](../../README.md#replace-outdated-decisions-and-follow-screen-changes)

> [ADR 0018](0018-resuming-compatible-batches.md) retains immediate revocation and allows a verified remainder to resume after a compatibility check during signed-in concurrent steering.

> [ADR 0017](0017-hands-free-defaults.md) supersedes the launch defaults recorded here.

## Why

In [ADR 0015](0015-native-steering.md), the server acknowledged guidance quickly but still finished all 16 superseded decisions. A changed screen could go unnoticed until the next action. Both [planned](0008-hands-free-steering.md) and [minimal](0009-minimal-desktop-steering.md) tasks now support two independent switches. They preserve the existing sign-in, permissions, interruption controls and single executor.

## Decision

**Replace a decision locally.** With `concurrent` enabled, [the client](../../src/main/agent/runtime/client.ts) opens two authenticated WebSockets during query setup. Only the active connection receives task data. A confirmed update immediately revokes the old decision and wakes the reader, even before the first server event. This supersedes the native continuation in ADR 0015 for that task. HTTP uses request cancellation and refresh.

[The pool](../../src/main/agent/runtime/websocket.ts) promotes the spare and starts warming another while Tomo prepares the next view. One revoked socket can overlap until the successor's first event, another revision, timeout or shutdown. Late output has no authority over the desktop or future context. A failed spare can cost a handshake. Never carry a previous response ID between sockets. On ordinary turns keep prefix reuse when the masked history still matches. An aborted local request can still count toward usage. Missing terminal usage stays unknown.

**Combine updates before sending.** Give already queued events one turn of the event loop to arrive. Keep every confirmed instruction in order. If the version changes during capture, repeat it with current permission. Corrections after send can require another replacement. The model receives the task, authorized view, applicable plan and execution evidence. A dispatched action may still land. Invalidate pending input and preserve its actual delivery status.

**Observe while inferring.** With `continuousObservation` enabled, [the observer](../../src/main/computer/visual-steering.ts) extends the on-demand scope of [ADR 0001](0001-desktop-first.md) only while the model is deciding. It checks access, leaves 250 ms between reads and samples one frame at a time. Passive reads preserve the current geometry, click reference and field binding. They stay local and out of diagnostics. Stop, takeover, pause and permission loss end observation. A pending native read must finish before another operation uses the helper. A stalled handoff pauses the task after two seconds.

[The detector](../../src/main/computer/visual-change.ts) compares 160 × 96 thumbnails and geometry. It normally requires two agreeing changed samples, or four for repeated reversals. It can miss small changes or wait for motion to settle. A stable change advances the decision version without inventing speech or claiming an action succeeded. The ordinary capture path checks authorization again and supplies the new screenshot. It can be logged under the existing diagnostics policy. The default transport uses native steering where available. With both options on, a visual change and a voice correction revoke the same pending decision.

**Reduce replay size.** For transient steered requests, [compact identical image data](../../src/main/agent/runtime/desktopContext.ts) before the grouped tool-image cutoff. Keep tool calls and receipts paired, preserve masked history and retain user views outside that cutoff. An unchanged ordinary look can append a short marker. Refreshes can require a full send. The original journal and persistent sessions are unchanged. This addresses duplicate eviction in [ADR 0004](0004-visual-working-memory.md). Pinning arbitrary references remains proposed.

## Headless checks

Run `bun --no-env-file test test/{prewarm,replacement,coalescing,desktop-context,desktop-replay,visual-change,visual-observer,visual-steering,hands-free}.test.ts`. These exercise loopback WebSockets, cancellation, permission loss, simulated speech, PNG and JPEG changes, serial dispatch and stale results. [Windows tests](../../test/windows.test.ts) compile the helper and replace native calls with synthetic providers. No real application, microphone, screen or OS input was used. Native macOS behavior remains unverified.

The [replay test](../../test/desktop-context.test.ts) with eight identical 96 KiB captures reduced the final serialized input array from 526,593 to 133,359 bytes. The A B C D E F G G case kept A through G instead of E F G G, increasing that request's size. These measurements exclude tools and headers. Neither predicts total provider usage.

## Live sign-in comparison

The final build made the correct first selection and verified the result in **8 of 8** attempts. The baseline succeeded in **6 of 8**. Both misses followed a screen change with no spoken correction. Neither version clicked twice. All trials returned over WebSockets without retries or validation failures.

| Scenario | Mode | Baseline to correct selection | Final to correct selection |
| --- | --- | ---: | ---: |
| No change | Planned | 4.706 s | 3.988 s |
| No change | Minimal | 4.453 s | 2.147 s |
| One correction | Planned | 6.317 s | 5.806 s |
| One correction | Minimal | 3.791 s | 2.554 s |
| Two corrections | Planned | 5.239 s | 4.736 s |
| Two corrections | Minimal | 3.028 s | 2.555 s |
| Screen only | Planned | Old tile | 4.411 s |
| Screen only | Minimal | Old tile | 2.006 s |

Measure from the last confirmed correction or screen change to the first correct simulated click. Unchanged trials start at task launch. The four spoken pairs all reached the target sooner. Their median within-pair improvement was **507 ms**. Median times for each build were 4.515 and 3.645 s. The median time from correction to sending the next current request fell from 1,315 to 55 ms, and to its creation event from 1,962 to 614 ms. Detection of the two purely visual changes took 503 and 345 ms.

Ordinary consecutive calls showed **no consistent speedup**. In 16 ordinary transitions per build the median completion-to-send gap was 4.75 ms on baseline and 4.40 ms on the final build. The next creation event arrived after 751 and 681 ms respectively. Median send-to-send time including inference increased from 2.088 to 2.209 s. Including replacements changes those medians to 2.062 and 1.817 s, because obsolete work can be abandoned early.

| Across eight tasks | Baseline | Final |
| --- | ---: | ---: |
| Requests | 28 | 32 |
| Outbound JSON bytes | 1,203,034 | 1,395,379 |
| Input tokens reported | 136,501 | 119,873 |
| Of which cached | 97,101 | 82,522 |
| Output tokens reported | 1,221 | 936 |
| Responses with unknown usage | 0 | 8 |
| Local passive samples | 0 | 222 |

The baseline total of 137,722 tokens includes 17,162 on discarded responses. The final total of 120,809 excludes eight locally aborted requests whose usage the server never reported. Reported usage agreed with wire events. The subscription impact is unknown.

### Method and limitations

Use WSL, Bun 1.4.5, saved ChatGPT sign-in, GPT-6.1 Terra Medium and production `createComputerTask`. Compare `2f7f4d5` against both switches enabled. On a synthetic 960 × 600 desktop, select the tile matching a sample from six shapes, verify the green border and name its color and shape. Count only a single correct first click with the verified return as success. Schedule an update 150 ms after the first creation event, with a second at 350 ms for rapid corrections. For visual-only trials, change the pixels without calling `enqueue`. Alternate build order across serial pairs. Use generated screens, instant adapter operations and scripted confirmed speech. The trial excludes physical recognition and rendering latency.

The first eight pairs also scored 6/8 and 8/8. The first candidate won three of four spoken pairs. It waited for the successor's first event to replenish the spare. A second correction 200 ms after the first took 426 and 329 ms to send. The final build began replenishing at promotion and took 107 and 157 ms. Layouts, run order, caching and network latency varied between blocks. These small samples do not establish a general latency guarantee.

The local harness is `scripts/latency-bench/steering/run.ts`. The offline report accepts one block at a time, for example `bun --no-env-file scripts/latency-bench/steering/report.ts scripts/latency-bench/item7/block1/results.jsonl`. The SHA-256 of the sorted per-file checksum manifest for the final source tree was `bcd3fb997dafc95f897b1a9f6237c2c767809933d18c26a94c3fbdfbcd074598`. Trial recordings and benchmark scripts remain local.
