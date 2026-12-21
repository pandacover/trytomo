"""Separate 142-command final-only regression. Verify weights and WAVs before inference."""
import argparse
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent), str(HERE.parents[1]/"moonshine")]
import contextual
import run
from phonetic import resolve


def collect(root):
    import numpy as np
    import worker
    run.worker, run.np = worker, np
    run.verify(root)
    paths = [root / "audio" / line.split()[1]
             for line in (HERE.parent / "audio.sha256").read_text().splitlines()]
    model = worker.Moonshine(run.TINY, [])
    vad = worker.Silero(run.TINY)
    result = {}
    for arm in ("static", "context"):
        if arm == "context":
            contextual.install(model, worker, worker.VOCABULARY+["Excel","Chrome"])
        for path in paths:
            pcm, end = run.clip(path)
            event, = run.trial(vad, model, pcm, end, False)["events"]
            item = result.setdefault(path.name, dict(segment=event["segment"]))
            assert item["segment"] == event["segment"]
            item[arm] = event["text"]
    return result


def report(rows):
    from score import FILES, TERMS, reference, terms, words, errors
    prior = json.loads((HERE.parent / "results.json").read_text())
    assert sorted(rows) == sorted(FILES)
    assert {f:r["segment"] for f,r in rows.items()} == prior["segments"]
    assert {f:r["static"] for f,r in rows.items()} == prior["tiny-vocab"]["text"]
    for arm, sound in [("static",False), ("context",False), ("static",True), ("context",True)]:
        exact = excal = extra = edits = size = controls = names = 0
        for f, row in rows.items():
            text = row[arm]
            if sound:
                text = resolve(text, TERMS+["Excel","Chrome"])[0]
            ref, hyp = words(reference(f)), words(text)
            exact += ref == hyp
            excal += "excalidraw" in ref and "excalidraw" in hyp
            names += bool(terms(reference(f))) and terms(reference(f)) <= terms(text)
            extra += bool(terms(text) - terms(reference(f)))
            controls += ref in (["pause"],["stop"]) and ref != hyp
            edits += errors(ref,hyp)
            size += len(ref)
        print(arm, "phonetic" if sound else "raw",
              dict(exact=exact, WER=round(edits*100/size,2), names=names,
                   Excalidraw=excal, extra=extra, missed_controls=controls))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path)
    p.add_argument("--save", type=Path)
    args = p.parse_args()
    rows = collect(args.root) if args.root else json.loads((HERE / "regression.json").read_text())
    if args.save:
        args.save.write_text(json.dumps(rows,indent=2)+"\n",encoding="utf8")
    report(rows)
