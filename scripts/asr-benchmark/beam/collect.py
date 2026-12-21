"""Native Tiny replay. Only the final callback can run a beam."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "accuracy")]
import measure
from measure import replay, contextual

ARMS = ("greedy", "beam2", "beam4", "selective")


class FrameClock:
    """Run the same prefix schedule without wall-clock waits for accuracy only."""
    now = 0.
    process_time = staticmethod(time.process_time)

    def sleep(self, seconds):
        self.now += seconds

    def clock(self):
        return self.now


class Router:
    def __init__(self, model, names, arm):
        self.model, self.names, self.arm = model, names, arm
        self.final = False
        self.prefixes = []
        self.details = {}

    def session(self, continuous, probability, finish):
        import worker
        self.prefixes = []
        self.details = {}

        def endpoint(audio):
            self.final = True
            try:
                return finish(audio)
            finally:
                self.final = False
        return worker.Session(continuous, probability, endpoint)

    def transcribe(self, audio):
        if not self.final:
            text = self.model.transcribe(audio)
            self.prefixes.append(text)
            return text
        if self.arm == "greedy":
            return self.model.transcribe(audio)
        from search import choose
        text, self.details = choose(self.model, audio, self.arm, self.prefixes, self.names)
        return text


def child(root, folder, arm, start, suite):
    import worker
    import numpy as np
    import tokenizers
    if arm != "greedy":
        import search
    names = worker.VOCABULARY + ["Excel", "Chrome"]
    replay.bench.np = replay.np = np
    replay.bench.worker = worker
    replay.Decisions = measure.Paths
    before = time.perf_counter()
    model = worker.Moonshine(replay.bench.TINY, [])
    contextual.install(model, worker, names)
    router = Router(model, names, arm)
    replay.worker = SimpleNamespace(VOCABULARY=worker.VOCABULARY, Session=router.session)
    vad = worker.Silero(replay.bench.TINY)
    ready = time.perf_counter()
    meta = dict(arm=arm, suite=suite, logical=os.cpu_count(), python=sys.version.split()[0],
                ort=worker.ort.__version__, numpy=np.__version__, tokenizers=tokenizers.__version__,
                load_ms=round((ready-before)*1000,3), startup_ms=round((ready-start)*1000,3),
                **replay.bench.memory())
    with (folder / f"{suite}-{arm}.jsonl").open("x", encoding="utf8") as stream:
        def emit(row):
            print(json.dumps(row), file=stream, flush=True)
        emit(meta)
        print(meta, flush=True)
        if suite == "paced":
            emit(dict(file="silence", **measure.trial(router, vad, bytes(320000))))
            for part in ("incremental", "accuracy"):
                for path in sorted((root / part / "audio").glob("*.wav")):
                    pcm, _ = replay.bench.clip(path)
                    row = measure.trial(router, vad, pcm)
                    emit(dict(file=path.name, **row, **router.details))
        else:
            timer = FrameClock()
            replay.time, replay.clock = timer, timer.clock
            parts = {"pairs": ("beam",), "regression": ("",),
                     "parity": ("incremental", "accuracy")}[suite]
            for part in parts:
                for path in sorted((root / part / "audio").glob("*.wav")):
                    pcm, _ = replay.bench.clip(path)
                    step = 400 if suite == "pairs" else 0
                    row = replay.replay(router, vad, pcm, step)
                    events = row["events"]
                    assert sum(e["final"] for e in events) == 1 and events[-1]["final"]
                    emit(dict(file=path.name, segment=events[-1]["segment"],
                              frame=events[-1]["frame"], text=events[-1]["text"],
                              prefixes=router.prefixes, **router.details))


def verify(root, suite):
    if suite == "regression":
        replay.bench.verify(root)
        expected = {line.split()[1] for line in (HERE.parent / "audio.sha256").read_text().splitlines()}
        assert expected == {p.name for p in (root / "audio").glob("*.wav")}
    else:
        measure.verify(root)
    if suite == "pairs":
        clips = json.loads((HERE / "pairs.json").read_text())
        folder = root / "beam" / "audio"
        assert len(clips) == 48
        assert sorted(folder.glob("*.wav")) == sorted(folder / c["file"] for c in clips)
        for clip in clips:
            assert hashlib.sha256((folder / clip["file"]).read_bytes()).hexdigest() == clip["sha256"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--arms", nargs="+", choices=ARMS)
    parser.add_argument("--suite", default="paced", choices=("paced", "pairs", "regression", "parity"))
    parser.add_argument("--child", choices=(*ARMS, "width1"))
    parser.add_argument("--start", type=float)
    args = parser.parse_args()
    if args.child:
        child(args.root, args.folder, args.child, args.start, args.suite)
        return
    verify(args.root, args.suite)
    args.folder.mkdir(exist_ok=True, parents=True)
    for arm in (["width1"] if args.suite == "parity" else args.arms or ARMS):
        subprocess.run([sys.executable, "-IB", "-X", "utf8", __file__, args.root, args.folder,
                        "--suite", args.suite, "--child", arm, "--start", str(time.perf_counter())],
                       check=True, creationflags=subprocess.CREATE_NO_WINDOW)


if __name__ == "__main__":
    main()
