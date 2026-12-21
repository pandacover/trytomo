"""Exercise the worker's actual pipe on new app names and non-launch controls."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
import onnxruntime as ort
from piper_tts import PiperVoice
import soxr

from check import APPS, HERE, beam

NEW = ["Firefox", "Zoom", "Spotify", "Discord", "Visual Studio Code", "Microsoft Teams",
       "TextEdit", "PowerPoint", "Freeform", "Outlook", "Google Chrome", "Adobe Photoshop"]
OTHER = ["Open Signal.", "Launch Safari.", "Open the door.", "Start the timer.",
         "Type open Firefox.", "Don't open Zoom.", "Pause.", "Stop."]


def clips(source):
    for line in (HERE.parent / "voices.sha256").read_text().splitlines():
        digest, name = line.split()
        assert hashlib.sha256((source / name).read_bytes()).hexdigest() == digest
    assert set(NEW) <= set(APPS) and not set(NEW).intersection(beam.NAMES)
    for voice in ["en_GB-northern_english_male-medium", "en_US-ljspeech-medium"]:
        ort.set_seed(42)
        synth = PiperVoice.load(source / f"{voice}.onnx")
        for i, name in enumerate(NEW + OTHER):
            target = name if i < len(NEW) else None
            verb = ["Open", "Launch", "Please start"][i % 3]
            text = f"{verb} {target}." if target else name
            chunk, = synth.synthesize(text)
            samples = soxr.resample(chunk.audio_float_array, chunk.sample_rate, 16000, quality="HQ")
            pcm = np.round(samples * 32767).clip(-32768, 32767).astype("<i2").tobytes() + bytes(64000)
            yield dict(voice=voice, text=text, target=target, sha256=hashlib.sha256(pcm).hexdigest()), pcm


def replay(data, apps, command):
    messages = [dict(continuous=True, apps=apps, keyterms=[])]
    for _, pcm in data:
        messages.append(dict(audio=base64.b64encode(pcm).decode()))
    raw = subprocess.check_output(command, input="".join(json.dumps(m) + "\n" for m in messages).encode())
    ready, *events = map(json.loads, raw.splitlines())
    assert ready == {"ready": True}
    finals = []
    for event in events:
        if "final" in event:
            finals.append(event["final"])
        else:
            assert event == {"ack": True} and len(finals) <= 1
            yield finals[0] if finals else ""
            finals.clear()
    assert not finals


if __name__ == "__main__":
    data = list(clips(Path(sys.argv[1])))
    for arm, apps in [("baseline", []), ("indexed", APPS)]:
        for (row, _), text in zip(data, replay(data, apps, sys.argv[3:]), strict=True):
            row[arm] = text
    with Path(sys.argv[2]).open("x") as out:
        json.dump([row for row, _ in data], out, indent=2)
        out.write("\n")
