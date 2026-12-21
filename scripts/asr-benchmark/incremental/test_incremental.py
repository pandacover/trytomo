"""Headless policy and scoring checks. No model, audio or desktop dependencies."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from analyze import CLIPS, NAMES, classify
from intent import Decisions, parse


class DecisionTests(unittest.TestCase):
    def test_reference_intents(self):
        for label in CLIPS.values():
            with self.subTest(clip=label["file"]):
                self.assertEqual(parse(label["text"], NAMES)[0], label["target"])

    def test_exact_and_qualified_names(self):
        self.assertEqual(parse("Please launch Final Cut Pro and edit.", NAMES), ("Final Cut Pro", True))
        for text in ("Open Excalibur", "Open Excalidraw in Chrome", "Don't open Slack",
                     "You said open Notion", "Open Slack then stop", "Open Excelled"):
            self.assertEqual(parse(text, NAMES), (None, False))

    def test_early_decisions_deduplicated_at_final(self):
        policy = Decisions(NAMES, True)
        policy.update("Open Figma", False, lambda: 900)
        policy.update("Open Figma and", False, lambda: 1300)
        policy.update("Open Figma and draw a cat", True, lambda: 2500)
        for rule, actions in policy.actions.items():
            self.assertEqual(actions, [dict(app="Figma", ms=900 if rule=="eager" else 1300, final=False)])

    def test_stability_requires_consecutive_matches(self):
        policy = Decisions(NAMES, True)
        policy.update("Open Slack", False, lambda: 900)
        policy.update("Open stack", False, lambda: 1300)
        policy.update("Open Slack and", False, lambda: 1700)
        self.assertTrue(policy.actions["linked"])
        self.assertFalse(policy.actions["stable"])
        policy.update("Open Slack and search", True, lambda: 2300)
        self.assertTrue(policy.actions["stable"][0]["final"])

    def test_retraction_does_not_erase_side_effect(self):
        policy = Decisions(NAMES, True)
        policy.update("Open Chrome and", False, lambda: 1200)
        policy.update("Open Chrome and search, wait, open Slack instead", True, lambda: 3100)
        label = dict(target="Slack", target_ms=2600, end_ms=2900)
        eager = classify(label, policy.actions["eager"])
        self.assertTrue(eager["wrong"])
        self.assertFalse(eager["missed"] or eager["clean"])
        self.assertTrue(classify(label, policy.actions["stable"])["clean"])

    def test_no_credit_before_target_and_no_second_launch_on_cancel(self):
        policy = Decisions(NAMES, True)
        policy.update("Open Excel", False, lambda: 800)
        policy.update("Open Excel, never mind", True, lambda: 2300)
        actions = policy.actions["eager"]
        self.assertEqual(len(actions), 1)
        self.assertTrue(classify(dict(target=None), actions)["wrong"])
        guessed = classify(dict(target="Excel", target_ms=950, end_ms=2200), actions)
        self.assertTrue(guessed["guessed"])
        self.assertFalse(guessed["clean"])
        self.assertFalse(policy.actions["linked"])


if __name__ == "__main__":
    unittest.main()
