"""Run one Windows CPU recognizer per fresh process. No host, capture or network."""
import argparse
import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import wave

HERE = Path(__file__).resolve().parent
TINY = Path.home() / ".tomo" / "moonshine" / "models"
clock = time.perf_counter
# Prompt IDs in order, alternating GB/US for each. No text is read at inference.
PACED = (65, 35, 23, 70, 24, 32, 47, 64, 44, 69)


class Counters(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("faults", ctypes.c_uint32),
                ("peak", ctypes.c_size_t), ("current", ctypes.c_size_t),
                ("other", ctypes.c_size_t * 6)]


def memory():
    counters = Counters()
    size = counters.size = ctypes.sizeof(counters)
    if not ctypes.windll.psapi.GetProcessMemoryInfo(
            ctypes.c_void_p(-1), ctypes.byref(counters), size):
        raise ctypes.WinError()
    return dict(peak=counters.peak, current=counters.current)


def load(arm, hints, root):
    if arm in ("tiny", "base"):
        model = worker.Moonshine(TINY if arm == "tiny" else root / arm, [])
        if not hints:
            model.patterns.clear()
        return model
    if arm == "whisper5":
        model = load("whisper", hints, root)
        # Follow-up for short commands only. Reject overflow rather than truncate.
        model.params.audio_ctx = 256
        return model
    adapter = {"tinystream": "stream", "zipflush": "zipformer"}.get(arm, arm)
    sys.path.insert(0, str(HERE / adapter))
    from adapter import Model
    vocabulary = list(worker.VOCABULARY) if hints else []
    if arm == "zipflush":
        return Model(root / adapter, vocabulary, flush=True)
    return Model(root / arm, vocabulary)


def clip(path):
    with wave.open(str(path), "rb") as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (16000, 1, 2)
        pcm = wav.readframes(wav.getnframes())
    # Last 10 ms block with RMS above -40 dBFS, anchored to the start of the clip.
    samples = np.frombuffer(pcm, "<i2").astype(np.float32) / 32768
    blocks = np.pad(samples, (0, -len(samples) % 160)).reshape(-1, 160)
    end = (int(np.flatnonzero((blocks ** 2).mean(axis=1) > 1e-4)[-1]) + 1) * 10
    return pcm + bytes(32000), end


def trial(vad, model, pcm, end, pace):
    # Same state as a fresh Silero instance without reloading weights per example.
    vad.state.fill(0)
    vad.context = np.zeros(64, np.float32)
    events = []
    sent = 0
    streaming = hasattr(model, "finish")

    partials = []

    def feed_window(window):
        nonlocal sent
        model.feed(window)
        sent += worker.WINDOW
        if pace:
            text = getattr(model, "partial", "")
            previous = partials[-1]["text"] if partials else ""
            if text != previous:
                partials.append(dict(text=text, ms=round(1000 * (clock() - start), 3)))

    def transcribe(audio):
        nonlocal sent, partials
        if streaming:
            while sent < len(audio):
                feed_window(audio[sent:sent + worker.WINDOW])
            text = model.finish()
            sent = 0
        else:
            text = model.transcribe(audio)
        since_due = (clock() - due) * 1000
        events.append(dict(text=text, segment=hashlib.sha256(audio).hexdigest()[:16],
                           endpoint_ms=frame_ms - end, extra_ms=round(since_due, 3)))
        if streaming and pace:
            events[-1].update(partials=partials, speech_end_ms=end)
            partials = []
        return text

    session = worker.Session(True, vad.probability, transcribe)
    frames = [json.dumps({"audio": base64.b64encode(pcm[i:i+3200].ljust(3200, b"\0")).decode()})
              for i in range(0, len(pcm), 3200)]
    start = clock()
    cpu = time.process_time()
    worst = 0
    for frame_ms, frame in enumerate(frames, 1):
        frame_ms *= 100
        due = start + frame_ms / 1000
        if pace and (wait := due - clock()) > 0:
            time.sleep(wait)
        if not pace:
            due = clock()
        data = base64.b64decode(json.loads(frame)["audio"], validate=True)
        samples = np.frombuffer(data, "<i2").astype(np.float32) / 32768
        list(session.feed(samples))
        # Catch up the stream as soon as the detector confirms speech, including pre-roll.
        if streaming and session.started and sent < len(session.audio) * worker.WINDOW:
            for index in range(sent // worker.WINDOW, len(session.audio)):
                feed_window(session.audio[index])
        worst = max(worst, clock() - due)
    assert not session.started and sent == 0
    return dict(events=events, paced=pace, wall=round(clock()-start, 6),
                cpu=time.process_time()-cpu, max_frame_ms=round(1000*worst, 3),
                audio_ms=frame_ms, **memory())


def child(args):
    global worker, np
    sys.path.insert(0, str(HERE.parent / "moonshine"))
    import worker
    import numpy as np
    import tokenizers
    started = clock()
    arm, mode = args.arm.split("-")
    model = load(arm, mode == "vocab", args.root)
    vad = worker.Silero(TINY)
    ready = clock()
    header = dict(arm=args.arm, logical=os.cpu_count(), python=sys.version.split()[0],
                  ort=worker.ort.__version__, numpy=np.__version__, tokenizers=tokenizers.__version__,
                  load_ms=round(1000*(ready-started), 3),
                  startup_ms=round(1000*(ready-args.start), 3), **memory())
    files = [line.split()[1] for line in (HERE / "audio.sha256").read_text().splitlines()]
    timed = [f for index in PACED for f in files if f.endswith(f"-{index:02}.wav")]
    assert len(timed) == 20 and len(files) == len(set(files)) == 142
    suffix = "-repeat" if args.repeat else ""
    with (args.output / f"{args.arm}{suffix}.jsonl").open("w", encoding="utf8") as output:
        def record(**kwargs):
            print(json.dumps(kwargs), file=output, flush=True)
        record(**header)
        print(header, flush=True)
        if mode == "vocab":
            record(file="silence", **trial(vad, model, bytes(320000), 0, True))
        order = timed if args.repeat else timed + [f for f in files if f not in timed]
        for name in order:
            audio, end = clip(args.root / "audio" / name)
            pace = name in timed and mode == "vocab"
            record(file=name, **trial(vad, model, audio, end, pace))
    if hasattr(model, "close"):
        model.close()


def verify(root):
    import runpy
    files = runpy.run_path(str(HERE.parent / "moonshine" / "setup.py"))["FILES"]
    expected = {TINY / name: digest for name, (_, digest) in files.items()}
    for line in (HERE / "audio.sha256").read_text().splitlines():
        digest, name = line.split()
        expected[root / "audio" / name] = digest
    for path, digest in expected.items():
        with path.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != digest:
                raise ValueError(f"SHA-256 mismatch for {path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("arms", nargs="*")
    parser.add_argument("--arm")
    parser.add_argument("--output", type=Path, help="directory for raw results (defaults to root)")
    parser.add_argument("--start", type=float)
    parser.add_argument("--repeat", action="store_true", help="only repeat the paced vocabulary pass")
    args = parser.parse_args()
    args.output = args.output or args.root
    if args.arm:
        child(args)
    else:
        verify(args.root)
        args.output.mkdir(parents=True, exist_ok=True)
        for name in args.arms or ["tiny", "base", "stream", "whisper", "whisper5"]:
            modes = ["vocab"] if args.repeat or name == "whisper5" else ["vocab", "none"]
            for mode in modes:
                subprocess.run([sys.executable, "-IB", "-X", "utf8", __file__, args.root,
                                "--output", args.output, "--arm", name + "-" + mode, "--start", str(clock()),
                                *(["--repeat"] if args.repeat else [])],
                               creationflags=subprocess.CREATE_NO_WINDOW, check=True)
