"""Paced, native Windows Tiny replay. No microphone, desktop, network or app APIs."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "incremental")]
import replay
from intent import parse
import contextual
from phonetic import resolve


class Paths:
    """Record both parsers on one live decode. The action simulator runs offline."""
    def __init__(self, names, incremental):
        self.names = names
        self.actions = []

    def update(self, text, final, now):
        app, linked = parse(text, self.names)
        start = now()
        resolved, score, margin = resolve(text, self.names)
        alternative = parse(resolved, self.names)
        end = now()
        self.actions.append(dict(raw_ms=start, resolved_ms=end, resolved=resolved,
                                 score=score, margin=margin, parsed=alternative))
        return app, linked


def trial(model, vad, pcm):
    row = replay.replay(model, vad, pcm, 400)
    for event, details in zip(row["events"], row.pop("actions"), strict=True):
        event.update(details)
    return row


def child(root, arm, start):
    import worker
    import numpy as np
    import tokenizers
    replay.worker = worker
    replay.bench.np = replay.np = np
    replay.Decisions = Paths
    before = time.perf_counter()
    model = worker.Moonshine(replay.bench.TINY, [])
    if arm == "context":
        contextual.install(model, worker, worker.VOCABULARY + ["Excel", "Chrome"])
    vad = worker.Silero(replay.bench.TINY)
    ready = time.perf_counter()
    meta = dict(arm=arm, logical=os.cpu_count(), python=sys.version.split()[0],
                ort=worker.ort.__version__, numpy=np.__version__, tokenizers=tokenizers.__version__,
                load_ms=round((ready-before)*1000,3), startup_ms=round((ready-start)*1000,3),
                **replay.bench.memory())
    with (root / "accuracy" / (arm + ".jsonl")).open("w", encoding="utf8") as stream:
        def emit(row):
            print(json.dumps(row), file=stream, flush=True)
        emit(meta)
        emit(dict(file="silence", **trial(model, vad, bytes(320000))))
        for folder in ("incremental", "accuracy"):
            for path in sorted((root / folder / "audio").glob("*.wav")):
                pcm, _ = replay.bench.clip(path)
                emit(dict(file=path.name, **trial(model, vad, pcm)))


def verify(root):
    replay.verify(root / "incremental")
    new = root / "accuracy" / "audio"
    clips = json.loads((HERE / "clips.json").read_text())
    assert len(clips) == 32 and sorted(new.glob("*.wav")) == sorted(new / c["file"] for c in clips)
    for c in clips:
        assert hashlib.sha256((new / c["file"]).read_bytes()).hexdigest() == c["sha256"]


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("root", type=Path)
    p.add_argument("--child", choices=["static", "context"])
    p.add_argument("--start", type=float)
    args = p.parse_args()
    if args.child:
        child(args.root, args.child, args.start)
    else:
        verify(args.root)
        for arm in ("static", "context"):
            subprocess.run([sys.executable, "-IB", "-X", "utf8", __file__, args.root,
                            "--child", arm, "--start", str(time.perf_counter())],
                           check=True, creationflags=subprocess.CREATE_NO_WINDOW)
