# Incremental launch benchmark protocol

[Results](README.md) · [Recorded events](results.json) · [Fixture labels and hashes](clips.json)

## Reproduce

Run these commands in this directory. Scoring only requires the Python standard library and the checkout including the worker. Use Python without optimization so the checks run.

```bash
python3 -B test_incremental.py
python3 -B analyze.py
python3 -B analyze.py --verbose
```

For new timings, follow the [shared setup](../README.md#shared-setup) in the parent directory through setting `tiny`, a fresh `root`, and `tts` with the two Piper voices and the Linux synthesis environment. Skip the original `fixtures.py` and all other model downloads. Return to this directory and use Bash under WSL x64 with the same variables. The alignment wheels go in a scratch directory.

```bash
set -euo pipefail
align=$(mktemp -d)
sed -n 's/^    \([^ ]*==.*--hash=.*\)/\1/p' generate.py > "$align/requirements.txt"
"$tts/env/bin/python" -IB -m pip install --only-binary=:all: --no-deps --require-hashes \
    --target "$align" -r "$align/requirements.txt"
work="$root/incremental"
PYTHONPATH="$align" "$tts/env/bin/python" -B generate.py "$tts" "$work/audio" "$work/clips.json"
cmp clips.json "$work/clips.json"
"$tiny/venv/Scripts/python.exe" -IB -X utf8 "$(wslpath -w "$PWD/replay.py")" "$(wslpath -w "$work")"
python3 -B analyze.py --raw "$work" --save "$work/results.json"
```

The generator checks both model and config hashes in [voices.sha256](../voices.sha256). Before starting the workers, the launcher verifies the exact WAV set and SHA-256 of each clip, model, tokenizer and VAD file against the manifest and [Tiny setup](../../moonshine/setup.py). The child receives paths to audio, no reference text or per-clip terms. The scorer checks that scheduled lengths, final endpoint frames and hashes of final audio segments agree, then reconstructs the mock decisions from the recorded text in time order. Each run writes a new JSONL file in scratch. The combined trace keeps every hypothesis, action and per-clip resource reading. Regeneration can differ across synthesis environments. Investigate any hash mismatch before comparing results.

## Conditions

- Native Windows x64, Ryzen 7 7435HS, 16 logical processors. Python 3.13.13, ONNX Runtime 1.23.2 CPU provider, NumPy 2.2.6 and tokenizers 0.22.2. The read-only [Tomo worker](../../moonshine/worker.py) at `c293b8c` supplies int8 Moonshine Tiny English, two intra-op threads, one inter-op thread and disabled intra-op spinning. All passes use its same 24 built-in terms. Chrome and Excel are extra parser destinations only.
- The [24 scripts](phrases.json) were synthesized as whole utterances with Piper 1.9.2 and seed 42, once each with en_GB northern English male medium and en_US LJSpeech medium. No splicing or inserted pauses. The generator uses Piper phoneme durations from the same synthesis pass to estimate the end of each app name. A correction uses the corrected target for timing. Speech end is the end of the last 10 ms block above −40 dBFS RMS. Neither boundary is hand-aligned.
- One fresh process per cadence, in order final-only, 400 ms, 800 ms. Each loads both models once, processes 10 seconds of silence and replays 48 clips in file order, GB then US. Silero state and action history reset per clip. The harness feeds 100 ms mono 16 kHz PCM16 frames at wall-clock speed through JSON and base64 decoding, including one second of trailing zeros plus frame rounding. Each frame waits until all of its samples could have arrived. The regular hands-free endpoint waits for at least 500 ms of detected silence in 32 ms windows.
- When speech is active, the first prefix check is due at 800 ms of buffered audio including pre-roll. Later checks are due every 400 or 800 ms through the 3,200 ms check. A check runs on the next available frame, skipping if the silence counter has reached 200 ms or processing is already 100 ms behind. Each decodes the entire buffered prefix with 500 ms of instantaneous zero padding, retaining initial words such as “do not.” The worker still performs the regular final decode. Prefix results do not feed back into ASR. Checks continue after a decision, so all three policies see identical updates within a cadence.
- The [parser](intent.py) accepts a known exact name after open, launch or start, optionally preceded by please. It checks continuation, correction and cancellation words. It cannot generally infer intent, determine authorization or handle arbitrary qualifiers. Eager accepts the first match. Linked also requires “and” or “then.” Stable additionally requires the same parsed destination on the immediately preceding update, which may have lacked that link. A partial can only initiate the first launch. All rules accept a valid final, suppress a repeated app and log a changed final destination without erasing earlier actions. The baseline uses this same parser on final text only. No action leaves memory.
- Working targets were under 3% mean worker CPU across all 16 logical processors, 500 MB peak working set and 300 ms p95 added final latency. CPU is summed process time divided by summed replay wall time and 16, including pacing, VAD, inference and parsing. Speech replay includes clip padding and pauses. Silence is separate and CPU time granularity can yield a displayed zero. Peak is process lifetime peak working set in decimal MB. Startup includes process launch, imports and model construction. Load covers recognizer and VAD construction only. These are process-cold timings with uncontrolled OS caches. Audio staging, frame encoding, disk output, host IPC, desktop work and other processes are outside the replay cost.
- Added latency runs from the scheduled frame that triggers the endpoint to parsed final text. End-to-final also includes endpointing. Decision time uses the monotonic clock immediately after parsing, relative to the estimated end of the target name. Lead is speech end minus decision time. To test visibility with an assumed extra delay, require lead strictly above that delay. These are simulated budgets for everything after the decision. Percentiles use nearest rank, medians average the middle pair when needed. The benchmarks do not measure screen changes, OS app startup, model planning, drawing, speech capture or impact on a busy foreground application.
