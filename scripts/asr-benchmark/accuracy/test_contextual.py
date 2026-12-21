"""Exercise context matching without model files or third-party libraries."""
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contextual


def bias(scores, tokens, patterns):
    scores[3] += 1.5
    if tokens[-1:] == [3]:
        scores[4] += 3.5


class Decoder:
    def transcribe(self, tokens):
        scores = [0.0] * 20
        bias(scores, tokens, [])
        return scores


class Catalog:
    def get_vocab_size(self, **kwargs):
        return 20

    def encode(self, text, **kwargs):
        tokens = {"open":[6],"launch":[7],"start":[8],"figma":[3,4],"figjam":[3,5],"excel":[9]}
        return SimpleNamespace(ids=tokens[text.lower()])


class ContextTest(unittest.TestCase):
    def test_only_matching_launch_prefix_gets_boost(self):
        model = Decoder()
        model.tokenizer = Catalog()
        worker = SimpleNamespace(Moonshine=Decoder, bias=bias)
        contextual.install(model, worker, ["Figma","FigJam","Excel","Figma"])
        self.assertEqual(model.transcribe([6])[3], 3.5)
        self.assertEqual(model.transcribe([6,3])[4:6], [5.5,5.5])
        self.assertEqual(model.transcribe([10,8])[9], 3.5)
        self.assertEqual(model.transcribe([7,3,4]), Decoder().transcribe([7,3,4]))
        self.assertEqual(model.transcribe([11,3]), Decoder().transcribe([11,3]))
        self.assertEqual(Decoder().transcribe([6])[3], 1.5)
