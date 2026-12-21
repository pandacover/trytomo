"""Replay timed hypotheses with the prior in-memory launch and recovery policy."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "accuracy"))
import evaluate


def summarize(rows):
    """Score the matched 80 clips, varying only when the prepared app can appear."""
    assert len(rows) == len(evaluate.CLIPS) == 80
    assert {r["file"] for r in rows} == set(evaluate.CLIPS)
    for row in rows:
        events = row["events"]
        assert events[-1]["final"] and not any(e["final"] for e in events[:-1])
        times = [e["resolved_ms"] for e in events]
        assert times == sorted(times)

    examples = {}
    results = {}
    for key, wait in (("speculative", False), ("wait_final", True)):
        cases = [evaluate.score_clip(row, sound=True, speculate=True, delay=300,
                                     wait_final=wait) for row in rows]
        results[key] = dict(
            evaluate.summarize(cases),
            missed_cues=[c["file"] for c in cases
                         if c["group"] in ("cancel", "correction") and c["heard_ms"] is None],
            unwanted_files=[c["file"] for c in cases if c["wrong"]],
        )
        for row, case in zip(rows, cases, strict=True):
            name = row["file"]
            # The first prior script in each voice is the requested drawing example.
            if case["dataset"] == "prior" and name.endswith("-00.wav"):
                label = evaluate.CLIPS[name]
                final = row["events"][-1]
                example = examples.setdefault(name, dict(
                    name_ms=label["target_ms"], end_ms=label["end_ms"],
                    raw=final["text"], resolved=final["resolved"], final_ms=final["resolved_ms"]))
                example[key] = case["attempts"]
    assert len(examples) == 2
    return dict(results, examples=examples)
