# Local Parakeet and Tiny screen

This is a short headless feasibility check. No product changes. It reuses the verified [beam fixtures and worker](../beam/protocol.md), [Windows CPU sherpa-onnx 2.0.4 bindings](../zipformer/fetch.py), phonetic matcher and fixed app catalog. The extra model is NVIDIA and Suno's [Parakeet TDT-CTC 110M](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), with the transducer branch exported and quantized to int8 by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models). The public archive SHA-256 came from GitHub's release API. No training or model changes in this experiment.

## Reproduction

From this directory run `python3 -B check.py` to rescore saved data. For inference set up the [beam protocol](../beam/protocol.md) through fixture creation with the same WSL Bash variables and Windows Tiny installation. Stage the Python package from the two pinned Windows wheels in the [Zipformer fetcher](../zipformer/fetch.py) under `$root/zipformer`. No Zipformer weights are used. In this run the bindings were already staged.

```bash
set -euo pipefail
work=$(mktemp -d "$root/parakeet-XXXXXX")
model=sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8
curl -fsSL "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/$model.tar.bz2" -o "$work/model.tar.bz2"
(cd "$work" && echo 'f628312e9fdf8686374cb01a69425c41732529d540860311f16f37cbc32cfe9b  model.tar.bz2' | sha256sum -c -)
python3 - "$work" <<'PY'
from pathlib import Path
import sys, tarfile
folder = Path(sys.argv[1])
with tarfile.open(folder/'model.tar.bz2') as tf:
    for item in tf:
        if item.isfile() and item.name.endswith(('int8.onnx','tokens.txt')):
            (folder / Path(item.name).name).write_bytes(tf.extractfile(item).read())
PY
PYTHONPATH="$align" "$tts/env/bin/python" -B fresh.py "$tts" "$work/fresh" "$work/fresh.json"
cmp fresh.json "$work/fresh.json"
command=("$tiny/venv/Scripts/python.exe" -IB -X utf8 "$(wslpath -w "$PWD/probe.py")" "$(wslpath -w "$PWD/..")" "$(wslpath -w "$work")")
"${command[@]}"
"${command[@]}" --pace
"${command[@]}" --routed
"${command[@]}" --fresh
python3 -B check.py "$work"
```

Each Windows process verifies model and prior clip hashes. The scorer checks final audio segment identity across all 270 prior clips, reproduces transcript selection, and verifies model inputs and outputs on the paced subset. The scorer checks the fresh audio hashes separately. Fresh recordings have the same two Piper voices and new scripts. The old sets informed the selection rule. Treat all improvements as exploratory.

## Workloads

- Unpaced accuracy reuses 80 compound and challenge clips, 48 earlier contrast clips and 142 separate commands. Parakeet uses two Windows CPU threads and greedy decoding without hints. Tiny uses previously saved beam-2 first choices, launch vocabulary and greedy 400 ms prefixes. Both outputs use the same phonetic matcher. Single-command trials have no partials.
- The combination takes Parakeet when it parses as a known app followed by “and” or “then.” Otherwise it uses Tiny. If Parakeet lacks a parsed destination, the two most recent Tiny partials can fill a short unknown name between a launch verb and a conjunction when they agree on the app and the latest has a link. This could overwrite a valid unfamiliar name. This rule chooses a transcript only. It has no authority to launch anything.
- Two sequential native Windows x64 runs share the same subset of 24 clips, both voices for prompt IDs 0, 2, 5, 8, 12, 14, 17, 18, 22, 24, 28 and 34. Both first process 10 seconds of silence, use the original Silero endpoint and run contextual Tiny checks every 400 ms while speech is active. One runs Parakeet alone at the endpoint. The other runs Parakeet and Tiny beam 2 concurrently per final inside one process, including the selection rule. Timing includes an extra matcher pass for instrumentation. No audio leaves the machine.
- CPU is process time divided by paced wall time and 16 logical processors. Peak is lifetime Windows working set in decimal MB. Added latency starts at the scheduled endpoint frame. Speech end uses the previous RMS boundary. Timings are one pass per variant, with 92 seconds per speech run including padding. CPU excludes desktop work. The fresh 32-clip run uses simulated frame scheduling for accuracy only. No test measured eight-hour operation, microphone accuracy or desktop responsiveness under load.
