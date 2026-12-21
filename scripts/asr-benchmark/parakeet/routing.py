"""Transcript selection only. Has no side effects or access to the reference labels."""
from intent import parse
from phonetic import BOUNDARY, WORD, resolve


def fuse(text, partial, names):
    """Fill a missing app between a launch verb and conjunction after two matching updates."""
    if parse(text, names)[0] or len(partial) < 2:
        return text
    first, last = [parse(resolve(t, names)[0], names) for t in partial[-2:]]
    if not last[1] or first[0] != last[0]:
        return text
    tokens = list(WORD.finditer(text))
    words = [t.group().lower() for t in tokens]
    start = int(words[:1] == ["please"])
    if len(words) <= start or words[start] not in {"start", "open", "launch"}:
        return text
    i = start + 1
    for j in range(i, min(len(words), i + 5)):
        if words[j] in ("and", "then") and j > i:
            return text[:tokens[i].start()] + last[0] + text[tokens[j - 1].end():]
        if words[j] in BOUNDARY:
            return text
    return text


def route(tiny, parakeet, partial, names):
    candidate = fuse(resolve(parakeet, names)[0], partial, names)
    return candidate if parse(candidate, names)[1] else resolve(tiny, names)[0]
