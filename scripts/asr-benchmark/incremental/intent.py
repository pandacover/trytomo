"""Deterministic event simulation. No OS capabilities and no command execution."""
import re

VERBS = {"open", "launch", "start"}
REVISE = {"no", "actually", "sorry", "rather", "instead", "wait"}
ABORT = {"stop", "cancel", "pause", "never", "don't", "not", "nevermind"}
LINK = {"and", "then"}


def parse(text, names):
    """Return (unambiguous known destination, explicit continuation cue)."""
    words = re.findall("[a-z0-9]+(?:'[a-z]+)?", text.lower().replace("’", "'"))
    if ABORT.intersection(words):
        return None, False
    # A correction must provide another explicit launch instruction.
    for index, word in enumerate(words):
        if word in REVISE and not (word == "instead" and index == len(words)-1):
            words = words[index+1:]
            break
    if words[:1] == ["please"]:
        words = words[1:]
    if not words or words[0] not in VERBS:
        return None, False
    for name in names:
        tokens = name.lower().split()
        if words[1:1+len(tokens)] != tokens:
            continue
        rest = words[1+len(tokens):]
        if not rest or rest == ["instead"]:
            return name, False
        if rest[0] in LINK:
            return name, True
    return None, False


class Decisions:
    """Compare rules on identical ASR updates without duplicating inference."""
    def __init__(self, names, incremental):
        self.names = names
        self.actions = {key: [] for key in (("eager", "linked", "stable") if incremental else ("final",))}
        self.previous = None

    def update(self, text, final, now):
        app, linked = parse(text, self.names)
        for rule, actions in self.actions.items():
            if not app or any(action["app"] == app for action in actions):
                continue
            if not final:
                if actions or (rule != "eager" and not linked):
                    continue
                if rule == "stable" and self.previous != app:
                    continue
            # Record a decision, including a corrected target after a wrong start.
            # Already issued actions stay in the evidence even after cancellation.
            actions.append(dict(app=app, ms=now(), final=final))
        self.previous = None if final else app
        return app, linked
