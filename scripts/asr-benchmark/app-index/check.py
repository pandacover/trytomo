"""Matched local Tiny finals on synthetic speech. Never read the installed app list."""
from pathlib import Path
import json
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "beam"))
import analyze as beam
from collect import verify
import run

# One synthetic desktop for every clip, including similar names and distractors.
APPS = """Activity Monitor,Adobe Acrobat,Adobe Photoshop,Audacity,Calculator,Calendar,Camera,
Canva,CapCut,Chrome,Clock,DaVinci Resolve,Discord,Docker Desktop,Excel,Excalidraw,
FigJam,Figma,Firefox,Freeform,GitHub Desktop,Google Chrome,Inkscape,Mail,Maps,
Microsoft Edge,Microsoft Teams,Miro,Music,Notepad,Notes,Notion,Obsidian,OneNote,
Outlook,Paint,Photos,PowerPoint,Preview,Settings,Slack,Spotify,Steam,Terminal,
TextEdit,Trello,Visual Studio Code,Word,Zoom""".replace("\n", "").split(",")


def record(root):
    import numpy as np
    import worker
    run.np, run.worker = np, worker
    verify(root, "regression")
    verify(root, "pairs")
    model = worker.Moonshine(run.TINY, [])
    vad = worker.Silero(run.TINY)
    commands = worker.LaunchCommands(model.tokenizer, APPS)
    data = {}
    for suite, folders in [("paced", ["incremental", "accuracy"]), ("pairs", ["beam"]),
                           ("regression", [""])]:
        data[suite] = {}
        for folder in folders:
            for path in sorted((root / folder / "audio").glob("*.wav")):
                pcm, end = run.clip(path)
                row = {}
                for arm, grammar in [("baseline", None), ("indexed", commands)]:
                    model.commands = grammar
                    event, = run.trial(vad, model, pcm, end, False)["events"]
                    assert event["segment"] == row.setdefault("segment", event["segment"])
                    row[arm] = event["text"]
                data[suite][path.name] = row
    return data


def score(data):
    for suite, labels in beam.LABELS.items():
        rows = data[suite]
        assert rows.keys() == labels.keys()
        for arm in ("baseline", "indexed"):
            output = {name: r[arm] for name, r in rows.items()}
            print(suite, arm, beam.accuracy(labels, output))
        for name, row in rows.items():
            if beam.words(row["baseline"]) != beam.words(row["indexed"]):
                print(name, labels[name]["text"], row["baseline"], "->", row["indexed"])


def score_extra(rows):
    targets = [row for row in rows if row["target"]]
    other = [row for row in rows if not row["target"]]
    assert len(targets) == 24 and len(other) == 16
    assert all(row["target"] in APPS and row["target"] not in beam.NAMES for row in targets)
    for arm in ("baseline", "indexed"):
        def exact(row):
            return beam.words(row[arm]) == beam.words(row["text"])

        def joined(row):
            return "".join(beam.words(row[arm])) == "".join(beam.words(row["text"]))

        print(arm, "new exact", sum(map(exact, targets)), "ignoring spaces", sum(map(joined, targets)),
              "controls exact", sum(map(exact, other)))
    for row in other:
        if beam.words(row["baseline"]) != beam.words(row["indexed"]):
            print(row["text"], row["baseline"], "->", row["indexed"])


if __name__ == "__main__":
    if len(sys.argv) > 1:
        results = record(Path(sys.argv[1]))
        with Path(sys.argv[2]).open("x", encoding="utf8") as out:
            json.dump(results, out, indent=2)
            out.write("\n")
    else:
        results = beam.read(HERE / "results.json")
    score(results)
    if len(sys.argv) == 1:
        score_extra(beam.read(HERE / "extra.json"))
