"""Generate held-out matched contrasts using the incremental Piper environment.

Usage: python -B pairs.py TTS_DIRECTORY WAV_DIRECTORY MANIFEST_PATH
"""
from hashlib import sha256
import json
from pathlib import Path
import sys

import onnxruntime as ort
from piper_tts import PiperVoice

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from incremental.generate import render

# Both alternatives fit the same request. The decoder sees only audio.
# A missing fixed destination means the contrast is the destination itself.
PAIRS = [
    ("cat", "Excalidraw", "Please open Excalidraw and draw a {} on the left.", "cat", "cap"),
    ("cat", "Excalidraw", "Start Excalidraw then sketch a small {}.", "cat", "cap"),
    ("cat", "Figma", "Launch Figma and add a picture of a {}.", "cat", "cap"),
    ("cat", "Canva", "Open Canva and put a {} in the corner.", "cat", "cap"),
    ("noun", "Excalidraw", "Open Excalidraw and draw a {} beside the tree.", "boat", "goat"),
    ("noun", "Figma", "Start Figma and make the {} larger.", "pin", "pen"),
    ("noun", "Canva", "Launch Canva then add a black {}.", "coat", "goat"),
    ("noun", "Excalidraw", "Please launch Excalidraw and draw a {} in the center.", "pear", "bear"),
    ("app", None, "Open {} and show me my recent files.", "Excalidraw", "Excel"),
    ("app", None, "Launch {} then share the board.", "FigJam", "Figma"),
    ("app", None, "Start {} and show the home page.", "Canva", "Canvas"),
    ("app", None, "Please open {} and show me the menu.", "Excalidraw", "Excalibur"),
]


def references():
    for pair, (kind, fixed, template, left, right) in enumerate(PAIRS):
        for word in (left, right):
            target = fixed or word
            if target in {"Canvas", "Excalibur"}:  # Outside the fixed launch catalog.
                target = None
            yield dict(pair=pair, kind=kind, word=word, text=template.format(word),
                       group="compound" if target else "negative", first=target, target=target)


def main(source, dest, manifest):
    for line in (HERE.parent / "voices.sha256").read_text().splitlines():
        digest, name = line.split()
        assert sha256((source / name).read_bytes()).hexdigest() == digest
    prior = set((HERE.parent / "prompts.txt").read_text().splitlines())
    for folder in ("incremental", "accuracy"):
        prior.update(r["text"] for r in json.loads((HERE.parent / folder / "phrases.json").read_text()))
    rows = list(references())
    assert len({r["text"] for r in rows} - prior) == len(rows)
    dest.mkdir(parents=True, exist_ok=True)
    clips = []
    for name in ["en_GB-northern_english_male-medium", "en_US-ljspeech-medium"]:
        ort.set_seed(42)
        voice = PiperVoice.load(source / f"{name}.onnx", include_alignments=True)
        for i, row in enumerate(rows):
            path = dest / f"{name}-pair-{i:02}.wav"
            result = render(voice, row, path)
            clips.append(dict(id=path.stem, voice=name, **row, **result))
    manifest.write_text(json.dumps(clips, indent=2) + "\n")


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
