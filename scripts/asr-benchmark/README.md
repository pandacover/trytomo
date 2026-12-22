# Windows local English ASR benchmark

[Original comparison](report.md) · [Original data](results.json) · [Streaming comparison](streaming.md) · [Streaming data](streaming.json) · [Acting while the user speaks](incremental/README.md) · [App recognition and recovery](accuracy/README.md) · [Local Parakeet and Tiny](parakeet/README.md) · [App indexing](app-index/README.md) · [Direct launch](direct/README.md)

This is an offline benchmark of hands-free recognition, including tentative and final transcripts. Only setup fetches files. No desktop, microphone, playback, host, services, private examples or product settings are involved.

## Shared setup

Score the original comparison from this directory with `python3 -B score.py`. For the new engines, see [Streaming comparison](#streaming-comparison). This only needs the Python standard library. Use a checkout with the [worker](../moonshine/worker.py) at `c293b8c` (SHA-256 `b0d2b6f160b7442676dfc6ebdd82aa22ec185ffee5eb345a381af344a14667e0`) and the benchmark directory added. The worker supplies the vocabulary and the exact segmentation and decoding implementation.

For inference we used WSL on Windows x64 with the existing Windows [Tiny installation](../moonshine/setup.py) read-only. Run the following in Bash from this directory. Use a fresh scratch directory outside both checkouts. Adjust the home path as needed. Use Python 3.11+ for the original fetchers and WSL x64 CPython 3.13 for Zipformer.

```bash
set -euo pipefail
home_win=$(wslpath -u "$(py.exe -3.13 -IB -c 'from pathlib import Path; print(Path.home())' | tr -d '\r')")
tiny="$home_win/.tomo/moonshine"
root=$(mktemp -d "$home_win/AppData/Local/Temp/tomo-asr-XXXXXXXX")
```

For a machine with the original synthesis artifacts, reuse the two Piper voices, their configs and the 128 checked WAV files. Otherwise create these prerequisites in a disposable WSL directory. The synthesis environment here used Linux Python 3.13.5. Use the following setup only if the cached files are missing.

```bash
tts=$(mktemp -d)
python3.13 -m venv "$tts/env"
"$tts/env/bin/python" -m pip install --only-binary=:all: -r piper-requirements.txt
url=https://huggingface.co/rhasspy/piper-voices/resolve/c6f97394e50f7b497d4c739188a49a0f1b532767/en
for id in en_US-ljspeech-medium en_GB-northern_english_male-medium; do
  for suffix in onnx onnx.json; do
    curl -fsSL "$url/${id//-/\/}/$id.$suffix" -o "$tts/$id.$suffix"
  done
done
```

Set `tts=/tmp/moon-test/tts` for the cached case. For either case, finish staging audio before choosing a comparison.

```bash
"$tts/env/bin/python" -B fixtures.py "$tts" "$root/audio"
checks="$PWD/audio.sha256"
(cd "$root/audio" && sha256sum --check --quiet "$checks")
```

## Streaming comparison

Re-score the included results with the standard library alone.

```bash
python3 -B score.py --results streaming.json --arms tiny zipformer tinystream zipflush
```

To repeat inference, use the shared setup above. The [Zipformer fetcher](zipformer/fetch.py) uses WSL x64 CPython 3.13 to export a vocabulary from the pinned SentencePiece model. It extracts Windows bindings into scratch storage. The [Moonshine fetcher](stream/fetch.py) only pulls the selected size. The two Zipformer configurations use the same weights. The second adds 660 ms of zero padding inside finalization.

```bash
"$tts/env/bin/python" -IB zipformer/fetch.py "$root"
python3 stream/fetch.py "$root" --tiny
out="$root/streaming-results"
"$tiny/venv/Scripts/python.exe" -IB -X utf8 "$(wslpath -w "$PWD/run.py")" "$(wslpath -w "$root")" tiny zipformer tinystream zipflush --output "$(wslpath -w "$out")"
python3 -B score.py --raw "$out" --arms tiny zipformer tinystream zipflush --save "$out/streaming.json"
```

## Original comparison

After the shared setup, run the following for the earlier Tiny, Base, Small Streaming and Whisper comparison.

```bash
python3 base/fetch.py "$root" "$tiny/models"
python3 stream/fetch.py "$root"
python3 whisper/fetch.py "$root"
"$tiny/venv/Scripts/python.exe" -IB -X utf8 "$(wslpath -w "$PWD/run.py")" "$(wslpath -w "$root")"
"$tiny/venv/Scripts/python.exe" -IB -X utf8 "$(wslpath -w "$PWD/run.py")" "$(wslpath -w "$root")" whisper --repeat
python3 -B score.py --raw "$root" --save "$root/results.json"
```

`fixtures.py` verifies the voice hashes, then renders batches of 64 and seven prompts per voice with seed 42 reset for each batch. All 64 WAVs for a voice should be present together or regenerated together. A different runtime or machine may synthesize different PCM. A hash mismatch prevents a matched comparison. Each run verifies the Tiny installation against its setup pins and all 142 WAV hashes before launching the first model. The fetchers pin sources, versions and hashes for [Base](base/fetch.py), [Small Streaming](stream/fetch.py) and [Whisper](whisper/fetch.py). The Windows runtime needs AVX2 for the selected whisper.cpp CPU DLL.

`run.py` accepts model names after the scratch path to select a subset. Re-running a model replaces its scratch JSONL files. The parent launches a fresh Windows process per configuration with isolated Python imports and bytecode writes disabled. Only the shared-vocabulary passes include paced timing. The additional `whisper5` run uses the same files as `whisper` and a shorter encoder context with vocabulary only. Raw unpaced frame times are diagnostic and excluded from the report. The scorer verifies that each model reached one endpoint per clip and the float32 segment hashes agree before exporting compact evidence. Empty recognitions are retained as errors.

Run `python -IB test_benchmark.py` with the Tiny dependencies to check word scoring, control matching and sample-for-sample streaming delivery through pre-roll and consecutive endpoints. This test uses a simulated detector and no model weights.
