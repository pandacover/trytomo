"""Causal mock launch policies for saved incremental hypotheses. No desktop APIs."""
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "incremental"))
from intent import ABORT, REVISE, VERBS, parse

# (decoder, use phonetic resolution, prepare/confirm/withdraw)
ARMS = {
    "control": ("static", False, False),
    "context": ("context", False, False),
    "phonetic": ("static", True, False),
    "speculate": ("static", False, True),
    "combined": ("context", True, True),
    # Diagnostics disentangle interactions without rerunning recognition.
    "context+phonetic": ("context", True, False),
    "context+speculate": ("context", False, True),
    "phonetic+speculate": ("static", True, True),
}

def correction(text, names):
    """Return a withdrawal signal, and an explicit replacement if present."""
    words = re.findall("[a-z0-9]+(?:'[a-z]+)?", text.lower().replace("’", "'"))
    if ABORT.intersection(words):
        return "abort", None
    launch = [i for i, word in enumerate(words) if word in VERBS]
    if words[-1:] == ["instead"] and len(launch) >= 2:
        return "revise", parse(" ".join(words[launch[-1]:]), names)[0]
    if (REVISE - {"instead"}).intersection(words):
        return "revise", parse(text, names)[0]
    return None, None


def simulate(events, names, use_sound, speculative, delay=300, *, wait_final=False):
    """Only read hypotheses as they arrive. Simulate a fixed preparation time.

    An approved foreground change becomes visible once preparation is complete.
    A withdrawn launch is retained in history, even following a mock focus restore.
    """
    attempts, signals = [], []
    current = None
    blocked = False
    previous = None
    for event in events:
        text = event["resolved" if use_sound else "text"]
        now = event["resolved_ms" if use_sound else "raw_ms"]
        final = event["final"]
        app, link = parse(text, names)
        if not speculative:
            # Original linked policy, including different final apps after a launch.
            if app and (final or (link and not attempts)) and not any(x["app"] == app for x in attempts):
                attempts.append(dict(app=app, prep=now, commit=now, withdraw=None))
            continue

        signal, replacement = correction(text, names)
        if signal:
            signals.append(dict(kind=signal, ms=now))
            blocked = True
        if blocked:
            # Latch a retraction through the rest of this utterance. Accept only
            # an explicit replacement in the final. Never restart the old prefix.
            app = replacement if final and signal == "revise" else None
        if current and current["app"] != app:
            # Loss of a partial name can discard preparation. Withdrawing an
            # approved action requires a conflicting target, a cue or the final.
            if current["commit"] is None or signal or app or final:
                current["withdraw"] = now
                current = None
        if app:
            if not current:
                current = dict(app=app, prep=now, commit=None, withdraw=None)
                attempts.append(current)
            if current["commit"] is None and (final or (not wait_final and link and previous == app)):
                current["commit"] = now
        previous = app

    for attempt in attempts:
        start = attempt["commit"]
        seen = max(start, attempt["prep"] + delay) if start is not None else None
        undo = attempt["withdraw"]
        attempt["visible"] = seen if undo is None or (seen is not None and seen < undo) else None
    return attempts, signals
