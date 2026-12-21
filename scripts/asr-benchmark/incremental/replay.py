"""Real-time Windows CPU benchmark of Tiny prefix decoding. No desktop or microphone."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent), str(HERE.parents[1] / "moonshine")]
import run as bench
from intent import Decisions

clock = time.perf_counter


def replay(model, vad, pcm, step):
    vad.state.fill(0)
    vad.context = np.zeros(64, np.float32)
    policy = Decisions(worker.VOCABULARY + ["Excel", "Chrome"], bool(step))
    events = []
    next_check = 800

    def now():
        return round(1000 * (clock() - start), 3)

    def decode(audio, final):
        nonlocal next_check
        before = clock()
        text = model.transcribe(audio)
        app, linked = policy.update(text, final, now)
        event = dict(frame=frame, ms=now(), cost=round(1000*(clock()-before), 3),
                     text=text, final=final, app=app, linked=linked)
        if final:
            event["segment"] = hashlib.sha256(audio).hexdigest()[:16]
            next_check = 800
        events.append(event)
        return text

    def finish(audio):
        return decode(audio, True)

    session = worker.Session(True, vad.probability, finish)
    frames = [json.dumps({"audio": base64.b64encode(pcm[i:i+3200].ljust(3200, b"\0")).decode()})
              for i in range(0, len(pcm), 3200)]
    worst = 0
    start = clock()
    cpu = time.process_time()
    for index, message in enumerate(frames, 1):
        frame = 100 * index
        wait = start + frame / 1000 - clock()
        if wait > 0:
            time.sleep(wait)
        data = base64.b64decode(json.loads(message)["audio"], validate=True)
        samples = np.frombuffer(data, "<i2").astype(np.float32) / 32768
        list(session.feed(samples))
        if step and session.started:
            # Prefix only. Keep the beginning so a mid-sentence mention cannot
            # become a command by dropping the first words from a sliding window.
            buffered_ms = len(session.audio) * 32
            if buffered_ms >= next_check and next_check <= 3200:
                next_check += step
                if session.silence < 3200 and now()-frame < 100:
                    # Mirror worker.release() padding without sleeping for more audio.
                    decode(np.concatenate([*session.audio, np.zeros(8000, np.float32)]), False)
        worst = max(worst, now()-frame)
    wall = round(clock()-start, 6)
    used = time.process_time()-cpu
    assert not session.started, "utterance did not finish"
    return dict(wall=wall, cpu=used, scheduled=frame, worst_ms=round(worst, 3),
                actions=policy.actions, events=events, **bench.memory())


def child(args):
    global worker, np
    import worker
    import numpy as np
    bench.np = np
    import tokenizers
    t = clock()
    model = worker.Moonshine(bench.TINY, [])
    vad = worker.Silero(bench.TINY)
    ready = clock()
    header = dict(step=args.child, logical=os.cpu_count(), python=sys.version.split()[0],
                  ort=worker.ort.__version__, numpy=np.__version__, tokenizers=tokenizers.__version__,
                  load_ms=round(1000*(ready-t), 3), startup_ms=round(1000*(ready-args.start), 3),
                  **bench.memory())
    # Only unlabelled files and samples go into the inference process.
    with (args.root / f"step-{args.child}.jsonl").open("w", encoding="utf8") as out:
        print(json.dumps(header), file=out, flush=True)
        print(json.dumps(dict(file="silence", **replay(model, vad, bytes(320000), args.child))),
              file=out, flush=True)
        for path in sorted((args.root / "audio").glob("*.wav")):
            pcm, _ = bench.clip(path)
            row = replay(model, vad, pcm, args.child)
            print(json.dumps(dict(file=path.name, **row)), file=out, flush=True)


def verify(root):
    models = runpy.run_path(str(HERE.parents[1] / "moonshine" / "setup.py"))["FILES"]
    expected = {bench.TINY / name: digest for name, (_, digest) in models.items()}
    manifest = json.loads((HERE / "clips.json").read_text())
    clips = {root / "audio" / c["file"]: c["sha256"] for c in manifest}
    assert len(manifest) == len(clips) and set(clips) == set((root / "audio").glob("*.wav"))
    expected.update(clips)
    for path, digest in expected.items():
        with path.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != digest:
                raise ValueError(f"SHA-256 mismatch for {path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--steps", type=int, nargs="+", default=[0, 400, 800])
    parser.add_argument("--child", type=int)
    parser.add_argument("--start", type=float)
    args = parser.parse_args()
    if args.child is not None:
        child(args)
    else:
        verify(args.root)
        for step in args.steps:
            subprocess.run([sys.executable, "-IB", "-X", "utf8", __file__, args.root,
                            "--child", str(step), "--start", str(clock())],
                           check=True, creationflags=subprocess.CREATE_NO_WINDOW)
