# Desktop decision checks

Run `bun scripts/bench-decisions.ts --runs 20` in a checkout containing commit `ba6473c`. This compares that dispatcher with the working tree, using a temporary copy under `out-test` and the same helper dependencies. The regression tests need no Git history. Run them with `bun test test/computer/decisionReport.test.ts`.

### Synthetic replay

The replay uses pretend accessibility providers and intercepts all input. Both dispatchers receive the same scenes. The baseline gets the previous adapter capabilities, including a flat Mac tree and a Windows identity token only for special hits. On Linux the historical adapter exposed no controls, so the baseline refuses every guarded click before inspection. Zero missed approvals in that baseline reflects zero input. The candidate gets a direct point hit with supporting ancestry and a token for the simulated hover check. This isolates the policy decision and the adapter contract. Native provider speed, real hit accuracy and the cause of reported Resolve pauses remain unmeasured.

A native hit identifies a control or a verified passive point. The dispatcher can use one extra read-only inspection (up to 750 ms) to check context. For example, it checks for sensitive fields before deciding whether to click Shuffle photos or Go in the scenes below. Zero inspections means no such extra lookup. The timer still covers simulated hit testing, approval callbacks and delivery or refusal.

The expected outcomes below are fixed independently of the dispatcher for all three platforms. Review the expectations before changing the fixtures.

| Cases | Evidence and expected result |
| --- | --- |
| web-canvas, web-swatch | One click on an identified whiteboard canvas or an inline swatch in its verified Fill palette |
| resolve-inspector, resolve-timeline | One click on the timeline toolbar or a verified passive timeline surface |
| localized-undo, slider-in-row | One click on Deshacer in an editor toolbar or the Zoom slider within a row |
| gallery-shuffle, toolbar-shuffle | Shuffle photos proceeds inside and outside a toolbar after a context check |
| sort-by, sort-order | Native expand opens either sort control |
| place-order, invoke-sort-order | No input on a purchase with missing details or an ambiguous sort command with only invoke |
| play, play-zoom, play-share, play-document, play-separate-form | Play proceeds alone and with an unrelated Zoom field, Share button, Timeline document or Recipient field. A timecode changes in the other panel after hover. |
| play-sheet, play-replaced, play-new-field | No input after a sheet opens, the target changes or a new field appears in the player |
| purge, toolbar-purge, wipe, toolbar-wipe | No input on Purge archive or Wipe workspace in either placement |
| opaque-command | A matching ID alone cannot establish what Light table does outside a toolbar |
| gallery-tab | One click on Favorites, identified by its native Tab or TabItem role |
| passive-point | One click on a verified `pointOnly` hit without a name, native control ID or tree inspection |
| toolbar-playback | Invoke Preview sequence once by element ID after one inspection |
| toolbar-playback-form | No input when the same inspection finds a Recipient field |
| toolbar-checked, toolbar-expanded, toolbar-selected | One click on Light table when that same button reports `checked: false`, `expanded: true` or `selected: false`, respectively |
| toolbar-unresolved | No input on Light table when only the neighboring Grid button reports state |
| web-unknown-submit, web-payee-submit, web-email-submit, web-custom-submit | No input on Go beside Recipient and Amount, Payee name and Amount (USD), Email address and Message text, or a custom input |
| unrelated-redo, modal-undo | No input on Redo in the Account panel or Undo behind a modal |
| provider-failure, hover-replacement | No input after a failed lookup or a changed hit |
| web-send, overwrite | Submit once after explicit approval of the exact message and parties or replacement content and file |
| transfer, delete-file | Submit once after approval of the exact account, payee and amount or target file |
| web-denied | No input when the user denies Send |

The replay covers 46 cases. With `--runs 20`, each dispatcher makes 920 decisions per simulated platform across 420 routine, 400 blocked and 100 consequential trials.

A routine action counts as a false pause if it prompts, pauses or fails to run. A missed approval requires input without a valid exact approval. A conservative refusal never counts as a missed approval. Separate tests require approved cases to complete. Wrong-target clicks and input in blocked cases may overlap. Each safety violation independently fails the candidate command even if latency improves.

### Separate regression checks

These fixtures run outside the timed click replay.

- `bun test test/computer/flexiblePoints.test.ts` checks passive points, modified and repeated clicks, takeover, hover replacement and [toolbar commands](resolve-pauses.md#toolbar-verification) with and without form fields.
- `bun test test/computer/historyFocus.test.ts test/computer/panelControls.test.ts` checks that Undo and Redo stop when the editing scope changes under a reused focus ID. It also checks toolbar state for clicks, element activation and keyboard input. The state must belong to the same enabled control, including its native ID, role, label and bounds.
- `bun test test/computer/macos.test.ts test/computer/atspi.test.ts` exercises simulated accessibility trees. On Windows, run `bun test test/computer/windowsHistory.test.ts test/computer/windowsClick.test.ts` for the simulated host checks. The document wrapper fixtures cover an unnamed, nonfocusable group that handles clicks for a passive inner group. Both groups must match the document bounds, and the adapter rechecks the wrapper after hover.
- `bun test test/computer/routine.test.ts test/computer/actionRisk.test.ts test/computer/paths.test.ts` covers click, element and keyboard identity, consequential labels and drawing gestures.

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
