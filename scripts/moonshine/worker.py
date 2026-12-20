"""One listening session. Read 16 kHz mono PCM16LE over JSONL, emit finals only."""

import base64
import json
import sys
from collections import deque
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

RATE = 16_000
LIMIT = 30 * RATE
WINDOW = 512  # Silero at 16 kHz, with 64 samples of context
VOCABULARY = [
    "Excalidraw", "Figma", "FigJam", "Miro", "Inkscape", "Canva",
    "DaVinci Resolve", "Premiere Pro", "After Effects", "CapCut", "Audacity", "Final Cut Pro",
    "GitHub", "TypeScript", "JavaScript", "PostgreSQL", "PyCharm", "Docker",
    "Notion", "Obsidian", "OneNote", "Slack", "Trello", "Airtable",
]


def load(path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    # Let inference threads sleep between audio frames and between turns.
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


def run(model, *values):
    return model.run(None, {f"args_{i}": value for i, value in enumerate(values)})


def bias(scores, tokens, patterns):
    # Favor a possible term onset or the longest matching continuation.
    # Shared prefixes and duplicate hints never add up.
    boosts = {}
    for pattern in patterns:
        boosts.setdefault(pattern[0], 1.5)
        for size in range(min(len(tokens), len(pattern) - 1), 0, -1):
            if tokens[-size:] == pattern[:size]:
                boosts[pattern[size]] = 3.5
                break
    for token, amount in boosts.items():
        scores[token] += amount


class Moonshine:
    def __init__(self, directory, keyterms):
        self.preprocess = load(directory / "preprocess.onnx")
        self.encode = load(directory / "encode.int8.onnx")
        self.decode = load(directory / "uncached_decode.int8.onnx")
        self.cached = load(directory / "cached_decode.int8.onnx")
        self.tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
        vocabulary_size = self.tokenizer.get_vocab_size(with_added_tokens=False)
        self.patterns = []
        for term in VOCABULARY + keyterms:
            ids = self.tokenizer.encode(term, add_special_tokens=False).ids
            # Never bias special tokens such as the end of text.
            if ids and min(ids) > 2 and max(ids) < vocabulary_size:
                self.patterns.append(ids)

    def transcribe(self, audio):
        features, = run(self.preprocess, audio[None, :])
        encoded, = run(self.encode, features, np.array([features.shape[1]], np.int32))
        tokens, states = [], []
        token = 1  # start of text
        # This export has 384 samples per encoder step. Allow six tokens per second.
        for index in range(int(encoded.shape[1] * 384 * 6 / RATE)):
            logits, *states = run(
                self.cached if index else self.decode,
                np.array([[token]], np.int32), encoded, np.array([index + 1], np.int32), *states,
            )
            scores = logits[0, -1]
            bias(scores, tokens, self.patterns)
            token = int(scores.argmax())
            if token == 2:
                break
            tokens.append(token)
        return self.tokenizer.decode(tokens).strip()


class Silero:
    def __init__(self, directory):
        self.model = load(directory / "silero.onnx")
        self.state = np.zeros((2, 1, 128), np.float32)
        self.context = np.zeros(64, np.float32)

    def probability(self, window):
        output, self.state = self.model.run(None, {
            "input": np.concatenate((self.context, window))[None, :],
            "state": self.state,
            "sr": np.array(RATE, np.int64),
        })
        self.context = window[-64:]
        return output.item()


class TooLong(Exception):
    pass


class Session:
    def __init__(self, continuous, probability, transcribe):
        self.continuous = continuous
        self.probability = probability
        self.transcribe = transcribe
        self.pending = np.empty(0, np.float32)
        self.audio = deque()
        self.speech = self.silence = 0
        self.started = False

    def feed(self, samples):
        data = np.concatenate((self.pending, samples))
        stop = len(data) - len(data) % WINDOW
        self.pending = data[stop:].copy()
        for offset in range(0, stop, WINDOW):
            window = data[offset:offset + WINDOW]
            self.audio.append(window.copy())
            probability = self.probability(window)
            if probability >= 0.5:
                self.speech += WINDOW
                self.silence = 0
                if self.speech >= RATE * 0.1:
                    self.started = True
            elif probability < 0.35:
                self.speech = 0
                self.silence += WINDOW

            if self.continuous and not self.started:
                # Keep 320 ms of pre-roll, including speech awaiting confirmation.
                if len(self.audio) > 10:
                    self.audio.popleft()
                continue
            if len(self.audio) * WINDOW > LIMIT:
                raise TooLong
            if self.continuous and self.silence >= RATE * 0.5:
                text = self.transcribe(np.concatenate(self.audio))
                self.audio.clear()
                self.started = False
                self.speech = self.silence = 0
                if text:
                    yield text

    def release(self):
        # A hold is a single instruction even if the speaker paused mid-sentence.
        if len(self.audio) * WINDOW + len(self.pending) > LIMIT:
            raise TooLong
        if not self.started:
            return ""
        # Match the hands-free silence tail without delaying release or capturing more sound.
        return self.transcribe(np.concatenate([*self.audio, self.pending, np.zeros(RATE // 2, np.float32)]))


def send(**fields):
    print(json.dumps(fields), flush=True)


def main(directory):
    stream = sys.stdin.buffer
    config = json.loads(stream.readline())
    model = Moonshine(directory, config["keyterms"])
    vad = Silero(directory)
    session = Session(config["continuous"], vad.probability, model.transcribe)
    listen(stream, session)


def listen(stream, session):
    send(ready=True)
    for line in stream:
        message = json.loads(line)
        if message.get("end") is True and not session.continuous:
            send(final=session.release())
            return
        pcm = base64.b64decode(message["audio"], validate=True)
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        for text in session.feed(samples):
            send(final=text)
        send(ack=True)
    # EOF cancels capture. Never flush unfinished speech here.


if __name__ == "__main__":
    try:
        main(Path(sys.argv[1]))
    except TooLong:
        send(error="too-long")
        sys.exit(1)
