# ADR 0015 · Steer an active desktop response

Accepted scope · Implemented in memory 2026-12-22 · [Architecture](../architecture.md)

> [ADR 0017](0017-hands-free-defaults.md) supersedes the launch defaults recorded here.

## Context

[Planned](0008-hands-free-steering.md) and [minimal](0009-minimal-desktop-steering.md) tasks revoke outstanding decisions as soon as the host receives a confirmed update. Previously the query waited for the old response to finish before taking another screenshot and sending the corrected task. This record supersedes that wait on supported connections. One model loop and one serial executor remain.

## Decision

Use [Responses mid-turn steering](https://developers.openai.com/api/docs/guides/steering) on GPT-6 WebSockets. The pill and programmatic host use the same `enqueue` path. They keep the full ordered instructions locally. Partial speech supplies no model input.

- After `response.created`, the [transport](../../src/main/agent/runtime/steering.ts) watches the instruction version even during quiet reasoning. The [runner](../../src/main/computer/run.ts) checks scope around capture and again before sharing. A change during capture requires another observation. Send just the additions since the last send and the fresh image in a user message to the active response ID. More updates can target that response or its successor.
- Follow the [WebSocket event contract](https://developers.openai.com/api/reference/resources/responses/websocket-events). Acceptance queues input. The successor’s creation establishes which updates the server consumed. The parent can complete normally or end incomplete with reason `steered`. Account for its reported usage and discard its text, questions, plans and actions.
- Let the server start the successor automatically unless it needs tool results. For completed function calls, once all updates are accepted, return one skipped result per call in a single continuation with the same settings. This can precede `response.steer.pending`. Multiple pending notifications for one parent can name the same required calls. Never repeat the queued guidance or execute the obsolete calls.
- The server retains the parent’s own output within this continuation. The [query](../../src/main/agent/runtime/query.ts) excludes obsolete output from local history and drops the continuation prefix before the next ordinary request. Rebuild from the current task, authorized observations and masked history. Only a current decision can bind the new frame and reach the usual plan, field, permission and dispatch checks.
- On rejection, disconnect or ambiguous continuation, retire the socket and recover from local state over HTTP. Never infer from a lost acknowledgement that a correction was rejected. If generation ends before a steer can be sent, reuse the unsent observation only after checking version and scope. HTTP and unsupported models retain the decision-boundary refresh. Pause, takeover and Stop still interrupt locally.

## Evidence and limits

Run `bun --no-env-file test test/native-steering.test.ts test/hands-free.test.ts test/runtimeSteering.test.ts test/websocket.test.ts`. These headless tests cover the pill, observation races, repeated revisions, skipped calls, fresh frame bounds, redaction, accounting, interruption and recovery. They passed in WSL and Windows Bun.

Scripted final transcripts reached consecutive decisions on either side of a delivered click in both pill modes. Drafts stayed local. Spoken stop, the Stop control and takeover each prevented dispatch after acceptance. In a separate loopback test on `e1f667b`, cancelling as the parent ended could leave the transport waiting for the first or second screenshot. The transport now stops waiting and closes the socket even if it has already received a reusable terminal response. The tests hold capture open until the peer confirms closure. This checks transport cleanup and leaves native helper shutdown latency unmeasured.

A signed-in WSL smoke test used GPT-6.1 Terra Medium, synthetic 960 × 600 grids and an in-memory desktop. In each mode two corrections changed the target during one response. Both updates were accepted. Each run continued on the WebSocket and sent exactly one simulated click at (480, 303) for a target centered at (480, 302). The elapsed time from the final correction to simulated dispatch was 4,559 ms in minimal mode and 5,361 ms in planned mode. The fixture did not change pixels on click. Both replies identified the red diamond and left the click effect unverified. A separate observation-only run followed an automatic successor and identified the new sample.

These checks establish protocol and task integration on those examples. They do not measure a speedup, recognition accuracy or native desktop latency. The provider can still finish an obsolete response and charge for both responses. Already dispatched input can still land.

## Matched visual corrections · 2026-12-22

**Tomo followed the latest instruction in both versions. Native steering did not consistently shorten the wait for the correct action.** It won 5 of 12 pairs. The median within-pair difference was 62.5 ms slower. Measuring only the acknowledgement would have missed nearly the entire wait.

Each row covers six attempts. Effect is the median time from the final confirmed correction to selecting the right tile in memory. Return is the median from task start through the final answer and desktop closure. Token totals include all reported input and output, with discarded responses counted once.

| Mode | Revision | Correct first click and verified return | Effect | Return | Responses | Tokens | Of which discarded |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Planned | Baseline | 6/6 | 5.880 s | 12.363 s | 32 | 183,955 | 39,042 |
| Planned | Native | 6/6 | 5.760 s | 12.135 s | 32 | 183,511 | 38,939 |
| Minimal | Baseline | 6/6 | 3.468 s | 7.178 s | 21 | 101,633 | 33,144 |
| Minimal | Native | 6/6 | 3.449 s | 7.373 s | 20 | 97,494 | 33,036 |

Native reached the correct tile first in four planned pairs and one minimal pair. The median paired changes were 548.5 ms faster and 110.5 ms slower respectively. The two arm medians can hide this spread. For example, one minimal win saved 1.43 s. Native finished the whole task first in eight pairs. Cache hits differed substantially, with 215,666 cached input tokens on baseline and 172,661 on native. These small samples include network, inference and cache variability.

All 20 native updates were accepted in a median 34.5 ms from send and 35.5 ms from the confirmed correction. The 16 superseded responses all completed with a tool proposal. Each received one skipped result. In four attempts two rapid updates shared a parent. Measured from final correction, the median wait for the old response to end was 1.376 s and the next response started at 2.015 s. The baseline's next response started at 2.004 s. Each task used one WebSocket throughout. No obsolete, wrong or duplicate input reached the desktop. There were no failed attempts, retries, validation rejections or HTTP fallbacks.

### Method

Run clean source archives of `d80a375` and `e1f667b` with the same dependencies. The local harness used WSL2, Bun 1.4.5, `computerAccount()`, ChatGPT sign-in, GPT-6.1 Terra Medium and the production `createComputerTask` WebSocket path. An in-memory adapter simulated a Windows desktop. Start a fresh task per attempt, run serially and alternate which revision goes first within each mode. Time from `enqueue` and observe socket identity, creation, acknowledgement, terminal usage and actual desktop calls. Check summed diagnostics against the wire totals.

Use a prepared 960 × 600 PNG with a sample above six tiles in two rows. Start by requesting a single bottom-left click. Change the grid and sample with every correction. At 150 ms after the first `response.created`, either give the final correction or redirect to bottom right. In the latter case give the final correction at 350 ms after that same event or 150 ms after the next response starts. Repeat this sequence with a second layout, using top middle, top left, top right, top left, top right and top middle as final targets. Tell the model only to match the latest sample by color and shape. Score one left click inside the matching tile, draw its green selection border, require a subsequent observation and check the reply against the selected shape and color.

Four separate uncorrected controls all selected and verified the right tile on one socket. In baseline then native order, planned used four responses each and returned in 8.749 and 8.339 s. Minimal used two each and returned in 4.040 and 3.668 s. One pair per mode checks ordinary continuation only. These trials used scripted guidance and instant in-memory effects. Speech recognition, real capture delay, OS input and display latency remain unmeasured.

### Consecutive actions after the cancellation fix

A separate four-pair comparison used `d80a375` and `0416d1b`, with two layouts per mode and alternating order. Redirect the bottom-left request to visual matching 150 ms after response creation. After observing that selection, change the sample and grid again 150 ms into the next response and ask for one additional match. The targets were bottom right then top middle, and bottom middle then top left.

All eight attempts selected and observed both targets in order and reported the final selection correctly. All eight native updates were accepted and followed by a new response on the same socket. Six continuations required skipped results. The second update in each minimal attempt followed a text response and continued automatically. Native reached the second target sooner in one of two pairs in each mode.

| Mode | Revision | Median first effect | Median second effect | Median return | Tokens including discarded |
| --- | --- | ---: | ---: | ---: | ---: |
| Planned | Baseline | 6.178 s | 6.280 s | 19.184 s | 100,464 |
| Planned | Patched | 6.534 s | 7.221 s | 19.817 s | 106,099 |
| Minimal | Baseline | 4.257 s | 4.186 s | 12.131 s | 53,050 |
| Minimal | Patched | 3.700 s | 3.394 s | 10.299 s | 53,198 |

Each effect starts at its own confirmed update. Across both comparisons and the controls, all 36 attempts and 44 simulated clicks are included. No attempt failed, retried, switched to HTTP or dispatched an obsolete, wrong or duplicate click. All 170 response usage reports agreed with the wire totals. The signed-in runs used 930,115 input tokens (661,086 cached) and 7,315 output tokens. Of the combined 937,430 tokens, 225,605 came from discarded responses. These counts do not establish how much subscription allowance was debited.
