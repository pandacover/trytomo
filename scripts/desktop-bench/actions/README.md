# Individual calls and ordered actions

Run from the repository root. The second command makes up to 24 public Responses requests on the existing Tomo computer OAuth account and creates a new timestamped JSONL file. The tests stay offline.

```sh
bun test scripts/desktop-bench/actions/fixture.test.ts
bun scripts/desktop-bench/actions/run.ts
```

## Observed on 2026-12-17

[Sanitized per-response records](run-1797526770839.jsonl) cover 19 requests. Both variants saved all three tasks correctly. Time runs from task start through the first correct save, including model calls and local fixture work. The fixture compares all submitted fields and any required confirmation code against the target before setting `saved`.

| Task | Individual time to save | Array time to save | Individual actions per input response | Array actions per input response |
| --- | ---: | ---: | --- | --- |
| Replace a name and submit | 6.793 s | 3.036 s | 1, 1, 1 | 3 |
| Fill two fields and submit | 11.553 s | 3.190 s | 1, 1, 1, 1 | 4 |
| Submit a label, then enter a newly revealed code and submit | 10.152 s | 7.773 s | 1, 1, 1, 1 | 2, 2 |
| Total | 28.498 s | 13.999 s | 11 in 11 responses | 11 in 4 responses |

The array saved 50.9% of aggregate time in this sample. Its median input response took longer (3.109 s vs 2.284 s), but it executed 2.75 actions per input response vs 1.00. Including acknowledgements and refreshes, the figures are 11/7 vs 11/12. The model chose single calls throughout the individual arm despite explicit permission to group them.

Both arms received the initial state and one automatic observation after each input batch. Grouping predictable inputs requires one post-batch observation for each of the first two saves and two for the confirmation task, including its code reveal. The individual arm used 11 automatic observations (7 above that minimum) and 1 redundant explicit refresh after saving. The array used 4 automatic observations and 0 refreshes.

A separate measure records whether the model also replied DONE within four responses per attempt. The array achieved 3/3 and individual tools 0/3. Two individual attempts saved on their last allowed response and the other refreshed on its last response. Their time to acknowledgement is unknown.

## Controls and interpretation

- Tomo's `computerAccount()` and `streamResponse`, public API, requested `gpt-6.2-sol`, medium reasoning, streaming, storage disabled, no retries. All returned service tiers were `default`. The original log records the requested model only.
- One attempt per task per format, sequential, alternating which went first. The individual arm enables multiple calls. The array arm allows one ordered array. Both execute through the same simulator, stop after missing or failed intermediate checks, and return the same textual GUI state. A separate refresh is available in either arm.
- `latencyMs` measures request dispatch to completed response, the point at which dispatching the validated batch becomes possible. `firstDeltaMs` records the first argument or text fragment. `elapsedMs` is cumulative for that attempt. Use the first row with `saved` for task success and time. The raw `success` flag additionally requires the DONE acknowledgement without a tool call.
- Synthetic keyboard-only forms with instantaneous transitions exclude image perception, desktop I/O, capture delays and pointer targeting. Schema token counts differ. The small sample cannot isolate network jitter, warm connections or model variability. No desktop access, screenshots or model-generated code execution.
