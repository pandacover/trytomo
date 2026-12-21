"""Small deterministic tests. Run in the Windows environment or with NumPy."""
import math
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collect import Router
from rank import components, prefix_distance, rerank
from search import search, top


def logits(**scores):
    row = np.full(8, -90., np.float32)
    for i, token in enumerate("abcdefgh"):
        if token in scores:
            row[i] = math.log(scores[token])
    return row


def step(index, tokens, states):
    # Token 2 (c) ends a path. d is greedy, e has the strongest full sequence.
    assert index == len(tokens) and states == tokens[:-1]
    if not tokens:
        return logits(d=.55, e=.45), []
    if tokens == [3]:
        return logits(c=.4, f=.35, g=.25), tokens.copy()
    if tokens == [4]:
        return logits(g=.98, c=.02), tokens.copy()
    return logits(c=1.), tokens.copy()


class SearchTest(unittest.TestCase):
    def test_normalization_and_ties(self):
        scores = logits(d=.3, e=.3, f=.2, g=.2)
        copy = scores.copy()
        result = top(scores, 2)
        self.assertEqual([token for token, _ in result], [3, 4])
        self.assertAlmostEqual(sum(math.exp(p) for _, p in result), .6, places=6)
        np.testing.assert_array_equal(scores, copy)

    def test_global_pruning_state_eos_and_cap(self):
        greedy, _, _ = search(step, 10, 1)
        self.assertEqual(greedy[0][1], [3])
        for width in (2, 4):
            paths, _, _ = search(step, 10, width)
            self.assertEqual(len(paths), width)
            self.assertEqual(paths[0][1], [4, 6])
            self.assertAlmostEqual(math.exp(paths[0][0]), .45 * .98, places=6)
            self.assertTrue(all(p[3] for p in paths))
        paths, _, calls = search(step, 2, 2)
        self.assertEqual(calls, 3)
        self.assertEqual([p[3] for p in paths], [False, True])

    def test_gate(self):
        self.assertEqual(search(step, 3, 2, True)[1], 0)
        def confident(index, tokens, states):
            return (logits(d=1.) if not index else logits(c=1.)), []
        paths, branch, calls = search(confident, 5, 2, True)
        self.assertEqual((len(paths), branch, calls), (1, None, 2))
        def late(index, tokens, states):
            return (logits(d=1.) if not index else logits(c=.55, f=.45)), []
        self.assertEqual(search(late, 3, 2, True)[1], 1)

    def test_context_no_object_prior(self):
        names = ["Canva", "Final Cut Pro"]
        self.assertEqual(components("Open Canvas and edit", [], names), (0, 0))
        self.assertEqual(components("open Final Cut Pro", [], names), (1.5, 0))
        self.assertEqual(components("open Canva and draw a cat", [], names),
                         components("open Canva and draw a cap", [], names))
        self.assertEqual(prefix_distance(["we", "are"], ["we", "are", "done"]), 0)
        self.assertEqual(prefix_distance(["we", "are"], ["we", "did"]), 1)
        for a, b in [("cat", "cap"), ("cap", "cat")]:
            paths = [dict(text="draw a " + a, logp=-1.), dict(text="draw a " + b, logp=-1.5)]
            self.assertEqual(rerank(paths, ["draw a " + b], names), 0)
            self.assertEqual(rerank(paths, ["draw a " + b + " for"], names), 1)

    def test_prefix_always_greedy(self):
        class Model:
            def transcribe(self, audio):
                return audio
        router = Router(Model(), [], "beam4")
        self.assertEqual(router.transcribe("prefix"), "prefix")
        self.assertEqual(router.prefixes, ["prefix"])
        self.assertFalse(router.details)


if __name__ == "__main__":
    unittest.main()
