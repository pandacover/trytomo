"""Archive compact per-clip evidence, verify paired inputs and score without model dependencies."""
import argparse
import ast
import json
import math
from pathlib import Path
import re
import statistics

HERE = Path(__file__).resolve().parent
PROMPTS = (HERE / "prompts.txt").read_text().splitlines()
FILES = [line.split()[1] for line in (HERE / "audio.sha256").read_text().splitlines()]
SOURCE = ast.parse((HERE.parent / "moonshine" / "worker.py").read_text())
TERMS = next(ast.literal_eval(stmt.value) for stmt in SOURCE.body
             if isinstance(stmt, ast.Assign) and stmt.targets[0].id == "VOCABULARY")
CONTROL = re.compile(r"(?:stop|pause)[.!?,…]*", re.I)


def reference(name):
    return PROMPTS[int(Path(name).stem[-2:])]


def words(text):
    return re.findall("[a-z0-9]+(?:'[a-z]+)?", text.lower().replace("’", "'").replace("don't", "do not"))


def terms(text):
    phrase = " " + " ".join(words(text)) + " "
    return {term for term in TERMS if " " + term.lower() + " " in phrase}


def errors(a, b):
    row = list(range(len(b) + 1))
    for i, x in enumerate(a):
        new = [i + 1]
        for j, y in enumerate(b):
            new.append(min(row[j] + (x != y), row[j+1] + 1, new[j] + 1))
        row = new
    return row[-1]


def compact(root, names):
    data = {}
    for name in names:
        with (root / (name + ".jsonl")).open(encoding="utf8") as file:
            header, *rows = map(json.loads, file)
        assert header["arm"] == name
        clips = [r for r in rows if r["file"] != "silence"]
        assert sorted(row["file"] for row in clips) == sorted(FILES)
        # A missing endpoint or a split would require retaining a list per clip.
        assert all(len(row["events"]) == 1 for row in clips)
        hashes = {row["file"]: row["events"][0]["segment"] for row in clips}
        assert hashes == data.setdefault("segments", hashes), name
        if name.endswith("vocab"):
            assert len(rows) == 143 and sum(row["paced"] for row in rows) == 21
            assert rows[0]["file"] == "silence" and not rows[0]["events"]
        data[name] = dict(header=header, peak=max(r["peak"] for r in rows),
                          timed=[row for row in rows if row["paced"]],
                          text={r["file"]: r["events"][0]["text"] for r in clips})
    repeat = root / "whisper-vocab-repeat.jsonl"
    if repeat.exists() and "whisper-vocab" in data:
        with repeat.open(encoding="utf8") as file:
            header, *rows = map(json.loads, file)
        original = data["whisper-vocab"]["timed"]
        assert header["arm"] == "whisper-vocab" and len(rows) == len(original)
        for a, b in zip(original, rows):
            assert a["file"] == b["file"] and b["paced"]
            assert [e["segment"] for e in a["events"]] == [e["segment"] for e in b["events"]]
        data["repeat"] = dict(header=header, peak=rows[-1]["peak"], timed=rows)
    return data


def accuracy(text):
    total = edits = exact = dev = app = have = extra = fp = missed = empty = 0
    target = []
    false_name = []
    for name in FILES:
        ref, hyp = reference(name), text[name]
        expected, got = terms(ref), terms(hyp)
        total += len(words(ref))
        edits += errors(words(ref), words(hyp))
        exact += words(ref) == words(hyp)
        dev += words(ref) == words(hyp) and int(Path(name).stem[-2:]) < 64
        app += len(expected & got)
        have += len(expected)
        extra += bool(got - expected)
        if "Excalidraw" in expected:
            target.append("Excalidraw" in got)
        elif "Excalidraw" in got:
            false_name.append(name)
        wanted = bool(CONTROL.fullmatch(ref))
        triggered = bool(CONTROL.fullmatch(hyp.strip()))
        missed += wanted and not triggered
        fp += triggered and not wanted
        empty += not hyp.strip()
    assert len(target) == 16 and have == 92
    print(f"exact {exact}/142 (original {dev}/128), WER {100*edits/total:.2f}% ({edits}/{total}), "
          f"terms {app}/{have}, extra {extra}, Excalidraw {sum(target)}/16 "
          f"(GB {sum(target[:8])}, US {sum(target[8:])}), false {false_name}, "
          f"missed {missed}/4, false controls {fp}, empty {empty}")


def distribution(numbers):
    return [round(x, 1) for x in (statistics.median(numbers),
                                  sorted(numbers)[math.ceil(.95 * len(numbers))-1], max(numbers))]


def partial_stats(spoken):
    """Measure observations, without ever submitting tentative text as a command."""
    first = []
    before_end = first_word = correct = revised = 0
    for row in spoken:
        event = row["events"][0]
        updates = [p for p in event["partials"] if words(p["text"])]
        if not updates:
            continue
        first.append(updates[0]["ms"])
        before_end += updates[0]["ms"] < event["speech_end_ms"]
        first_word += words(updates[0]["text"])[0] == words(reference(row["file"]))[0]
        revised += any(words(p["text"]) != words(event["text"])[:len(words(p["text"]))]
                       for p in updates)
        boundary = event["speech_end_ms"] + event["endpoint_ms"]
        early = [p for p in event["partials"] if p["ms"] < boundary]
        if early:
            correct += words(early[-1]["text"]) == words(reference(row["file"]))
    return dict(count=len(first), first_ms=distribution(first) if first else [], first_word=first_word,
                before_end=before_end, revised=revised, exact_before_endpoint=correct)


def performance(result, baseline):
    header = result["header"]
    silence, *spoken = result["timed"]

    def cpu(rows):
        return round(100 * sum(r["cpu"] for r in rows) / sum(r["wall"] for r in rows) / header["logical"], 3)

    finals = [r["events"][0] for r in spoken if r["events"][0]["text"]]
    common = {r["file"]: r["events"][0] for r in baseline["timed"][1:] if r["events"][0]["text"]}
    paired = [r["events"][0]["extra_ms"] - common[r["file"]]["extra_ms"] for r in spoken
              if r["file"] in common and r["events"][0]["text"]]
    if paired:
        print("  paired added ms vs Tiny on", len(paired), "finals", distribution(paired))
    print("  load / startup ms", header["load_ms"], header["startup_ms"],
          "peak MB (paced / all)", spoken[-1]["peak"]/1e6, result["peak"]/1e6,
          "CPU % (idle / speaking)", cpu([silence]), cpu(spoken),
          "paced seconds", round(sum(r["wall"] for r in spoken), 3))
    print("  speech CPU seconds", sum(r["cpu"] for r in spoken),
          "scheduled duration", sum(r["audio_ms"] for r in spoken)/1000,
          "turns missing 300 ms", sum(e["extra_ms"] >= 300 for e in finals))
    print("  finals", len(finals), "endpoint", distribution([e["endpoint_ms"] for e in finals]),
          "added", distribution([e["extra_ms"] for e in finals]),
          "total", distribution([e["endpoint_ms"]+e["extra_ms"] for e in finals]))
    if "partials" in spoken[0]["events"][0]:
        print("  partials", partial_stats(spoken))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", type=Path)
    parser.add_argument("--results", type=Path, default=HERE / "results.json")
    parser.add_argument("--save", type=Path)
    parser.add_argument("--arms", nargs="+", default=["tiny", "base", "stream", "whisper", "whisper5"])
    args = parser.parse_args()
    names = [arm + "-" + mode for arm in args.arms for mode in ("vocab", "none")
             if arm != "whisper5" or mode == "vocab"]
    evidence = (compact(args.raw, names) if args.raw else
                json.loads(args.results.read_text(encoding="utf8")))
    for name in names:
        result = evidence[name]
        print(name, end=" ")
        accuracy(result["text"])
        if result["timed"]:
            performance(result, evidence.get("tiny-vocab", {"timed": []}))
    if "repeat" in evidence:
        print("Whisper full-window paced repeat")
        performance(evidence["repeat"], evidence.get("tiny-vocab", {"timed": []}))
    if args.save:
        args.save.write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf8")
