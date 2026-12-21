"""Final-only beam search in the same Tiny int8 sessions as greedy prefixes."""
import math
import time

import numpy as np

from rank import rerank


def top(scores, k):
    """Top k with deterministic ties. Normalize over the entire biased vocabulary."""
    ids = []
    values = []
    for _ in range(k):
        token = int(scores.argmax())
        ids.append(token)
        values.append(float(scores[token]))
        scores[token] = -np.inf
    scores[ids] = values
    log_z = values[0] + math.log(float(np.exp(scores - values[0]).sum(dtype=np.float64)))
    return [(token, value - log_z) for token, value in zip(ids, values)]


def search(step, limit, width, selective=False):
    """Global pruning, completed paths retain slots and never expand.

    Each child inherits its parent's post-step KV state. Siblings share this
    read-only state until their distinct next-token calls.
    """
    paths = [(0., [], [], False)]
    branch = None
    calls = 0
    for index in range(limit):
        pool = []
        for score, tokens, states, done in paths:
            if done:
                pool.append((score, tokens, states, True))
                continue
            logits, updated = step(index, tokens, states)
            calls += 1
            options = top(logits, width)
            if selective and branch is None:
                if options[0][1] - options[1][1] <= 1.0:
                    branch = index
                else:
                    options = options[:1]
            for token, logp in options:
                pool.append((score + logp, tokens if token == 2 else tokens + [token],
                             updated, token == 2))
        paths = sorted(pool, key=lambda p: -p[0])[:width]
        if all(path[3] for path in paths):
            break
    return paths, branch, calls


def choose(model, audio, arm, prefixes, names):
    import worker
    width = {"width1": 1, "beam2": 2, "beam4": 4, "selective": 2}[arm]
    features, = worker.run(model.preprocess, audio[None, :])
    encoded, = worker.run(model.encode, features, np.array([features.shape[1]], np.int32))
    # Reuse the exact closure installed by accuracy/contextual.py.
    bias = model.transcribe.__func__.__globals__["bias"]

    def step(index, tokens, states):
        token = tokens[-1] if tokens else 1
        logits, *updated = worker.run(
            model.cached if index else model.decode,
            np.array([[token]], np.int32), encoded, np.array([index + 1], np.int32), *states)
        scores = logits[0, -1]
        bias(scores, tokens, model.patterns)
        return scores, updated

    paths, branch, calls = search(step, int(encoded.shape[1] * 384 * 6 / worker.RATE),
                                  width, arm == "selective")
    candidates = [dict(text=model.tokenizer.decode(tokens).strip(), logp=score, eos=done)
                  for score, tokens, _, done in paths]
    before = time.perf_counter()
    selected = rerank(candidates, prefixes, names)
    cost = (time.perf_counter() - before) * 1000
    return candidates[selected]["text"], dict(candidates=candidates, selected=selected,
                                               branch=branch, calls=calls, rank_ms=round(cost, 5))
