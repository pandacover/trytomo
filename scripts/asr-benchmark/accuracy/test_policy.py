"""Offline checks of visibility, retractions, and the original linked control."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from policy import simulate
from intent import Decisions

NAMES = ["Figma", "Slack", "Canva", "Notion", "Chrome"]


def updates(*labels):
    return [dict(text=t, raw_ms=1000+400*i, final=i==len(labels)-1)
            for i,t in enumerate(labels)]


class PolicyTest(unittest.TestCase):
    def test_control_matches_linked(self):
        events = updates("Open Figma", "Open Figma and", "Open Figma and no, open Canva instead")
        control = Decisions(NAMES, True)
        for e in events:
            control.update(e["text"], e["final"], lambda: e["raw_ms"])
        actions,_ = simulate(events, NAMES, False, False)
        self.assertEqual([(a["app"],a["commit"]) for a in actions],
                         [(a["app"],a["ms"]) for a in control.actions["linked"]])

    def test_warm_before_reveal(self):
        events = updates("Open Slack", "Open Slack and", "Open Slack and read")
        actions,_ = simulate(events, NAMES, False, True)
        self.assertEqual(len(actions),1)
        self.assertEqual(actions[0],dict(app="Slack",prep=1000,commit=1400,visible=1400,withdraw=None))
        cold,_ = simulate(events, NAMES, False, False)
        self.assertEqual(cold[0]["visible"],1700)

    def test_pending_cancellation(self):
        events = updates("Open Notion and", "Open Notion and cancel", "Open Notion and read")
        actions,signals = simulate(events, NAMES, False, True)
        self.assertEqual(len(actions), 1)
        self.assertIsNone(actions[0]["visible"])
        self.assertEqual(signals,[dict(ms=1400,kind="abort")])

    def test_late_cancellation_and_slow_preparation(self):
        events = updates("Open Slack", "Open Slack and", "Open Slack and read, pause")
        actions,_ = simulate(events, NAMES, False, True)
        self.assertEqual((actions[0]["visible"],actions[0]["withdraw"]),(1400,1800))
        slow,_ = simulate(events, NAMES, False, True, delay=900)
        self.assertIsNone(slow[0]["visible"])

    def test_corrected_destination(self):
        events = updates("Start Chrome and", "Start Chrome and search",
                         "Start Chrome and search, wait", "Start Chrome and search, wait open Slack instead")
        actions,_ = simulate(events, NAMES, False, True)
        self.assertEqual([(x["app"],x["visible"],x["withdraw"]) for x in actions],
                         [("Chrome",1400,1800),("Slack",2500,None)])

    def test_false_positive_and_no_final_match(self):
        events = updates("Open Figma", "Open Figma and", "Open Figment")
        actions,_ = simulate(events, NAMES, False, True)
        self.assertEqual(actions[0]["withdraw"], 1800)
        self.assertEqual(actions[0]["visible"], 1400)

    def test_qualifier(self):
        events = updates("Open Figma", "Open Figma in Chrome", "Open Figma in Chrome and draw")
        actions,_ = simulate(events, NAMES, False, True)
        self.assertIsNone(actions[0]["commit"])

    def test_prepare_only_until_final(self):
        events = updates("Open Slack", "Open Slack and", "Open Slack and read")
        actions,_ = simulate(events, NAMES, False, True, wait_final=True)
        self.assertEqual(actions[0]["prep"], 1000)
        self.assertEqual(actions[0]["visible"], 1800)

    def test_reject_contradictory_first_guess(self):
        events = updates("Open Slack", "Open Figma and", "Open Figma and draw")
        actions,_ = simulate(events, NAMES, False, True)
        self.assertIsNone(actions[0]["visible"])
        self.assertEqual(actions[1]["visible"], 1800)


if __name__ == "__main__":
    unittest.main()
