# ADR 0015 · Steer an active desktop response

Accepted scope · Implemented in memory 2026-12-22 · [Architecture](../architecture.md)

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
