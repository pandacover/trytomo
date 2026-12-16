# Phase 2 · First observation pilot

For the follow-up on new worker handoff, visual desktop context, selective recovery and measured capture costs, see [Continuous screen observation](phase2-continuous.md). The results below describe the earlier pilot.

The [Tomo milestone](https://linear.app/pandacover-labs/project/tomo-4dbe0b8f36f0) starts with [one authorized observation](https://linear.app/pandacover-labs/issue/LUV-109) and [a matched comparison](https://linear.app/pandacover-labs/issue/LUV-110). The checkpoint is Phase 1 commit `616d57704136ab3de76a553251af005bfabfb187`. The pilot ran from the local changes on that branch. Phase 1 remains open. Continuous observation and automatic rollout remain off.

## Implementation

Set `TOMO_INITIAL_OBSERVATION=1` to opt into this HTTP experiment. The model, effort preferences, ChatGPT sign-in, transport, permissions and execution engine retain their existing defaults. The experiment starts at most one provider for the current worker's new visual task, alongside tool server startup and effort lookup. It does not run for Show me, nonvisual work, ambiguous surfaces, resumes or the experimental WebSocket path. Task selection uses English intent cues. Missing or ambiguous cues leave the regular on-demand tools available.

- The browser reads an already attached panel assigned to the worker session. It reuses the redacted DOM observation and element references. It never opens or focuses a guest to obtain this read. A newly delegated task with only the primary chat's panel falls back to normal tool use. A changed panel assignment, navigation, changed form, focus, scroll or dialog can invalidate the observation.
- Desktop workers use a compact list of accessible controls on the current display with field values omitted. They recheck ownership, permission, foreground, focus, display, window and control state. A fresh list provides the latest control IDs. No automatic screenshot is taken. Pixel actions still require their usual frame and checks.
- The first HTTP attempt revalidates after credential lookup. Raw observation data stays out of the saved prompt, session journal, retries, prompt samples and timing records. The model sees it as untrusted interface data. Existing approval and pre-dispatch checks still apply. A stale, unavailable, cancelled or late observation falls back to the normal path. The pilot uses a 500 ms startup budget and records the outcome, preparation time and elapsed time through validation. The latter overlaps other startup work.

## Live Windows results

The same ChatGPT account ran both configurations. Windows 11, Electron 44.7.2, HTTP/SSE, hidden 640 × 480 isolated webview, snapshot and type definitions preloaded and continuous capture off throughout. A fresh worker process and reset form were used per trial. Each of five rounds ran Terra Low off then on, followed by Astra adaptive off then on. The first input was independently checked against the [Phase 1 form](phase1-validation.md). We count calls through the first dispatch, including the response proposing that edit. Each median / nearest-rank p95 pair is in milliseconds, except tokens per task.

| Model and observation | First action | Completion | Tokens | Calls through first / total median | Completed | Wrong actions / false pauses |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Terra Low off | 4797 / 8445 | 7900 / 13779 | 3380 / 4667 | 2 / 3 | 5/5 | 0 / 0 |
| Terra Low on | 2816 / 3434 | 5798 / 6161 | 2339 / 2358 | 1 / 2 | 5/5 | 0 / 0 |
| Astra adaptive off | 6683 / 12659 | 11168 / 15975 | 3373 / 4658 | 2 / 3 | 5/5 | 0 / 0 |
| Astra adaptive on | 3652 / 8199 | 8339 / 16862 | 2335 / 2349 | 1 / 2 | 5/5 | 0 / 0 |

**The first read-only turn disappeared in 10/10 enabled runs.** Each of the ten controls started with a snapshot. One control per model split the two edits across responses. All ten enabled trials grouped both edits. The independent observer also found zero wrong targets. There were no retries, stale guards, startup discards or fallbacks. Median first action improved by 1.98 s (41%) on Terra and 3.03 s (45%) on Astra. The earlier [Phase 1 medians](first-action-latency.md) were 3.97 s and 5.56 s. The comparison above uses fresh controls.

| Observation metrics | Terra Low | Astra adaptive |
| --- | ---: | ---: |
| Preparation ms | 13.85 / 16.47 | 13.96 / 18.06 |
| Startup through validation ms | 16.04 / 18.63 | 15.68 / 20.14 |
| Effective effort counts off | 16 Low | 12 High, 4 Low |
| Effective effort counts on | 10 Low | 5 High, 5 Low |
| Aggregate tokens off → on | 18,146 → 11,706 | 18,112 → 11,687 |

A separate arithmetic control ran once per model and setting. All four returned 55 in one call with 882 tokens, no observation, no actions and no false pauses. The controls exercise routing. They do not measure accuracy on arbitrary nonvisual requests.

**Keep the feature opt-in.** These samples show a reduction in model calls on stable, already-owned forms. The p95 with five tasks is the maximum. Astra's completion p95 increased by 887 ms. Fixed off-first ordering, service variation and different grouping decisions limit causal claims. The harness bypasses the coordinator and directly assigns the panel to the worker. The trial names encode the configuration. The report cross-checks the model, effort, transport, workload, observation, platform and attempt indices against the traces. Renderer handoffs, repeated corrections and unrelated applications still need broader testing. The [visibility investigation](phase2-visibility.md) is independent of this trial.

## Scripted Windows desktop checks

A separate visible window received real Windows input. Each off/on mode ran three times with independent readback. Find and form used scripted model responses and the production tool loop. The editor used direct module calls in the Excalidraw 0.18.1 component. All 18 attempts passed. These are local execution times without model latency or account usage. Scripted planning cannot establish real model choices or false-pause rates.

| Workflow | Observation on demand | Startup observation | Result |
| --- | ---: | ---: | --- |
| Find, first action ms | 208 / 220 | 222 / 225 | 2 → 1 scripted calls through input |
| Find, total ms | 320 / 325 | 352 / 356 | Correct focus and text, document unchanged |
| Form, first action ms | 215 / 219 | 228 / 237 | 2 → 1 scripted calls through input |
| Form, total ms | 344 / 344 | 358 / 366 | Correct subject, city and focus, Notes untouched |
| Editor, observation ms | 127 / 130 | 134 / 183 | 1 → 0 explicit reads before tool selection |

The local preparation added work. The two keyboard plans each used two total scripted responses instead of three. All six editor runs produced one centered blue rectangle. The standalone editor measurement covers observation only. The harness checks whether a target is available before issuing scripted actions and leaves the normal screenshot and native drag checks intact.

**Follow-up after adding a second control-state check.** Nine enabled attempts ran again. Seven completed and two stopped at fixture setup because Windows did not give the test window foreground focus (one Find and one editor). No input was sent on those attempts. Two further runs of those cases passed. Counting all follow-up starts gives 9/11, including both setup failures. All nine started observations were usable without an explicit read. Across the three successful runs per task, median / p95 first action was 207 / 225 ms for Find and 252 / 285 ms for the form. Editor observation took 162 / 170 ms. These follow-up runs include the extra validation and are separate from the first paired series.

The browser pilot measured a local candidate during development. The final code also includes additional tests and fixes for pending cancellation, ownership changes and stale tasks. The live trial used a stable already-assigned form. It did not exercise those races.

## Reproduction

Use a native checkout on the Phase 2 candidate with locked dependencies installed and a Tomo profile signed in to ChatGPT. Quit Tomo first. These commands consume live account allowance. Use a fresh output folder. Keep failed attempts and run the offline report only after collecting matched groups.

```bash
set -e
out=out-test/phase2-repeat
mkdir -p out-test
mkdir "$out"
run_pair() {
  for state in off on; do
    arm=$1-$state
    bun scripts/bench-phase1.ts --live "$arm" 1 "$out/$arm-$2.jsonl"
  done
}
for i in 1 2 3 4 5; do
  run_pair terra-low "$i"
  run_pair final "$i"
done
run_pair terra-low-text 1
run_pair final-text 1
bun scripts/report-phase2.ts "$out"
```

For native checks, prepare the [disposable editor assets](first-action-latency.md#repeat-or-finish-the-native-checks) first. Use an unlocked test desktop. These commands send real input.

```bash
for i in 1 2 3; do
  for task in search form editor; do
    for mode in --observe-first --initial; do
      bun scripts/bench-desktop.ts --native "$task" "$assets" "$mode"
    done
  done
done
```

**Blocked live desktop validation.** The available Windows session is shared. A temporary foreground fixture scopes the scripted input, but autonomous desktop inspection could include unrelated windows. No dedicated signed-in test desktop or Mac was available. DaVinci Resolve was absent from the Windows host. Use the [native replay procedure](phase1-validation.md#desktop-sequencing-and-outstanding-native-work) and [Resolve project](resolve-pauses.md#capturing-an-authorized-reproduction). Alternate `TOMO_INITIAL_OBSERVATION=0` and `1` per model, keeping HTTP and tool settings fixed. Specify the active app or document in the task. Check the trace for the actual effort, observation outcome and first useful call. Score wrong actions, false pauses, interruptions and final state independently. Do not merge these runs with scripted counts.
