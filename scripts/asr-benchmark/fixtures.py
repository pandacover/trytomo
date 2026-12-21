"""Stage the 128 development clips or regenerate them, then render 14 new clips."""
import hashlib
from pathlib import Path
import shutil
import sys
import wave

import numpy as np
import onnxruntime as ort
from piper_tts import PiperVoice, SynthesisConfig
import soxr

HERE = Path(__file__).resolve().parent
VOICES = ["en_US-ljspeech-medium", "en_GB-northern_english_male-medium"]


def render(voice, text, path):
    parts = voice.synthesize(text, SynthesisConfig(volume=0.85))
    audio = np.concatenate([part.audio_float_array for part in parts])
    samples = soxr.resample(audio, voice.config.sample_rate, 16000, quality="HQ")
    pcm = np.round(samples * 32767).clip(-32768, 32767).astype("<i2")
    assert np.isfinite(samples).all() and np.max(np.abs(pcm)) > 500
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        out.writeframes(pcm.tobytes())


def main(source, dest):
    prompts = (HERE / "prompts.txt").read_text().splitlines()
    assert len(set(prompts)) == len(prompts) == 71
    dest.mkdir(parents=True, exist_ok=True)
    for line in (HERE / "voices.sha256").read_text().splitlines():
        digest, name = line.split()
        assert hashlib.sha256((source / name).read_bytes()).hexdigest() == digest
    for name in VOICES:
        for start, stop in [(0, 64), (64, 71)]:
            cached = [source / f"{name}-{i:02}.wav" for i in range(start, stop)]
            if start == 0 and all(path.is_file() for path in cached):
                for path in cached:
                    shutil.copyfile(path, dest / path.name)
                continue
            ort.set_seed(42)
            voice = PiperVoice.load(str(source / (name + ".onnx")))
            for index in range(start, stop):
                filename = f"{name}-{index:02}.wav"
                render(voice, prompts[index], dest / filename)


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
