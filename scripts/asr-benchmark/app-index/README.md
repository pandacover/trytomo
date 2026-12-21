# Local launch vocabulary from a synthetic app index

The Windows x64 CPU test compares the shipping Moonshine Tiny int8 greedy decoder with the same decoder plus a fixed [49-name sample index](check.py). Both keep the 24 built-in terms. Neither uses external hints, beam search, spelling repair or model calls. Indexed names compete for the next token only at the start of a launch request. All inference uses the same audio per pair. Nothing was opened and no actual app inventory was read.

## New names

[Forty additional clips](extra.json) exercised the actual worker pipe. Two Piper voices spoke 12 requests for names outside the built-in vocabulary, two requests for unindexed apps and six other controls each. The 49 names were fixed before generating those clips. The sample deliberately includes installed targets. It measures the benefit when discovery succeeds, with no estimate of how often a real OS supplies the right names.

| Normalized exact commands | Ordinary Tiny | Indexed Tiny |
| --- | ---: | ---: |
| New app requests | 13/24 | 19/24 |
| Same, ignoring spaces as well | 15/24 | 20/24 |
| Unindexed requests and other controls | 14/16 | 13/16 |

The stricter score ignores case and punctuation but distinguishes TextEdit from “text edit.” Both arms missed both Zoom requests and one standalone “pause.” The index changed one correct “Launch Safari” to “Launch Sifari.” No control gained a spurious indexed destination. One Firefox request was incorrect in both arms. The small synthetic set does not establish reliability on a user's voice.

## Earlier fixtures

[Paired traces](results.json) cover 270 prior clips with matching endpoint segment hashes. App recall here requires a whole-word target name in the final text. It does not check that an action was appropriate or that an app actually launched.

| Synthetic set | Exact, ordinary | Exact, indexed | Direct app names, ordinary → indexed | Direct Excalidraw, ordinary → indexed |
| --- | ---: | ---: | ---: | ---: |
| 80 commands and challenges | 41 | 44 | 27 → 30 of 40 | 7 → 10 of 16 |
| 48 contrast clips | 21 | 23 | 22 → 28 of 44 | 8 → 12 of 20 |
| 142 individual commands | 94 | 95 | — | 5 → 6 of 16 across all mentions |

No new false Excalidraw mentions. Both arms missed two isolated pauses in the individual commands and confused FigJam with Figma on one contrast clip. For the original drawing request the index recovered the missing app on the GB voice. Both voices still produced “cap” for “cat.” These are unpaced accuracy checks. They measure neither resource budgets nor early action timing.

## Reproduce

Run `python3 -B check.py` here to rescore both archives with the standard library. For inference use the [beam fixture setup](../beam/protocol.md) through WAV generation, the current [local worker](../../moonshine/worker.py), and its existing native Windows Python installation. From WSL in this directory run the following with the same variables. The first pass verifies model and fixture hashes. The second verifies both voice hashes, synthesizes the new clips in memory and runs each arm in a separate local worker process with a two-second silence tail per clip.

```bash
set -euo pipefail
out=$(mktemp -d)
winpy="$tiny/venv/Scripts/python.exe"
"$winpy" -IB -X utf8 "$(wslpath -w "$PWD/check.py")" "$(wslpath -w "$root")" "$(wslpath -w "$out/results.json")"
PYTHONPATH="$align" "$tts/env/bin/python" -B extra.py "$tts" "$out/extra.json" "$winpy" -IB -X utf8 "$(wslpath -w "$PWD/../../moonshine/worker.py")" "$(wslpath -w "$tiny/models")"
python3 -B - "$out" <<'PY'
from check import HERE, Path, beam, sys
for name in ("results.json", "extra.json"):
    assert beam.read(HERE / name) == beam.read(Path(sys.argv[1]) / name)
PY
```
