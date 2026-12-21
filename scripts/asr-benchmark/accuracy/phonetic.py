"""Offline app-slot similarity experiment. Scores are heuristics, not probabilities."""
from functools import lru_cache
import re

MIN_SCORE = 0.80
MIN_MARGIN = 0.15
WORD = re.compile(r"[a-z0-9]+(?:['’][a-z]+)?", re.I)
VERBS = {"open", "launch", "start"}
LINK = {"and", "then", "instead"}
# Never absorb a qualification, revision or control into the candidate name.
BOUNDARY = {"in", "on", "with", "from", "to", "for", "using", "no", "actually",
            "sorry", "rather", "wait", "not", "don't", "don’t", "never", "nevermind",
            "stop", "cancel", "pause"} | VERBS


def _key(word):
    # Approximate consonant skeleton with an initial vowel marker. Collapse
    # voiced/unvoiced pairs, repeated letters and a few English digraphs.
    word = word.replace("ph", "f").replace("sh", "s").replace("ch", "s")
    word = re.sub("c(?=[eiy])", "s", word).replace("x", "ks")
    word = word.translate(str.maketrans("cqgvbdz", "kkkfpts"))
    word = re.sub("^[aeiou]", "@", word)
    return re.sub(r"(.)\1+", r"\1", re.sub("[aeiouyhw]", "", word))


def _similarity(a, b):
    if a == b:
        return 1.0
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        nxt = [i]
        for j, y in enumerate(b, 1):
            nxt.append(min(nxt[-1] + 1, row[j] + 1, row[j - 1] + (x != y)))
        row = nxt
    return 1 - row[-1] / max(len(a), len(b))


@lru_cache(maxsize=8)
def _catalog(names):
    return [(name, flat, _key(flat)) for name in names
            if (flat := "".join(WORD.findall(name.lower())))]


def resolve(text, names):
    """Return (text, top score, gap). A skipped comparison has two None values."""
    skip = (text, None, None)
    tokens = list(WORD.finditer(text))
    words = [token.group().lower() for token in tokens]
    verb = int(words[:1] == ["please"])
    if len(words) <= verb + 1 or words[verb] not in VERBS:
        return skip
    start = end = verb + 1
    while end < len(words) and words[end] not in LINK:
        if end - start >= 4 or words[end] in BOUNDARY:
            return skip
        end += 1
    raw = "".join(words[start:end])
    if not 4 <= len(raw) <= 32:
        return skip
    catalog = _catalog(tuple(names))
    # Preserve a known app even if there is a qualifier or another noun.
    slot = " " + " ".join(words[start:end]) + " "
    if not catalog or any(" " + name.lower() + " " in slot for name, _, _ in catalog):
        return skip
    key = _key(raw)
    if not key:
        return skip
    ranks = sorted(((0.65 * _similarity(key, sound) + 0.35 * _similarity(raw, flat),
                     name, flat) for name, flat, sound in catalog), reverse=True)
    best, name, flat = ranks[0]
    gap = best - (ranks[1][0] if len(ranks) > 1 else 0)
    # An incomplete prefix is common on streaming updates. Wait for more audio.
    if best >= MIN_SCORE and gap >= MIN_MARGIN and not (raw != flat and flat.startswith(raw)):
        text = text[:tokens[start].start()] + name + text[tokens[end - 1].end():]
    return text, best, gap
