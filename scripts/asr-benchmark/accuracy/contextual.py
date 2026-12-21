"""Experimental launch-context vocabulary bias for the benchmark's Tiny instance."""
from types import FunctionType, MethodType


def install(model, worker, names):
    """Keep the worker's normal vocabulary and raise app scores after a launch verb."""
    tokenizer = model.tokenizer
    limit = tokenizer.get_vocab_size(with_added_tokens=False)

    def ids(text):
        result = tuple(tokenizer.encode(text, add_special_tokens=False).ids)
        if not result or min(result) <= 2 or max(result) >= limit:
            raise ValueError(f"Invalid vocabulary tokens for {text!r}")
        return result

    # Moonshine's tokenizer supplies a word boundary on each encoded string.
    # Match a verb anywhere, including a new launch instruction after a correction.
    verbs = {ids(word) for verb in ("open", "launch", "start")
             for word in (verb, verb.title(), verb.upper())}
    targets = {ids(name) for name in names}
    following = {}
    for verb in verbs:
        for target in targets:
            for index, token in enumerate(target):
                choices = following.setdefault(verb + target[:index], {})
                # The worker's 1.5 onset / 3.5 continuation plus 2 in this slot.
                choices[token] = max(choices.get(token, 0), 5.5 if index else 3.5)
    lengths = sorted({len(prefix) for prefix in following}, reverse=True)

    def contextual_bias(scores, tokens, patterns):
        for size in lengths:
            if size > len(tokens):
                continue
            choices = following.get(tuple(tokens[-size:]))
            if choices:
                # Replace the boost on competing app tokens. Shared prefixes,
                # existing hints and duplicate names must never stack.
                raised = {token: scores[token] + bonus for token, bonus in choices.items()}
                worker.bias(scores, tokens, patterns)
                for token, value in raised.items():
                    scores[token] = value
                return
        worker.bias(scores, tokens, patterns)

    # Reuse the exact worker decode loop with a private binding for its bias
    # function. The module and other instances still use the original scorer.
    original = worker.Moonshine.transcribe
    decode = FunctionType(original.__code__, {**original.__globals__, "bias": contextual_bias})
    model.transcribe = MethodType(decode, model)
