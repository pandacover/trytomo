"""Render continuous compound utterances and extract timings from the same synthesis pass.

Use the pinned Piper environment plus these PyPI wheels (WSL x64 Python 3.13).
    onnx==1.20.1 --hash=sha256:9336b6b8e6efcf5c490a845f6afd7e041c89a56199aeda384ed7d58fb953b080
    ml_dtypes==0.5.4 --hash=sha256:533ce891ba774eabf607172254f2e7260ba5f57bdd64030c9a4fcfbd99815d0d
    typing_extensions==4.15.0 --hash=sha256:f0fa19c6845758ab08074a0cfa8b7aecb71c999ca73d62883bc25cc018c4e548
"""
import hashlib
import json
from pathlib import Path
import sys
import wave

import numpy as np
import onnxruntime as ort
from piper_tts import PiperVoice, SynthesisConfig
import soxr

HERE = Path(__file__).resolve().parent


def boundary(voice, chunk, text, name):
    if not name:
        return None
    # Count spoken words up to and including the target. Align those words in
    # the full synthesis so punctuation, pauses and following speech are intact.
    prefix = text[:text.index(name) + len(name)]
    phonemes, = voice.phonemize(prefix)
    spaces = phonemes.count(" ")
    samples = 0
    for part in chunk.phoneme_alignments:
        if not spaces and part.phoneme in (" ", ",", "."):
            return round(samples * 1000 / chunk.sample_rate)
        if part.phoneme == " ":
            spaces -= 1
        samples += int(part.num_samples)
    raise ValueError(f"Could not locate {prefix!r}")


def render(voice, row, path):
    chunk, = voice.synthesize(row["text"], SynthesisConfig(volume=0.85), include_alignments=True)
    assert sum(p.num_samples for p in chunk.phoneme_alignments) == len(chunk.audio_float_array)
    samples = soxr.resample(chunk.audio_float_array, chunk.sample_rate, 16000, quality="HQ")
    pcm = np.round(samples * 32767).clip(-32768, 32767).astype("<i2")
    assert np.isfinite(samples).all() and np.max(np.abs(pcm)) > 500
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        out.writeframes(pcm.tobytes())
    audio = pcm.astype(np.float32) / 32768
    blocks = np.pad(audio, (0, -len(audio) % 160)).reshape(-1, 160)
    end = (int(np.flatnonzero((blocks ** 2).mean(axis=1) > 1e-4)[-1]) + 1) * 10
    first = boundary(voice, chunk, row["text"], row["first"])
    target = boundary(voice, chunk, row["text"], row["target"])
    assert first is None or 0 < first <= end
    assert target is None or first <= target <= end
    return dict(file=path.name, sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                boundary_ms=first, target_ms=target, end_ms=end)


def main(source, dest, manifest):
    rows = json.loads((HERE / "phrases.json").read_text())
    dest.mkdir(parents=True, exist_ok=True)
    for line in (HERE.parent / "voices.sha256").read_text().splitlines():
        digest, name = line.split()
        assert hashlib.sha256((source / name).read_bytes()).hexdigest() == digest
    clips = []
    for name in ["en_GB-northern_english_male-medium", "en_US-ljspeech-medium"]:
        ort.set_seed(42)
        voice = PiperVoice.load(source / f"{name}.onnx", include_alignments=True)
        for i, row in enumerate(rows):
            result = render(voice, row, dest / f"{name}-{i:02}.wav")
            clips.append(dict(voice=name, **row, **result))
            print(result["file"], result["boundary_ms"], result["target_ms"], result["end_ms"], flush=True)
    manifest.write_text(json.dumps(clips, indent=2) + "\n")


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
