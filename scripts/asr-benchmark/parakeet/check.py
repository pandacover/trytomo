"""Replay candidate selection from saved transcripts and check native segment parity."""
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "beam")]
import analyze as beam
from evaluate import cost
from routing import route

archive = beam.read(beam.HERE / "results.json")
folder = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE


def read(name):
    return [json.loads(line) for line in (folder / name).read_text(encoding="utf8").splitlines()]


raw = read("raw.jsonl")
suites = {"": "regression", "incremental": "paced", "accuracy": "paced", "beam": "pairs"}
assert len(raw) == 270 and all(len(r["events"]) == 1 for r in raw)
for suite, labels in beam.LABELS.items():
    rows = archive[suite]["beam2"]["rows"]
    samples = {r["file"]: r["events"][0] for r in raw if suites[r["folder"]] == suite}
    assert set(samples) == set(labels)
    baseline, original, routed = {}, {}, {}
    for r in rows:
        name = r["file"]
        final, partials = beam.observation(r)
        assert samples[name]["segment"] == final["segment"]
        original[name] = samples[name]["text"]
        top = beam.pick(r, False)
        baseline[name] = beam.corrected(top)
        routed[name] = route(top, original[name], partials, beam.NAMES)
    resolved = {f: beam.corrected(t) for f,t in original.items()}
    for model, output in [("Tiny",baseline), ("Parakeet",original),
                          ("Parakeet+matcher",resolved), ("Routed",routed)]:
        print(suite, model, beam.accuracy(labels,output))
    print("Changes",beam.diff(labels,baseline,routed))
    if suite != "paced":
        continue
    for filename, expected in [("paced.jsonl",original), ("routed.jsonl",routed)]:
        silence, *timed = read(filename)
        assert silence["file"] == "silence" and not silence["events"]
        assert len({r["file"] for r in timed}) == len(timed) == 24
        prior = {r["file"]:r for r in rows}
        for r in timed:
            name = r["file"]
            event, partials = beam.observation(r)
            base, prefixes = beam.observation(prior[name])
            assert event["segment"] == base["segment"] and partials == prefixes
            assert event["text"] == expected[name], (name,event["text"],expected[name])
            if name.endswith("-00.wav"):
                print(name,event["text"])
        meta = dict(logical=16, startup_ms=0, load_ms=0)
        measured = cost(dict(meta=meta, rows=timed, silence=silence))
        del measured["startup"], measured["load"]
        print(filename, measured)

labels = {r["file"]:r for r in beam.read(folder/"fresh.json")}
test = read("fresh.jsonl")
assert len(test) == len(labels) == 32
for r in test:
    assert labels[r["file"]]["sha256"] == r["sha256"]
    assert route(r["tiny"], r["parakeet"], r["partials"], beam.NAMES) == r["routed"]
assert {r["file"] for r in test} == set(labels)
fresh = {}
for key in ("tiny", "parakeet", "routed"):
    texts = {r["file"]: r[key] if key == "routed" else beam.corrected(r[key]) for r in test}
    fresh[key] = texts
    print("fresh", key, beam.accuracy(labels, texts))
    print("contrast words", sum(label["word"].lower() in beam.words(texts[name])
                                for name, label in labels.items()))
    mismatches = {name: beam.parse(text, beam.NAMES)[0] for name, text in texts.items()
                  if beam.parse(text, beam.NAMES)[0] != labels[name]["target"]}
    print("destination mismatches", mismatches)
print("Changes", beam.diff(labels, fresh["tiny"], fresh["routed"]))
