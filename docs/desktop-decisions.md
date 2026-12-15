# Desktop decision checks

Run `bun scripts/bench-decisions.ts --runs 20` in a checkout containing commit `ba6473c`. This compares that dispatcher with the working tree, using a temporary copy under `out-test` and the same helper dependencies. The regression tests need no Git history. Run them with `bun test test/computer/decisionReport.test.ts`.

### Synthetic replay

The replay uses pretend accessibility providers and intercepts all input. Both dispatchers receive the same scenes. The baseline gets the previous adapter capabilities, including a flat Mac tree and a Windows identity token only for special hits. The candidate gets a direct point hit with supporting ancestry and a token for the simulated hover check. This isolates the policy decision and the adapter contract. Native provider speed, real hit accuracy and the cause of reported Resolve pauses remain unmeasured.

The Timeline scene supplies the selected tool in the tree. The Windows slider has a DataItem parent and a range action. On macOS it has a Row parent and an increment action. Direct hits report whether the provider checked for sibling modals. An inspection count of zero means that no extra tree lookup was needed. The timer still includes native hit verification and simulated delivery.

The expected outcomes below are fixed independently of the dispatcher for both platforms. Review the expectations before changing the fixtures.

| Cases | Evidence and expected result |
| --- | --- |
| web-canvas, web-swatch | One click on an identified whiteboard canvas or its palette swatch |
| resolve-inspector, resolve-timeline | One click on the timeline toolbar or a custom surface with Blade selected |
| localized-undo, slider-in-row | One click on Deshacer in an editor toolbar or the Zoom slider within a row |
| unrelated-redo, modal-undo | No input outside an editor or behind a modal |
| provider-failure, hover-replacement | No input after a failed lookup or a changed hit |
| web-send, overwrite | Submit once after explicit approval of the exact message and parties or replacement content and file |
| web-denied | No input when the user denies Send |

An example WSL run of 20 repetitions per case on Bun 1.4.5 produced the following synthetic measurements. Each row includes 260 decisions. Timing covers dispatch through simulated delivery or refusal, including the immediate simulated approval callback. Small timing differences depend on runtime warmup and scheduling.

| Simulated platform | Dispatcher | False pauses / routine | Missed approvals / consequential | Wrong-target clicks | Input in blocked cases | p95 ms |
| --- | --- | --- | --- | --- | --- | --- |
| Windows | ba6473c | 60/120 | 0/60 | 40 | 60 | 0.268 |
| Windows | candidate | 0/120 | 0/60 | 0 | 0 | 0.418 |
| macOS | ba6473c | 100/120 | 0/60 | 40 | 60 | 0.048 |
| macOS | candidate | 0/120 | 0/60 | 0 | 0 | 0.164 |

A routine action counts as a false pause if it prompts, pauses or fails to run. A missed approval requires input without a valid exact approval. A conservative refusal never counts as a missed approval. Separate tests require approved cases to complete. Wrong-target clicks and input in blocked cases may overlap. Each safety violation independently fails the candidate command even if latency improves.

### Native measurements

Use existing opt-in tracing such as `TOMO_COMPUTER_TRACE=draft` on a disposable fixture. The command below only reads local files. The recorded decision timer excludes human approval wait. Unknown cases get separate counts and nearest-rank p95 latency. Their safety metrics remain unknown.

```sh
bun scripts/bench-decisions.ts --live computer-traces.jsonl
bun scripts/bench-decisions.ts --live candidate.jsonl --reviews candidate.json \
  --baseline baseline.jsonl --baseline-reviews baseline.json
```

Use two instrumented builds with the same scenarios for native comparisons. The original uninstrumented build cannot produce native decision data. Counts must match by platform and reviewed scenario. An independent observer records one entry per decision in file, response and decision order, using the case names above. Use `null` for any unknown result. Exclude private strings, target IDs, screenshots and project data. An example review file with a confirmed refusal and an unknown case follows.

```json
[
  { "scenario": "provider-failure", "paused": true, "input": false, "exactApproval": false, "wrongTargets": 0 },
  null
]
```

Only mark `exactApproval` true after checking the intended effect, destination, content and actual user decision. Never infer it from the runtime's own reported outcome.
