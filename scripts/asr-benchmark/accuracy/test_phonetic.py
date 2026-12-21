"""Synthetic unit tests for the app-name matcher, with no model or audio."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from phonetic import MIN_MARGIN, MIN_SCORE, resolve

NAMES = ["Excalidraw", "Excel", "Figma", "Slack", "Notion", "Final Cut Pro"]


class PhoneticTest(unittest.TestCase):
    def test_slot_only(self):
        for source, expected in [
            ("Please open Fygma, and label it Fygma.", "Please open Figma, and label it Fygma."),
            ("Launch Ex kali draw then sketch.", "Launch Excalidraw then sketch."),
            ("Start Slaack!", "Start Slack!"),
        ]:
            actual, score, gap = resolve(source, NAMES)
            self.assertEqual(actual, expected)
            self.assertGreaterEqual(score, MIN_SCORE)
            self.assertGreaterEqual(gap, MIN_MARGIN)

    def test_known_app_and_qualified_targets_untouched(self):
        for text in ("Open EXCEL.", "Open Excel Draw", "Launch Final Cut Pro 2",
                     "Open Fygma in Chrome", "Open Slaack, no, launch Notion"):
            self.assertEqual(resolve(text, NAMES), (text, None, None))

    def test_not_a_launch(self):
        for text in ("", "Open", "Please", "Do not open Fygma", "Type open Fygma",
                     "Open and start.", "Opening Fygma"):
            self.assertEqual(resolve(text, NAMES), (text, None, None))

    def test_confusables_and_prefix(self):
        for text in ("Open Excalibur and read", "Open motion", "Open Excalidra"):
            actual, score, gap = resolve(text, NAMES)
            self.assertEqual(actual, text)
            self.assertIsNotNone(score)
            self.assertIsNotNone(gap)

    def test_margin(self):
        text = "Open Slak"
        actual, score, gap = resolve(text, NAMES + ["Slac"])
        self.assertEqual(actual, text)
        self.assertGreaterEqual(score, MIN_SCORE)
        self.assertLess(gap, MIN_MARGIN)


if __name__ == "__main__":
    unittest.main()
