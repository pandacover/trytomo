"""Label-free rescoring of completed hypotheses. No fixture or prompt imports."""
import re
from intent import VERBS, LINK


def tokens(text):
    return re.findall("[a-z0-9]+(?:'[a-z]+)?", text.lower().replace("’", "'"))


def known_slot(words, names):
    # Check whole app names after a launch verb. Don't use action eligibility
    # here, which could reward removing a correction or negation.
    for i, word in enumerate(words):
        if word in VERBS:
            tail = words[i+1:]
            for name in names:
                parts = name.lower().split()
                n = len(parts)
                if tail[:n] == parts and (len(tail) == n or tail[n] in LINK | {"instead", "in", "on", "with"}):
                    return True
    return False


def prefix_distance(partial, final):
    """Minimum word edits to any prefix, so unseen trailing speech is free."""
    row = list(range(len(final) + 1))
    for i, word in enumerate(partial, 1):
        nxt = [i]
        for j, other in enumerate(final):
            nxt.append(min(row[j] + (word != other), row[j+1] + 1, nxt[j] + 1))
        row = nxt
    return min(row)


def components(text, prefixes, names):
    words = tokens(text)
    # Drop the possibly unfinished last word of each recent partial.
    distances = [prefix_distance(tokens(p)[:-1], words) for p in prefixes[-2:]]
    slot = 1.5 if known_slot(words, names) else 0.0
    agreement = -min(2.0, sum(distances) / max(1, len(distances)))
    return slot, agreement


def rerank(paths, prefixes, names):
    for path in paths:
        slot, agreement = components(path["text"], prefixes, names)
        path.update(slot=slot, agreement=agreement, ranked=path["logp"] + slot + agreement)
    return max(range(len(paths)), key=lambda i: paths[i]["ranked"])
