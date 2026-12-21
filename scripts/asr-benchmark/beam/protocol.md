# Reproduce the final decoder comparison

[Findings](README.md) · [Recorded evidence](results.json) · [Matched pairs](pairs.json)

From this directory in the WSL checkout, use Python 3.11+ without optimization. The scorer only needs the standard library. It checks the archived final segments, 400 ms prefix frames and text against the earlier [contextual run](../accuracy/results.json), the 142 commands against the earlier [regression](../accuracy/regression.json), and every selected candidate against the scoring rule. It prints per-arm distributions, file-level fixes, losses and absent references, paired contrasts, simulated visibility and withdrawal times.

```bash
python3 -B analyze.py
```

## Rerun with the model

Use the read-only Windows Tiny installation and WSL Python environment in the [shared setup](../README.md#shared-setup). Set `tiny`, `tts`, `align` and `root` as in the [accuracy protocol](../accuracy/protocol.md#replay-the-audio). Reuse verified WAVs or follow the synthesis steps there, including the original 142 and the incremental 48. The commands below expect `audio`, `incremental/audio` and `accuracy/audio` under the same scratch root. Run the generator only for a fresh fixture directory. The launcher verifies the WAVs and installed model artifacts before inference. The raw trace files use exclusive creation.

```bash
set -euo pipefail
winpy="$tiny/venv/Scripts/python.exe"
"$winpy" -IB -X utf8 "$(wslpath -w "$PWD/test_beam.py")"
mkdir -p "$root/beam"
PYTHONPATH="$align" "$tts/env/bin/python" -B pairs.py "$tts" "$root/beam/audio" "$root/beam/pairs.json"
cmp pairs.json "$root/beam/pairs.json"
out=$(mktemp -d "$root/beam/run-XXXXXX")
run_benchmark() {
  "$winpy" -IB -X utf8 "$(wslpath -w "$PWD/collect.py")" "$(wslpath -w "$root")" "$(wslpath -w "$out")" "$@"
}
run_benchmark --arms greedy
run_benchmark --suite parity
run_benchmark --arms beam2 beam4 selective
run_benchmark --suite regression
run_benchmark --suite pairs
python3 -B analyze.py --from-run "$out" --save "$out/results.json" > "$out/summary.json"
```

## Interventions

- All runs use the one Tiny English int8 model from [worker.py](../../moonshine/worker.py) at `c293b8c`, Silero, the same tokenizer, sleeping ONNX Runtime threads and two intra-op threads. Each recognizer receives audio, the fixed app catalog and its own past hypotheses. References, alignments, filenames and expected actions never enter the decoder or ranker. No per-clip vocabulary, text model, desktop, microphone, playback or network inference.
- [Greedy](collect.py) calls the existing worker with the prior [contextual bias](../accuracy/contextual.py) on every update. The 24 built-in terms retain their ordinary boosts. After a launch verb the 26 destinations including Chrome and Excel get the prior 3.5 onset and 5.5 continuation adjustments. The [phonetic matcher](../accuracy/phonetic.py) is a separate postprocessing step, at the existing thresholds. All methods use greedy prefixes. The benchmark baseline is the prior combined experiment. These options are experimental.
- [Beam search](search.py) shares the encoder result and expands each surviving token history serially with its own cached state. Each parent contributes its best K tokens after the same bias. Log probabilities use the full vocabulary normalization for that parent. Keep the global K highest sums, counting completed paths, until all end or the worker's six-token-per-second cap. End tokens count toward probability. No length normalization, diversity bonus or deduplication. Paths with identical normalized text can occupy several slots. Width 1 is a separate unpaced parity check on the 80 endpoints.
- **Selective** starts with one path and widens permanently to two at the first step where the top two biased logits differ by at most 1.0, including punctuation or end tokens. This is a local ambiguity heuristic. Earlier discarded alternatives are unavailable. It requires no second encoder pass, expected transcript or lookahead.
- **Top** selects the largest log probability. **Ranked** adds [two sequence features](rank.py) to each surviving score. Add 1.5 once for a complete catalog name following a launch verb and followed by a boundary (end, and, then, instead, in, on or with). Subtract the mean minimum word edit distance from the last two available partials to any prefix of the candidate, capped at two points. Drop the last word of each partial before comparison because it may be unfinished. No partial means no distance adjustment. This score can reward a wrong earlier guess. It has no object lexicon or preference among nouns. These fixed exploratory weights and the gate were set before seeing beam results. A greedy list contains one path, so reranking cannot change it.
- The primary score uses the same correction after either choice. Raw scores still include the token bias. Candidate coverage checks whether **any** final path matches the reference, separately before and after applying the matcher to each. This hindsight bound is unattainable without a perfect selector. Fixes and losses count normalized whole utterances. A changed error can move word error rate without changing exact matches.

## Conditions and measurements

The [400 ms protocol](../incremental/protocol.md#conditions) and [prior policy](../accuracy/protocol.md#timing-and-limits) apply. The benchmark uses a fresh native Windows x64 Python process per arm on a Ryzen 7 7435HS with 16 logical processors. Python 3.13.13, ONNX Runtime 1.23.2 CPU, NumPy 2.2.6, tokenizers 0.22.2. No simultaneous performance runs. One timed pass per decoder in the order above. System load, clocks and filesystem caches were uncontrolled.

Each paced process runs ten seconds of silence then the 48 prior and 32 follow-up clips at wall-clock speed, GB then US within each set. Input is 16 kHz mono PCM in 100 ms frames with a one-second zero tail. The worker checks for at least 500 ms of silence in 32 ms windows. Prefixes start at 800 ms of buffered audio, every 400 ms through 3.2 seconds, with instantaneous 500 ms zero padding. The previous silence and backlog skips apply. State resets between clips. A late final can delay frames. Back-to-back turns under sustained load are untested.

CPU is summed process time divided by summed replay wall time and 16. Silence is separate. Time granularity can display zero. Peak is process-lifetime peak working set in decimal MB. Startup includes process launch, imports and model loading. Load includes the recognizer, bias setup and VAD. Added time starts at the scheduled endpoint frame and ends after parsing and phonetic matching. Speech-end time starts at the last 10 ms RMS block above −40 dBFS. Timing triples are median, nearest-rank p95 and maximum in ms. Ranking runs in the timed path. Within each width the top-only counterfactual reuses the same list and timestamps, including ranking and the selected path's parser time. There is no independent speed claim for disabling the scorer. Offline policy simulation, staging, disk output, IPC, planning, actual preparation, focus changes and rendering are excluded.

The [simulator](visibility.py) assumes 300 ms of preparation. Reveal requires approval and completed preparation. Agreement on consecutive updates plus a link can approve early. The second policy waits for the final before revealing. Withdrawal is instantaneous in memory. A clean early hit must be the sole app shown, approved after its estimated name end, visible during speech and retained at the end. An unwanted start includes a later retraction. Only a final retained replacement counts as a successful correction.

The 142-command check runs unpaced with no prefixes, matching the earlier regression. The 48 new clips use a virtual frame clock with the same prefix schedule, no latency or resource claims. Both use real inference. The new set crosses 12 contrasts with two alternatives and two familiar synthetic voices. Both members share a template. Word credit requires the intended token and absence of its partner. Pair credit requires both alternatives right for one voice. Canvas and Excalibur are outside the catalog. A wrong parsed app on these or another contrast counts as a destination error. The earlier 32 clips have already been evaluated in past work. Only the new pairs are held out here.
