"""One local PCM16LE session with optional indexed hands-free prefixes."""

import base64
import json
import re
import sys
from collections import deque
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

RATE = 16_000
LIMIT = 30 * RATE
WINDOW = 512  # Silero at 16 kHz, with 64 samples of context
PREFIX_STEP = RATE * 400 // 1000
LAUNCH = re.compile(r"^(?:please[\s,]+)?(?:open|launch|start)\b", re.I)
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


class LaunchCommands:
    """A soft grammar for [please] open|launch|start <indexed app>."""

    def __init__(self, tokenizer, names):
        limit = tokenizer.get_vocab_size(with_added_tokens=False)

        def ids(text):
            value = tuple(tokenizer.encode(text, add_special_tokens=False).ids)
            return value if value and min(value) > 2 and max(value) < limit else ()

        self.verbs = {ids(prefix + verb)
                      for prefix in ("", "Please ", "please ")
                      for word in ("open", "launch", "start")
                      for verb in (word, word.title(), word.upper())} - {()}
        self.lengths = sorted({len(v) for v in self.verbs}, reverse=True)
        self.following = {}
        self.max_length = 0
        for name in names:
            app = ids(name)
            if len(app) > 24:
                continue
            self.max_length = max(self.max_length, len(app))
            for i, token in enumerate(app):
                self.following.setdefault(app[:i], set()).add(token)

    def apply(self, boosts, tokens):
        # Anchor at the beginning. A quoted command inside dictation must not
        # activate this grammar. Let unrelated words win on acoustic evidence.
        for size in self.lengths:
            if size <= len(tokens) < size + self.max_length and tuple(tokens[:size]) in self.verbs:
                prefix = tuple(tokens[size:])
                for token in self.following.get(prefix, ()):
                    boosts[token] = 5.5 if prefix else 3.5
                return


def bias(scores, tokens, patterns, commands=None):
    # Favor a possible term onset or the longest matching continuation.
    # Shared prefixes and duplicate hints never add up.
    boosts = {}
    for pattern in patterns:
        boosts.setdefault(pattern[0], 1.5)
        for size in range(min(len(tokens), len(pattern) - 1), 0, -1):
            if tokens[-size:] == pattern[:size]:
                boosts[pattern[size]] = 3.5
                break
    if commands:
        commands.apply(boosts, tokens)
    for token, amount in boosts.items():
        scores[token] += amount


class Moonshine:
    def __init__(self, directory, keyterms, apps=()):
        self.preprocess = load(directory / "preprocess.onnx")
        self.encode = load(directory / "encode.int8.onnx")
        self.decode = load(directory / "uncached_decode.int8.onnx")
        self.cached = load(directory / "cached_decode.int8.onnx")
        self.tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
        self.commands = LaunchCommands(self.tokenizer, apps) if apps else None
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
            if self.commands:
                bias(scores, tokens, self.patterns, self.commands)
            else:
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
    def __init__(self, continuous, probability, transcribe, partial=None):
        self.continuous = continuous
        self.probability = probability
        self.transcribe = transcribe
        self.pending = np.empty(0, np.float32)
        self.audio = deque()
        self.speech = self.silence = 0
        self.processed = 0
        self.start_sample = None
        self.started = False
        self.partial = partial if continuous else None
        self.reset_prefix()

    def reset_prefix(self):
        self.next_prefix = 2  # Start at 800 ms of buffered speech and pre-roll.
        self.unrelated = 0
        self.sent_prefix = False

    def check_prefix(self):
        # At most one check per incoming frame, through 3.2 s. Keep the start
        # of the turn so a quoted command cannot slide into the first position.
        step = len(self.audio) * WINDOW // PREFIX_STEP
        if not self.next_prefix <= step <= 8 or self.unrelated >= 2:
            return
        self.next_prefix = step + 1
        text = ""
        if self.silence < RATE // 5:
            text = self.transcribe(np.concatenate([*self.audio, np.zeros(RATE // 2, np.float32)]))
            self.unrelated = 0 if LAUNCH.match(text) else self.unrelated + 1
        # Empty updates break agreement between otherwise matching prefixes.
        if text or self.sent_prefix:
            self.sent_prefix = True
            self.partial(text)

    def feed(self, samples):
        data = np.concatenate((self.pending, samples))
        stop = len(data) - len(data) % WINDOW
        self.pending = data[stop:].copy()
        for offset in range(0, stop, WINDOW):
            window = data[offset:offset + WINDOW]
            self.audio.append(window.copy())
            probability = self.probability(window)
            if probability >= 0.5:
                # Count from PCM sample zero, independent of frame boundaries,
                # pre-roll and inference time. Keep the first high window through
                # confirmation, uncertain windows and pauses within the turn.
                if not self.started and not self.speech:
                    self.start_sample = self.processed
                self.speech += WINDOW
                self.silence = 0
                if self.speech >= RATE * 0.1:
                    self.started = True
            elif probability < 0.35:
                self.speech = 0
                self.silence += WINDOW
            self.processed += WINDOW

            if self.continuous and not self.started:
                # Keep 320 ms of pre-roll, including speech awaiting confirmation.
                if len(self.audio) > 10:
                    self.audio.popleft()
                continue
            if len(self.audio) * WINDOW > LIMIT:
                raise TooLong
            if self.continuous and self.silence >= RATE * 0.5:
                text = self.transcribe(np.concatenate(self.audio))
                emit_final = bool(text) or self.sent_prefix
                self.audio.clear()
                self.started = False
                self.speech = self.silence = 0
                self.reset_prefix()
                if emit_final:
                    yield text
        if self.partial and self.started:
            self.check_prefix()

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
    model = Moonshine(directory, config["keyterms"], config.get("apps", []))
    vad = Silero(directory)
    partial = None
    if config.get("earlyLaunch") is True and config.get("apps") and config["continuous"]:
        partial = lambda text: send(partial=text, startSample=session.start_sample)
    session = Session(config["continuous"], vad.probability, model.transcribe, partial)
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
            send(final=text, startSample=session.start_sample)
        send(ack=True)
    # EOF cancels capture. Never flush unfinished speech here.


if __name__ == "__main__":
    try:
        main(Path(sys.argv[1]))
    except TooLong:
        send(error="too-long")
        sys.exit(1)
