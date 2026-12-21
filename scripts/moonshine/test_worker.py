"""Run with the Moonshine venv's python -I test_worker.py. No weights required."""

import base64
import io
import json
import runpy
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

worker = runpy.run_path(str(Path(__file__).with_name("worker.py")))
Session = worker["Session"]
WINDOW = worker["WINDOW"]
RATE = worker["RATE"]


class WorkerTests(unittest.TestCase):
    def test_inference_threads_can_sleep_between_frames(self):
        with patch.object(worker["ort"], "InferenceSession") as create:
            worker["load"](Path("silero.onnx"))
        options = create.call_args.args[1]
        self.assertEqual(options.get_session_config_entry("session.intra_op.allow_spinning"), "0")

    def test_shared_prefixes_do_not_stack(self):
        scores = np.zeros(10)
        worker["bias"](scores, [1, 2], [[1, 2, 3], [1, 2, 3], [1, 2, 4], [3, 5]])
        self.assertEqual(scores.tolist(), [0, 1.5, 0, 3.5, 3.5, 0, 0, 0, 0, 0])

    def test_index_only_affects_the_leading_launch_command(self):
        ids = {"Open": [3], "Please launch": [4, 5], "Start": [6],
               "Excalidraw": [7, 8], "Excel": [7, 9], "Invalid": [2], "Outside": [10]}
        tokenizer = SimpleNamespace(
            get_vocab_size=lambda **_: 10,
            encode=lambda text, **_: SimpleNamespace(ids=ids.get(text, [])),
        )
        commands = worker["LaunchCommands"](tokenizer, ["Excalidraw", "Excel", "Excel", "Invalid", "Outside"])

        def boosted(tokens, patterns=()):
            scores = np.zeros(10)
            worker["bias"](scores, tokens, patterns, commands)
            return {i: s for i, s in enumerate(scores) if s}

        self.assertEqual(boosted([3], [[7, 8]]), {7: 3.5})
        self.assertEqual(boosted([4, 5, 7], [[7, 8]]), {7: 1.5, 8: 5.5, 9: 5.5})
        self.assertEqual(boosted([6]), {7: 3.5})
        for tokens in ([], [4], [8, 3], [3, 7, 8], [3, 8], [3, 7, 9, 3]):
            self.assertEqual(boosted(tokens), {})

    def setUp(self):
        self.decoded = []
        self.voice = np.ones(4 * WINDOW, np.float32)
        self.silence = np.zeros(16 * WINDOW, np.float32)

    def session(self, continuous):
        def transcribe(audio):
            self.decoded.append(audio)
            return "turn"
        return Session(continuous, lambda window: window[0], transcribe)

    def test_stream_across_frames_with_long_idle_and_short_noise(self):
        session = self.session(True)
        for _ in range(80):
            self.assertEqual(list(session.feed(self.silence)), [])
        self.assertEqual(list(session.feed(self.voice[:3 * WINDOW])), [])
        self.assertEqual(list(session.feed(self.silence)), [])
        for _ in range(2):
            self.assertEqual(list(session.feed(self.voice[:123])), [])
            self.assertEqual(list(session.feed(self.voice[123:])), [])
            self.assertEqual(list(session.feed(self.silence[:-1])), [])
            self.assertEqual(list(session.feed(self.silence[-1:])), ["turn"])
        for turn in self.decoded:
            self.assertLess(len(turn), RATE)
            self.assertEqual(turn.sum(), len(self.voice))

    def test_hold_suppresses_silence_and_combines_paused_speech_on_release(self):
        session = self.session(False)
        self.assertEqual(list(session.feed(self.silence)), [])
        self.assertEqual(session.release(), "")
        self.assertFalse(self.decoded)
        session = self.session(False)
        samples = np.concatenate([self.voice, self.silence, self.voice, self.voice[:13]])
        self.assertEqual(list(session.feed(samples)), [])
        self.assertEqual(session.release(), "turn")
        audio, = self.decoded
        np.testing.assert_array_equal(audio[:len(samples)], samples)
        self.assertEqual(len(audio), len(samples) + RATE // 2)

    def test_long_commands_never_dispatch_a_prefix(self):
        for continuous in (False, True):
            session = self.session(continuous)
            with self.assertRaises(worker["TooLong"]):
                list(session.feed(np.ones(31 * RATE, np.float32)))
            self.assertFalse(self.decoded)

    def test_eof_cancels_instead_of_releasing(self):
        pcm = (self.voice * 32767).astype("<i2").tobytes()
        line = json.dumps({"audio": base64.b64encode(pcm).decode()})
        for continuous in (False, True):
            with redirect_stdout(io.StringIO()) as output:
                worker["listen"]([line], self.session(continuous))
            replies = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertEqual(replies, [{"ready": True}, {"ack": True}])
            self.assertFalse(self.decoded)


if __name__ == "__main__":
    unittest.main()
