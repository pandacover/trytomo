# Reproduce the local recognition and recovery trials

[Results](README.md) · [Original 400 ms method](../incremental/protocol.md)

## Score the saved data

Run from this directory in the WSL checkout using the Python standard library. The scorer reads reference terms from the unchanged worker. Keep assertions enabled.

```bash
python3 -B -m unittest discover
python3 -B evaluate.py
python3 -B evaluate.py --dataset new
python3 -B evaluate.py --dataset prior
python3 -B evaluate.py --verbose
for ms in 0 150 300 600; do python3 -B evaluate.py --delay "$ms"; done
python3 -B evaluate.py --wait-final
python3 -B regression.py
```

For the separate policy CPU check, run `overhead.py` with Windows Python on the saved results. It reports the median of five batches of 50 passes over all 80 clips using process CPU time.

The first five rows following the two cost records are the control and four requested experiments. The last three isolate pairwise interactions on the same predictions. The optional final-only reveal is a separate exploratory policy check. With `--verbose`, each case includes preparation, approval, simulated visibility and withdrawal timestamps. Time is in milliseconds from clip start. Distributions are median, nearest-rank p95 and maximum.

## Replay the audio

Use the [shared WSL setup](../README.md#shared-setup) to set `tiny`, `tts` and a fresh `root` in Windows scratch, create the 142 original WAVs and verify them. Use the existing read-only Windows installation of Tiny at worker revision `c293b8c`. No other ASR engines are required. In [the previous protocol](../incremental/protocol.md#reproduce), run the synthesis steps through `cmp` to create the 48 prior clips and set `align`. Then run the following from this directory in Bash. Do not overlap performance runs.

```bash
set -euo pipefail
work="$root/accuracy"
PYTHONPATH="$align" "$tts/env/bin/python" -B generate.py "$tts" "$work/audio" "$work/clips.json" "$work/cues.json"
cmp clips.json "$work/clips.json"
cmp cues.json "$work/cues.json"
winpy="$tiny/venv/Scripts/python.exe"
"$winpy" -IB -X utf8 "$(wslpath -w "$PWD/measure.py")" "$(wslpath -w "$root")"
python3 -B evaluate.py --raw "$work" --save "$work/results.json"
"$winpy" -IB -X utf8 "$(wslpath -w "$PWD/regression.py")" --root "$(wslpath -w "$root")" --save "$(wslpath -w "$work/regression.json")"
```

The [generator](generate.py) verifies voice files, rerenders the prior 48 in memory and checks their exact bytes and labels. It creates 32 new synthetic recordings using the same seed, voices and synthesis stack. The [native harness](measure.py) verifies every WAV and the Tiny model, VAD and tokenizer hashes before launching fresh Windows processes in sequence. It only passes audio paths and the decoder choice to the children. The text labels and phoneme timings are for scoring. The [scorer](evaluate.py) checks paired frame schedules, endpoint segment hashes, parser outputs and exact replication of the prior 48 static transcripts including partials. An assertion failure warrants checking for input, timing or environment drift. The [regression replay](regression.py) verifies the 142 original WAVs and model files and checks segment identity and exact reproduction of the original static finals.

## What each experiment changes

- **Control.** The previous linked rule on top of the unchanged Tiny int8 worker. A launch verb and known exact app name followed by “and” or “then” can initiate one early launch. A final can add a different destination. The parser uses the 24 built-in terms plus Excel and Chrome. The production hands-free path still requires a committed turn.
- **[Context](contextual.py).** In the worker's greedy decoder, raise the next app token's score by 3.5 at onset and 5.5 during a matching continuation after open, start or launch, using the 26 parser names. This replaces the ordinary 1.5 and 3.5 adjustments there for existing hints. The two additional destinations only enter decoding in this context. Keep the regular built-in bias elsewhere. This tests a single launch context and fixed strengths. No screen, user profile, reference phrase or personalized vocabulary is supplied.
- **[Phonetics](phonetic.py).** After recognition, look only at a possible initial app name. Compare up to four words with the fixed catalog using normalized edit similarity, weighted 65% for a consonant-based phonetic representation and 35% for spelling. Require 0.80 similarity and 0.15 advantage over the runner-up. Protect known names, incomplete prefixes, qualifiers and interruption words. These fixed heuristic scores are not calibrated acoustic probabilities. Score the resulting transcript with the original linked rule. Preserve raw hypotheses in the data.
- **[Speculation and recovery](policy.py).** Prepare on the first parsed destination. Require a link and agreement on the immediately preceding update to reveal before the final. Withdraw unconfirmed preparation on a lost match. After approval, withdraw on a conflicting name, explicit interruption or disagreement in the final. Latch interruption words for the rest of the turn and allow an explicit corrected destination at final. A second launch verb ending in “instead” also signals a correction. No cue labels inform this rule. This bundles stability, cancellation and simulated restoration of previous focus. It cannot make a launched process, network request, document edit or other side effect disappear.
- **Combined.** Apply context during recognition, phonetics to its output, then speculative preparation and recovery. All other decoder and policy combinations can be rescored on the recorded data without new inference.

## Timing and limits

Two Windows x64 processes replayed the same 80 clips at wall-clock speed, static first, then context. Each ran 10 seconds of silence and the 48 prior and 32 new clips in that order, GB then US within each set. See the [400 ms method](../incremental/protocol.md#conditions) for hardware, dependencies, CPU definition, input padding, endpointing, VAD state resets, recording boundaries and the 3.2 second cap on partial checks. A late cue may therefore only be recognized at final. Cue intervals come from Piper phoneme durations for the first withdrawal word or both words of “never mind.” The last phoneme can end up to 114 ms past the RMS speech-end estimate.

Both processes include the original parser and the phonetic matcher, timed separately on each update. Each policy uses the corresponding parse-ready timestamp. CPU and peak working set cover each shared recognition process. Policy decisions are then simulated in time order. The measured resource costs exclude that offline simulation, actual app preparation and launches, host IPC, logging, model planning and focus changes. No microphone, desktop, real input or network recognition was used.

With assumed preparation duration D, a visible effect occurs at the later of approval and preparation start plus D, unless withdrawn by then. Linked policies start preparation on approval. Speculative policies may start earlier. Recovery is instantaneous in the simulation once requested. A clean direct hit requires exactly one visible app, still retained at the end, with approval at or after the estimated end of its name. An early hit additionally requires visibility before speech ends. An unwanted start is a clip with at least one visible app differing from the eventual target, even if withdrawn. The prior destination in a correction can be reasonable at the time. Retained means still present in the simulated launch history without withdrawal, regardless of focus. A recovered correction ends with only the corrected destination. A cancellation can succeed by withholding everything. Neither an empty correction nor restoring focus alone gets credit for choosing the replacement.
