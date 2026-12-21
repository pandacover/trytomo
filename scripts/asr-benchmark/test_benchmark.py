"""Check replay and scoring without loading recognizer weights."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "moonshine")]
import run
import score
import worker


class Detector:
    def __init__(self):
        self.state = np.zeros(1)

    def probability(self, window):
        return float(window.any())


class StreamingRecorder:
    def __init__(self):
        self.chunks = []
        self.segments = []

    def feed(self, audio):
        self.chunks.append(audio)

    def finish(self):
        self.segments.append(np.concatenate(self.chunks))
        self.chunks.clear()
        return "done"


class BenchmarkTest(unittest.TestCase):
    def test_stream_gets_exact_batch_samples_across_endpoints(self):
        # Trigger pre-roll eviction, cross 100 ms frame boundaries and finish twice.
        speech = np.arange(1, 26 * worker.WINDOW + 1, dtype="<i2").tobytes()
        pause = bytes(40 * worker.WINDOW * 2)
        pcm = pause + speech + pause + speech + pause
        batch = []
        stream = StreamingRecorder()
        with patch.multiple(run, worker=worker, np=np, memory=lambda: {}, create=True):
            class Batch:
                def transcribe(self, segment):
                    batch.append(segment)
                    return "done"
            run.trial(Detector(), Batch(), pcm, 0, False)
            run.trial(Detector(), stream, pcm, 0, False)
        self.assertEqual(len(batch), 2)
        self.assertEqual(len(stream.segments), 2)
        for expected, actual in zip(batch, stream.segments):
            np.testing.assert_array_equal(actual, expected)

    def test_name_boundaries_and_control_rule(self):
        self.assertEqual(score.terms("Open EXCALIDRAW!"), {"Excalidraw"})
        self.assertFalse(score.terms("Excalid raw, Excalibur, canvas or Excalidraws"))
        self.assertTrue(score.CONTROL.fullmatch("Pause!"))
        self.assertFalse(score.CONTROL.fullmatch("Pause the video."))

    def test_partial_revisions_and_endpoint_cutoff(self):
        row = dict(file="example-65.wav", events=[
            dict(text="Open Excalidraw.", speech_end_ms=900, endpoint_ms=600,
                 partials=[dict(ms=500, text="Open"), dict(ms=1200, text="open Excel"),
                           dict(ms=1501, text="Open Excalidraw")])])
        stats = score.partial_stats([row])
        self.assertEqual(stats["before_end"], 1)
        self.assertEqual(stats["revised"], 1)
        self.assertEqual(stats["exact_before_endpoint"], 0)
        row["events"][0]["partials"] = []
        self.assertEqual(score.partial_stats([row])["count"], 0)

    def test_word_errors(self):
        self.assertEqual(score.errors(score.words("Don't stop."), score.words("do not stop")), 0)
        self.assertEqual(score.errors(["open", "excel"], []), 2)
        self.assertEqual(score.errors(["open", "excel"], ["open", "excalidraw"]), 1)
        self.assertEqual(score.errors(["open"], ["go", "open"]), 1)


if __name__ == "__main__":
    unittest.main()
