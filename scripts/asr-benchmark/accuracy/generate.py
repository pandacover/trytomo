"""Generate 32 held-out clips and time cues on both sets using the incremental Piper environment.

Usage: python -B generate.py TTS_DIRECTORY WAV_DIRECTORY MANIFEST_PATH CUES_PATH
Only the new audio is written. The previous clips are regenerated in memory and
checked against their original hashes before their cue times can be used.
"""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
import wave

import numpy as np
import onnxruntime as ort
from piper_tts import PiperVoice, SynthesisConfig
import soxr

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from incremental.generate import boundary


def cue_times(chunk, row):
    if row["group"] not in {"cancel", "correction"}:
        return {}
    # In these scripts every cue starts immediately after the first comma.
    # Time the first withdrawal word, or both words in "never mind".
    suffix = row["text"].split(", ", 1)[1]
    cue = "never mind" if suffix.startswith("never mind") else suffix.split()[0].strip(",.")
    assert cue in {"never mind", "no", "actually", "wait", "cancel", "stop", "pause"}
    parts = chunk.phoneme_alignments
    index = next(i for i, p in enumerate(parts) if p.phoneme == ",") + 1
    while parts[index].phoneme == " ":
        index += 1
    start = sum(int(p.num_samples) for p in parts[:index])
    end = start
    spaces = cue.count(" ")
    for part in parts[index:]:
        if part.phoneme in {",", ".", "$"} or (part.phoneme == " " and not spaces):
            break
        if part.phoneme == " ":
            spaces -= 1
        end += int(part.num_samples)
    assert start < end and not spaces
    return dict(cue=cue, cue_start_ms=round(start * 1000 / chunk.sample_rate),
                cue_end_ms=round(end * 1000 / chunk.sample_rate))


def render(voice, row, name):
    chunk, = voice.synthesize(row["text"], SynthesisConfig(volume=0.85), include_alignments=True)
    assert sum(p.num_samples for p in chunk.phoneme_alignments) == len(chunk.audio_float_array)
    samples = soxr.resample(chunk.audio_float_array, chunk.sample_rate, 16000, quality="HQ")
    pcm = np.round(samples * 32767).clip(-32768, 32767).astype("<i2")
    assert np.isfinite(samples).all() and np.max(np.abs(pcm)) > 500
    buf = BytesIO()
    with wave.open(buf, "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        out.writeframes(pcm.tobytes())
    wav = buf.getvalue()
    audio = pcm.astype(np.float32) / 32768
    blocks = np.pad(audio, (0, -len(audio) % 160)).reshape(-1, 160)
    end = (int(np.flatnonzero((blocks ** 2).mean(axis=1) > 1e-4)[-1]) + 1) * 10
    first = boundary(voice, chunk, row["text"], row["first"])
    target = boundary(voice, chunk, row["text"], row["target"])
    assert first is None or 0 < first <= end
    assert target is None or first <= target <= end
    timing = cue_times(chunk, row)
    if timing:
        assert first < timing["cue_start_ms"] < timing["cue_end_ms"]
        assert target is None or timing["cue_end_ms"] < target
    return wav, dict(file=name, sha256=sha256(wav).hexdigest(),
                     boundary_ms=first, target_ms=target, end_ms=end), timing


def main(source, dest, manifest, cues_path):
    prior = HERE.parent / "incremental"
    originals = {r["file"]: r for r in json.loads((prior / "clips.json").read_text())}
    dest.mkdir(parents=True, exist_ok=True)
    for line in (HERE.parent / "voices.sha256").read_text().splitlines():
        digest, name = line.split()
        assert sha256((source / name).read_bytes()).hexdigest() == digest
    clips, cues = [], {}
    for directory, offset in [(prior, 0), (HERE, 24)]:
        rows = json.loads((directory / "phrases.json").read_text())
        for voice_name in ["en_GB-northern_english_male-medium", "en_US-ljspeech-medium"]:
            ort.set_seed(42)
            voice = PiperVoice.load(source / f"{voice_name}.onnx", include_alignments=True)
            for i, row in enumerate(rows, offset):
                name = f"{voice_name}-{i:02}.wav"
                wav, result, timing = render(voice, row, name)
                item = dict(voice=voice_name, **row, **result)
                if directory == prior:
                    assert originals.pop(name) == item, name
                    if timing:
                        cues[name] = timing
                else:
                    (dest / name).write_bytes(wav)
                    clips.append(dict(**item, **timing))
    assert not originals and len(cues) == 16 and len(clips) == 32
    manifest.write_text(json.dumps(clips, indent=2) + "\n")
    cues_path.write_text(json.dumps(cues, indent=2) + "\n")


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
